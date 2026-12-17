import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import type { FsBrokenLinkEntry, SpaceAsset, SpaceDocument, SpaceNode } from "@blogus/shared";
import type { Command } from "commander";
import {
  rewriteHtmlLocalAssets,
  rewriteMarkdownLocalFiles,
  scanHtmlLocalAssets,
  scanMarkdownLocalFiles
} from "../lib/bundle-refs.js";
import { cleanBaseUrl, readConfig } from "../lib/config.js";
import { parseMarkdownFrontmatter } from "../lib/frontmatter.js";
import { apiRequest } from "../lib/http.js";
import { prepareUploadPayload } from "../lib/image-compress.js";
import { isHtmlFile, isImageFile } from "../lib/mime.js";
import { parseCliTargetInput, resolveCliTarget } from "../lib/target.js";

interface PublishManifestTargetEntry {
  docPath?: string;
  containerPath?: string;
  /** relKey -> SpaceAsset snapshot */
  libraryAssets?: Record<
    string,
    {
      localSha256: string;
      assetId: string;
      url: string;
      sizeBytes: number;
    }
  >;
  /** relKey -> mounted node virtual path (for companion .html or file attachments) */
  mountedNodes?: Record<
    string,
    {
      localSha256: string;
      nodePath: string;
      assetId: string;
    }
  >;
}

interface PublishManifestFile {
  version: 1;
  targets: Record<string, PublishManifestTargetEntry>;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}M`;
}

function deriveWebOrigin(apiBaseUrl: string, webBaseUrl?: string): string {
  if (webBaseUrl) return cleanBaseUrl(webBaseUrl);
  try {
    const u = new URL(apiBaseUrl);
    if ((u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "3009") {
      u.port = "5177";
      return cleanBaseUrl(u.toString());
    }
    return u.origin;
  } catch {
    return cleanBaseUrl(apiBaseUrl);
  }
}

function extractFirstHeading(markdownBody: string): string | undefined {
  const m = markdownBody.match(/^[ \t]*#[ \t]+(.+?)[ \t]*$/m);
  return m ? m[1].trim() : undefined;
}

function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeVirtualPath(raw: string): string {
  const parsed = parseCliTargetInput(raw);
  if (parsed.kind === "node") {
    throw new Error(`Short link /n/${parsed.nodeId} cannot be used as a creation target; pass a virtual path.`);
  }
  return parsed.path;
}

async function loadManifest(manifestPath: string): Promise<PublishManifestFile> {
  if (!existsSync(manifestPath)) {
    return { version: 1, targets: {} };
  }
  try {
    const raw = await readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as PublishManifestFile;
    if (parsed && typeof parsed === "object" && parsed.targets) {
      return parsed;
    }
  } catch {
    // Ignore corrupted manifest and rebuild
  }
  return { version: 1, targets: {} };
}

export function registerPublishCommands(program: Command) {
  program
    .command("publish")
    .description(
      "Bundle-publish a Markdown article along with its local images (auto-WebP into assets/) and companion HTML demo pages in one step"
    )
    .argument("<markdownFile>", "Local Markdown file path")
    .argument("[targetDocPath]", "Explicit target document path (e.g. /blog/1qcba5/k9m2x1)")
    .option("--in <parentPath>", "Parent directory path for initial creation (subsequent runs auto-update via manifest)")
    .option("--folder", "Wrap the article and companion HTML nodes in a newly created dedicated subfolder on initial --in publish")
    .option("-t, --title <title>", "Override document display title (defaults to frontmatter title or first # heading)")
    .option("-e, --excerpt <excerpt>", "Override document excerpt")
    .option("-c, --cover <cover>", "Override cover image (local file path or remote URL)")
    .option("--tags <tags>", "Comma-separated tags (overrides frontmatter tags)")
    .option("--no-compress", "Disable automatic WebP compression for local PNG/JPEG images")
    .option("--max-width <px>", "Max image width when compressing (default: 1600)", "1600")
    .option("--quality <q>", "WebP quality 30-100 (default: 82)", "82")
    .option("--manifest <file>", "Custom manifest lockfile path (default: <dir>/.blogus-publish.json)")
    .option("--no-manifest", "Do not read or write .blogus-publish.json")
    .option("--dry-run", "Inspect discovered assets, HTML dependencies, and compression savings without uploading")
    .option("--json", "Output machine-readable JSON summary")
    .action(
      async (
        markdownFile: string,
        rawTargetDocPath: string | undefined,
        options: {
          in?: string;
          folder?: boolean;
          title?: string;
          excerpt?: string;
          cover?: string;
          tags?: string;
          compress: boolean;
          maxWidth: string;
          quality: string;
          manifest?: string | boolean;
          dryRun?: boolean;
          json?: boolean;
        }
      ) => {
        const absMdPath = resolve(markdownFile);
        const baseDir = dirname(absMdPath);
        const rawMd = await readFile(absMdPath, "utf8");
        const parsedMd = parseMarkdownFrontmatter(rawMd);

        const cfg = await readConfig();
        const apiBase = cleanBaseUrl(cfg.apiBaseUrl);
        const webOrigin = deriveWebOrigin(apiBase, cfg.webBaseUrl);

        const useManifest = options.manifest !== false;
        const manifestPath =
          typeof options.manifest === "string"
            ? resolve(options.manifest)
            : join(baseDir, ".blogus-publish.json");
        const manifest = useManifest ? await loadManifest(manifestPath) : { version: 1 as const, targets: {} };
        const mdKey = `${apiBase}::${relative(baseDir, absMdPath) || basename(absMdPath)}`;
        const state: PublishManifestTargetEntry = manifest.targets[mdKey] ?? {};
        state.libraryAssets ??= {};
        state.mountedNodes ??= {};

        // Determine target document path or parent directory
        let explicitDocPath = rawTargetDocPath
          ? await resolveCliTarget(rawTargetDocPath)
          : undefined;
        if (!explicitDocPath && state.docPath) {
          explicitDocPath = state.docPath;
        }
        if (!explicitDocPath && parsedMd.attributes.path) {
          explicitDocPath = normalizeVirtualPath(parsedMd.attributes.path);
        }

        const parentPathInput = options.in ? normalizeVirtualPath(options.in) : undefined;
        if (!explicitDocPath && !parentPathInput) {
          throw new Error(
            "Specify --in <parentPath> (for first publish), [targetDocPath], or `path:` in Markdown frontmatter."
          );
        }

        const spaceProbePath = explicitDocPath ?? parentPathInput!;
        const spaceSegs = spaceProbePath.split("/").filter(Boolean);
        if (spaceSegs.length === 0) {
          throw new Error("Target path must include a space slug (e.g. /blog/...)");
        }
        const spacePath = `/${spaceSegs[0]}`;

        const docTitle =
          options.title ??
          parsedMd.attributes.title ??
          extractFirstHeading(parsedMd.body) ??
          (basename(absMdPath, extname(absMdPath)) || "未命名文档");
        const docExcerpt = options.excerpt ?? parsedMd.attributes.excerpt;
        const docTags = options.tags ? parseTags(options.tags) : parsedMd.attributes.tags;
        const rawCover = options.cover ?? parsedMd.attributes.cover;

        const maxWidth = Number(options.maxWidth) || 1600;
        const quality = Number(options.quality) || 82;

        // 1. Scan Markdown references + Cover image + Companion HTML sub-assets
        const mdRefs = scanMarkdownLocalFiles(parsedMd.body, absMdPath, baseDir);
        const libraryImageFiles = new Map<string, string>(); // relKey -> absFilePath
        const companionNodeRefs = mdRefs.filter((r) => !isImageFile(r.absFilePath));

        for (const r of mdRefs) {
          if (isImageFile(r.absFilePath)) {
            libraryImageFiles.set(r.relKey, r.absFilePath);
          }
        }

        let coverLocalRelKey: string | undefined;
        if (rawCover && !/^https?:\/\//i.test(rawCover) && !rawCover.startsWith("/")) {
          const absCover = resolve(baseDir, rawCover);
          if (existsSync(absCover) && isImageFile(absCover)) {
            coverLocalRelKey = relative(baseDir, absCover).replace(/\\/g, "/");
            libraryImageFiles.set(coverLocalRelKey, absCover);
          }
        }

        const htmlContents = new Map<string, { rawHtml: string; refs: ReturnType<typeof scanHtmlLocalAssets> }>();
        for (const comp of companionNodeRefs) {
          if (isHtmlFile(comp.absFilePath)) {
            const rawHtml = await readFile(comp.absFilePath, "utf8");
            const subRefs = scanHtmlLocalAssets(rawHtml, comp.absFilePath, baseDir);
            htmlContents.set(comp.relKey, { rawHtml, refs: subRefs });
            for (const sub of subRefs) {
              libraryImageFiles.set(sub.relKey, sub.absFilePath);
            }
          }
        }

        // Dry-run inspection without mutating remote state
        if (options.dryRun) {
          const imagePlan = [];
          for (const [relKey, absPath] of libraryImageFiles.entries()) {
            const prep = await prepareUploadPayload(absPath, {
              compress: options.compress,
              maxWidth,
              quality
            });
            const cached = state.mountedNodes[relKey]?.localSha256 === prep.sha256;
            imagePlan.push({
              file: relKey,
              originalBytes: prep.originalBytes,
              uploadBytes: prep.buffer.length,
              compressed: prep.compressed,
              cached
            });
          }

          const companionPlan = companionNodeRefs.map((c) => ({
            file: c.relKey,
            kind: isHtmlFile(c.absFilePath) ? "html" : "file",
            existingNodePath: state.mountedNodes?.[c.relKey]?.nodePath ?? null,
            htmlEmbeddedAssets: htmlContents.get(c.relKey)?.refs.map((r) => r.relKey) ?? []
          }));

          const summary = {
            dryRun: true,
            spacePath,
            targetDocPath: explicitDocPath ?? `${parentPathInput}/<auto-base36>`,
            title: docTitle,
            images: imagePlan,
            companions: companionPlan
          };

          if (options.json) {
            console.log(JSON.stringify(summary, null, 2));
          } else {
            console.log(`[dry-run] Article: "${docTitle}" -> ${summary.targetDocPath}`);
            console.log(`[dry-run] Companion assets/ Images (${imagePlan.length}):`);
            for (const img of imagePlan) {
              console.log(
                `  - ${img.file}: ${formatSize(img.originalBytes)} -> ${formatSize(img.uploadBytes)}${
                  img.cached ? " (cached)" : ""
                }`
              );
            }
            console.log(`[dry-run] Companion Nodes (${companionPlan.length}):`);
            for (const c of companionPlan) {
              console.log(
                `  - ${c.file} -> ${c.existingNodePath ?? "(new base36 node)"} (embeds ${c.htmlEmbeddedAssets.length} asset(s))`
              );
            }
          }
          return;
        }

        // 2. Determine target container directory (before uploading images so images go into <containerDir>/assets/)
        let containerDir = state.containerPath;
        if (!explicitDocPath && parentPathInput) {
          if (options.folder && !containerDir) {
            const createdDir = await apiRequest<{ path: string; node: SpaceNode }>("/api/fs/mkdir", {
              method: "POST",
              body: JSON.stringify({
                parentPath: parentPathInput,
                title: docTitle,
                parents: true
              })
            });
            containerDir = createdDir.path;
            state.containerPath = containerDir;
          } else {
            containerDir ??= parentPathInput;
          }
        } else if (explicitDocPath) {
          const docSegs = explicitDocPath.split("/").filter(Boolean);
          containerDir = `/${docSegs.slice(0, -1).join("/")}`;
        }

        const assetsDir = `${containerDir!.replace(/\/+$/, "")}/assets`;

        // 3. Upload or incrementally reuse companion images inside <containerDir>/assets/
        const resolvedLibraryUrls = new Map<
          string,
          { relUrl: string; fullUrl: string; nodePath?: string; originalBytes: number; finalBytes: number; reused: boolean }
        >();

        for (const [relKey, absPath] of libraryImageFiles.entries()) {
          const prep = await prepareUploadPayload(absPath, {
            compress: options.compress,
            maxWidth,
            quality
          });

          const prevMount = state.mountedNodes[relKey];
          const prevLib = state.libraryAssets[relKey];
          if (prevMount && prevMount.localSha256 === prep.sha256 && prevLib?.url) {
            resolvedLibraryUrls.set(relKey, {
              relUrl: prevLib.url,
              fullUrl: `${webOrigin}${prevLib.url}`,
              nodePath: prevMount.nodePath,
              originalBytes: prep.originalBytes,
              finalBytes: prevLib.sizeBytes || prep.buffer.length,
              reused: true
            });
            continue;
          }

          const form = new FormData();
          form.append(
            "file",
            new Blob([new Uint8Array(prep.buffer)], { type: prep.mimeType }),
            prep.filename
          );

          let uploadRes: { path: string; asset: SpaceAsset; unchanged?: boolean };
          if (prevMount?.nodePath) {
            const qs = new URLSearchParams({
              path: prevMount.nodePath,
              overwrite: "true",
              title: basename(absPath)
            });
            uploadRes = await apiRequest<{ path: string; asset: SpaceAsset; unchanged?: boolean }>(
              `/api/fs/put?${qs}`,
              { method: "POST", body: form }
            );
          } else {
            const qs = new URLSearchParams({
              parentPath: assetsDir,
              parents: "true",
              title: basename(absPath)
            });
            uploadRes = await apiRequest<{ path: string; asset: SpaceAsset }>(
              `/api/fs/put?${qs}`,
              { method: "POST", body: form }
            );
          }

          state.mountedNodes[relKey] = {
            localSha256: prep.sha256,
            nodePath: uploadRes.path,
            assetId: uploadRes.asset.id
          };
          state.libraryAssets[relKey] = {
            localSha256: prep.sha256,
            assetId: uploadRes.asset.id,
            url: uploadRes.asset.url,
            sizeBytes: uploadRes.asset.sizeBytes
          };

          resolvedLibraryUrls.set(relKey, {
            relUrl: uploadRes.asset.url,
            fullUrl: `${webOrigin}${uploadRes.asset.url}`,
            nodePath: uploadRes.path,
            originalBytes: prep.originalBytes,
            finalBytes: uploadRes.asset.sizeBytes,
            reused: Boolean(uploadRes.unchanged)
          });
        }

        // 4. Upload or in-place overwrite companion HTML / file nodes
        const resolvedCompanionPaths = new Map<string, { nodePath: string; fullscreenUrl?: string }>();

        for (const comp of companionNodeRefs) {
          let payloadBuf: Buffer;
          let mimeType: string;
          let filename = basename(comp.absFilePath);

          if (isHtmlFile(comp.absFilePath)) {
            const entry = htmlContents.get(comp.relKey)!;
            const htmlMap = new Map<string, string>();
            for (const sub of entry.refs) {
              const lib = resolvedLibraryUrls.get(sub.relKey);
              if (lib) {
                // Use full HTTPS origin URL inside standalone HTML so it works both in Blogus srcDoc and offline/standalone
                htmlMap.set(sub.rawTarget, `${lib.fullUrl}${sub.suffix}`);
              }
            }
            const rewrittenHtml = rewriteHtmlLocalAssets(entry.rawHtml, htmlMap);
            payloadBuf = Buffer.from(rewrittenHtml, "utf8");
            mimeType = "text/html";
          } else {
            const prep = await prepareUploadPayload(comp.absFilePath, { compress: false });
            payloadBuf = prep.buffer;
            mimeType = prep.mimeType;
          }

          const existingMount = state.mountedNodes[comp.relKey];
          const form = new FormData();
          form.append("file", new Blob([new Uint8Array(payloadBuf)], { type: mimeType }), filename);

          const htmlTitle = isHtmlFile(comp.absFilePath)
            ? (htmlContents.get(comp.relKey)?.rawHtml.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || filename)
            : filename;

          let finalNodePath: string;
          if (existingMount?.nodePath) {
            const qs = new URLSearchParams({
              path: existingMount.nodePath,
              overwrite: "true",
              title: htmlTitle
            });
            const res = await apiRequest<{ path: string; asset: SpaceAsset }>(`/api/fs/put?${qs}`, {
              method: "POST",
              body: form
            });
            finalNodePath = res.path;
            state.mountedNodes[comp.relKey] = {
              localSha256: res.asset.sha256 ?? "",
              nodePath: res.path,
              assetId: res.asset.id
            };
          } else {
            const qs = new URLSearchParams({
              parentPath: containerDir!,
              parents: "true",
              title: htmlTitle
            });
            const res = await apiRequest<{ path: string; asset: SpaceAsset }>(`/api/fs/put?${qs}`, {
              method: "POST",
              body: form
            });
            finalNodePath = res.path;
            state.mountedNodes[comp.relKey] = {
              localSha256: res.asset.sha256 ?? "",
              nodePath: res.path,
              assetId: res.asset.id
            };
          }

          resolvedCompanionPaths.set(comp.relKey, {
            nodePath: finalNodePath,
            ...(isHtmlFile(comp.absFilePath)
              ? { fullscreenUrl: `${webOrigin}/spaces${finalNodePath}?fullscreen=1` }
              : {})
          });
        }

        // 5. Rewrite Markdown local links/images in memory & write document
        const mdReplaceMap = new Map<string, string>();
        for (const r of mdRefs) {
          if (isImageFile(r.absFilePath)) {
            const lib = resolvedLibraryUrls.get(r.relKey);
            if (lib) {
              mdReplaceMap.set(r.rawTarget, `${lib.relUrl}${r.suffix}`);
            }
          } else {
            const comp = resolvedCompanionPaths.get(r.relKey);
            if (comp) {
              mdReplaceMap.set(r.rawTarget, `${comp.nodePath}${r.suffix}`);
            }
          }
        }

        const finalMarkdownBody = rewriteMarkdownLocalFiles(parsedMd.body, mdReplaceMap);
        const finalCoverUrl = coverLocalRelKey
          ? resolvedLibraryUrls.get(coverLocalRelKey)?.relUrl
          : rawCover;

        const writeBody = {
          ...(explicitDocPath ? { path: explicitDocPath } : { parentPath: containerDir! }),
          title: docTitle,
          content: finalMarkdownBody,
          excerpt: docExcerpt,
          coverImageUrl: finalCoverUrl,
          tags: docTags,
          parents: true
        };

        const docRes = await apiRequest<{
          path: string;
          node: SpaceNode;
          document: SpaceDocument;
          created: boolean;
        }>("/api/fs/write", {
          method: "PUT",
          body: JSON.stringify(writeBody)
        });

        state.docPath = docRes.path;
        manifest.targets[mdKey] = state;
        if (useManifest) {
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        }

        // 6. Verify outbound links
        const checkScope = containerDir ?? spacePath;
        const linkCheck = await apiRequest<{ path: string; broken: FsBrokenLinkEntry[] }>(
          `/api/fs/links?${new URLSearchParams({ path: checkScope, check: "true" })}`
        );

        const docWebUrl = `${webOrigin}/spaces${docRes.path}`;
        const htmlDemos = Array.from(resolvedCompanionPaths.entries())
          .filter(([, v]) => Boolean(v.fullscreenUrl))
          .map(([file, v]) => ({
            file,
            nodePath: v.nodePath,
            fullscreenUrl: v.fullscreenUrl!
          }));

        let origTotal = 0;
        let finalTotal = 0;
        for (const item of resolvedLibraryUrls.values()) {
          origTotal += item.originalBytes;
          finalTotal += item.finalBytes;
        }

        if (options.json) {
          console.log(
            JSON.stringify(
              {
                created: docRes.created,
                docPath: docRes.path,
                docWebUrl,
                htmlDemos,
                libraryImageCount: resolvedLibraryUrls.size,
                imageBytesOriginal: origTotal,
                imageBytesUploaded: finalTotal,
                brokenLinks: linkCheck.broken
              },
              null,
              2
            )
          );
          return;
        }

        console.log(`${docRes.created ? "Published" : "Updated"} ${docRes.path}`);
        console.log(`Article URL: ${docWebUrl}`);
        for (const demo of htmlDemos) {
          console.log(`HTML Demo:   ${demo.fullscreenUrl}  (${demo.file})`);
        }
        if (resolvedLibraryUrls.size > 0) {
          console.log(
            `Images:      ${resolvedLibraryUrls.size} image(s) stored in ${assetsDir} (${formatSize(origTotal)} -> ${formatSize(finalTotal)})`
          );
        }
        if (linkCheck.broken.length > 0) {
          console.error(`Warning: ${linkCheck.broken.length} broken internal link(s) detected under ${checkScope}`);
        }
      }
    );
}
