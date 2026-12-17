import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type {
  DocumentLinksSummary,
  FsBrokenLinkEntry,
  FsEntry,
  FsSearchHit,
  FsTreeNode,
  SpaceAsset,
  SpaceDocument,
  SpaceNode
} from "@blogus/shared";
import type { Command } from "commander";
import { compactHitTitle, formatTreeLines } from "../lib/format-tree.js";
import { parseMarkdownFrontmatter } from "../lib/frontmatter.js";
import { apiFetchRaw, apiRequest } from "../lib/http.js";
import { prepareUploadPayload } from "../lib/image-compress.js";
import { isImageFile } from "../lib/mime.js";
import { parseCliTargetInput, resolveCliTarget } from "../lib/target.js";

function formatSize(bytes?: number): string {
  if (bytes === undefined) return "-";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function formatKindBadge(entry: FsEntry): string {
  if (entry.kind === "space") return `space:${entry.visibility ?? "private"}`;
  if (entry.kind === "folder") return "dir";
  if (entry.kind === "doc") {
    return entry.hasChildren ? "doc+" : "doc";
  }
  if (entry.mimeType?.startsWith("image/")) return "img";
  return "file";
}

function normalizeWritePath(raw: string): string {
  const parsed = parseCliTargetInput(raw);
  if (parsed.kind === "node") {
    throw new Error(`Short link /n/${parsed.nodeId} cannot be used as a creation target; pass a virtual path instead.`);
  }
  return parsed.path;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return "";
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function formatFrontmatter(doc: SpaceDocument, path: string): string {
  const lines = [
    "---",
    `title: ${JSON.stringify(doc.title)}`,
    `path: ${JSON.stringify(path)}`,
    `format: ${doc.contentFormat}`
  ];
  if (doc.tags.length > 0) {
    lines.push(`tags: [${doc.tags.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (doc.excerpt) {
    lines.push(`excerpt: ${JSON.stringify(doc.excerpt)}`);
  }
  if (doc.publishedAt) {
    lines.push(`publishedAt: ${JSON.stringify(doc.publishedAt)}`);
  }
  lines.push(`updatedAt: ${JSON.stringify(doc.updatedAt)}`);
  lines.push("---", "");
  return lines.join("\n");
}

export function registerFsCommands(program: Command) {
  program
    .command("ls")
    .description("List spaces or directory/document children")
    .argument("[path]", "Virtual path or web URL (default: /)", "/")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({ path });
      const result = await apiRequest<{ path: string; entries: FsEntry[] }>(`/api/fs/ls?${qs}`);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      for (const entry of result.entries) {
        const badge = `[${formatKindBadge(entry)}]`;
        const size = entry.kind === "asset" ? formatSize(entry.sizeBytes) : "-";
        const title = entry.title !== entry.name ? `\t${entry.title}` : "";
        console.log(`${badge}\t${size}\t${entry.path}${title}`);
      }
    });

  program
    .command("tree")
    .description("Display spaces and nodes in a compact, deduplicated tree view")
    .argument("[path]", "Virtual path or web URL (default: /)", "/")
    .option("-d, --depth <depth>", "Max tree depth")
    .option("--full", "Expand all leaf nodes and keep full raw titles")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { depth?: string; full?: boolean; json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({ path });
      if (options.depth) qs.set("depth", options.depth);
      const result = await apiRequest<{ path: string; tree: FsTreeNode[] }>(`/api/fs/tree?${qs}`);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(result.path);
      for (const line of formatTreeLines(result.tree, { full: options.full })) {
        console.log(line);
      }
    });

  program
    .command("search")
    .alias("find")
    .description("Search documents across readable spaces by keyword, tag, or list recent updates")
    .argument("[query...]", "Search keywords (omit to list most recently updated documents)")
    .option("-p, --path <path>", "Scope to a space or directory path (default: /)", "/")
    .option("--tag <tag>", "Filter by tag")
    .option("-n, --limit <limit>", "Max results (1-100, default: 20)", "20")
    .option("-r, --recent", "List most recently updated documents (default when query is omitted)")
    .option("--json", "Output raw JSON")
    .action(
      async (
        queryParts: string[],
        options: { path: string; tag?: string; limit: string; recent?: boolean; json?: boolean }
      ) => {
        const scopePath = await resolveCliTarget(options.path);
        const queryText = queryParts.join(" ").trim();
        const qs = new URLSearchParams({
          path: scopePath,
          limit: options.limit
        });
        if (queryText) qs.set("q", queryText);
        if (options.tag) qs.set("tag", options.tag);

        const result = await apiRequest<{
          path: string;
          query: string;
          hits: FsSearchHit[];
        }>(`/api/fs/search?${qs}`);

        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.hits.length === 0) {
          console.log("(no matching documents)");
          return;
        }

        const tokens = queryText
          ? queryText
              .toLowerCase()
              .split(/\s+/)
              .filter(Boolean)
          : [];

        for (const hit of result.hits) {
          const shortTitle = compactHitTitle(hit.path, hit.title);
          const titlePart = shortTitle ? `  (${shortTitle})` : "";
          const datePart = `  [${hit.updatedAt.slice(0, 10)}]`;
          const tagPart = hit.tags.length > 0 ? `  #${hit.tags.join(" #")}` : "";
          console.log(`${hit.path}${titlePart}${datePart}${tagPart}`);

          if (tokens.length > 0 && hit.snippet) {
            const headerLower = `${hit.path} ${hit.title}`.toLowerCase();
            const needsContext = tokens.some((t) => !headerLower.includes(t));
            if (needsContext) {
              console.log(`  ↳ ${hit.snippet}`);
            }
          }
        }
      }
    );

  program
    .command("stat")
    .description("Show metadata for a space, folder, document, or asset")
    .argument("<path>", "Virtual path, web URL, or /n/<nodeId>")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({ path });
      const result = await apiRequest<{
        entry: FsEntry;
        asset?: SpaceAsset;
        links?: DocumentLinksSummary;
      }>(`/api/fs/stat?${qs}`);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      const e = result.entry;
      console.log(`Path:       ${e.path}`);
      console.log(`Kind:       ${formatKindBadge(e)}`);
      console.log(`Title:      ${e.title}`);
      console.log(`ID:         ${e.id}`);
      if (e.docId) console.log(`Doc ID:     ${e.docId}`);
      if (result.links) {
        console.log(
          `Links:      ${result.links.outbound.length} outbound, ${result.links.backlinks.length} backlinks`
        );
      }
      if (e.assetId) console.log(`Asset ID:   ${e.assetId}`);
      if (result.asset) {
        console.log(`MIME:       ${result.asset.mimeType}`);
        console.log(`Size:       ${formatSize(result.asset.sizeBytes)}`);
        console.log(`URL:        ${result.asset.url}`);
      }
      console.log(`Updated At: ${e.updatedAt}`);
    });

  program
    .command("cat")
    .description("Print document Markdown content to stdout")
    .argument("<path>", "Document virtual path, web URL, or /n/<nodeId>")
    .option("--frontmatter", "Include YAML frontmatter header")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { frontmatter?: boolean; json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({ path });
      const result = await apiRequest<{
        kind: "doc" | "asset";
        path: string;
        document?: SpaceDocument;
        asset?: SpaceAsset;
      }>(`/api/fs/read?${qs}`);

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      if (result.kind !== "doc" || !result.document) {
        throw new Error(`Path is an asset (${result.asset?.mimeType}); use "blogus-cli get ${path}" to download it.`);
      }

      const prefix = options.frontmatter ? formatFrontmatter(result.document, result.path) : "";
      process.stdout.write(`${prefix}${result.document.content}`);
      if (!result.document.content.endsWith("\n")) {
        process.stdout.write("\n");
      }
    });

  program
    .command("mkdir")
    .description("Create a folder node in a space (use --in <parentPath> to auto-generate a 6-char base36 slug)")
    .argument("[path]", "Target folder path (e.g. /eng/backend/api)")
    .option("--in <parentPath>", "Parent directory path; server generates a 6-char base36 folder name")
    .option("-t, --title <title>", "Display title")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--json", "Output raw JSON")
    .action(
      async (
        rawPath: string | undefined,
        options: { in?: string; title?: string; parents?: boolean; json?: boolean }
      ) => {
        if (!rawPath && !options.in) {
          throw new Error("Specify <path> or --in <parentPath>");
        }
        const body = options.in
          ? {
              parentPath: normalizeWritePath(options.in),
              title: options.title,
              parents: Boolean(options.parents)
            }
          : {
              path: normalizeWritePath(rawPath!),
              title: options.title,
              parents: Boolean(options.parents)
            };
        const result = await apiRequest<{ path: string; node: SpaceNode; created: boolean }>("/api/fs/mkdir", {
          method: "POST",
          body: JSON.stringify(body)
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(result.path);
      }
    );

  program
    .command("write")
    .description("Create or overwrite a document from a file or stdin (auto-parses YAML frontmatter when present)")
    .argument("[path]", "Target document path (optional if --in or frontmatter `path:` is present)")
    .option("--in <parentPath>", "Parent directory path; server generates a 6-char base36 document slug")
    .option("-f, --file <localFile>", "Read Markdown content from local file")
    .option("-t, --title <title>", "Document display title (overrides frontmatter title)")
    .option("-e, --excerpt <excerpt>", "Document excerpt (overrides frontmatter excerpt)")
    .option("-c, --cover <url>", "Cover image URL (overrides frontmatter cover)")
    .option("--tags <tags>", "Comma-separated tags (overrides frontmatter tags)")
    .option("--keep-frontmatter", "Do not strip leading YAML frontmatter block from document body")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--json", "Output raw JSON")
    .action(
      async (
        rawPath: string | undefined,
        options: {
          in?: string;
          file?: string;
          title?: string;
          excerpt?: string;
          cover?: string;
          tags?: string;
          keepFrontmatter?: boolean;
          parents?: boolean;
          json?: boolean;
        }
      ) => {
        const rawContent = options.file ? await readFile(options.file, "utf8") : await readStdin();
        const parsedFm = options.keepFrontmatter
          ? { hasFrontmatter: false, attributes: {}, body: rawContent }
          : parseMarkdownFrontmatter(rawContent);

        const effectiveTargetPath = rawPath ?? (!options.in ? parsedFm.attributes.path : undefined);
        if (!effectiveTargetPath && !options.in) {
          throw new Error("Specify <path>, --in <parentPath>, or `path:` inside Markdown YAML frontmatter");
        }

        const body = {
          ...(options.in
            ? { parentPath: normalizeWritePath(options.in) }
            : { path: normalizeWritePath(effectiveTargetPath!) }),
          title: options.title ?? parsedFm.attributes.title,
          content: parsedFm.body,
          excerpt: options.excerpt ?? parsedFm.attributes.excerpt,
          coverImageUrl: options.cover ?? parsedFm.attributes.cover,
          tags: options.tags ? parseTags(options.tags) : parsedFm.attributes.tags,
          parents: Boolean(options.parents)
        };

        const result = await apiRequest<{
          path: string;
          node: SpaceNode;
          document: SpaceDocument;
          created: boolean;
        }>("/api/fs/write", {
          method: "PUT",
          body: JSON.stringify(body)
        });

        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(`${result.created ? "Created" : "Updated"} ${result.path}`);
      }
    );

  program
    .command("put")
    .description("Upload a local image or file to a space path (use --in <parentPath> for auto base36 slug)")
    .argument("<localFile>", "Local file path")
    .argument("[remotePath]", "Destination virtual path (e.g. /eng/assets/arch.png)")
    .option("--in <parentPath>", "Parent directory path; server generates a 6-char base36 asset slug")
    .option("-t, --title <title>", "Display title")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--overwrite", "Overwrite an existing asset node at <remotePath> in place")
    .option("--direct", "Upload images directly into --in directory instead of its assets/ subdirectory")
    .option("-c, --compress", "Compress PNG/JPEG raster images to WebP before uploading")
    .option("--max-width <px>", "Max image width when --compress is enabled (default: 1600)", "1600")
    .option("--quality <q>", "WebP quality 30-100 when --compress is enabled (default: 82)", "82")
    .option("--json", "Output raw JSON")
    .action(
      async (
        localFile: string,
        rawRemotePath: string | undefined,
        options: {
          in?: string;
          title?: string;
          parents?: boolean;
          overwrite?: boolean;
          direct?: boolean;
          compress?: boolean;
          maxWidth?: string;
          quality?: string;
          json?: boolean;
        }
      ) => {
        if (!rawRemotePath && !options.in) {
          throw new Error("Specify <remotePath> or --in <parentPath>");
        }
        if (options.in && options.overwrite) {
          throw new Error("--overwrite requires an explicit <remotePath> and cannot be used with --in");
        }
        const prepared = await prepareUploadPayload(localFile, {
          compress: Boolean(options.compress),
          maxWidth: Number(options.maxWidth) || 1600,
          quality: Number(options.quality) || 82
        });

        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(prepared.buffer)], { type: prepared.mimeType }),
          prepared.filename
        );

        let targetPath = options.in
          ? normalizeWritePath(options.in)
          : options.overwrite
            ? await resolveCliTarget(rawRemotePath!)
            : normalizeWritePath(rawRemotePath!);

        let autoCreatedAssetsDir = false;
        if (options.in && !options.direct && isImageFile(localFile)) {
          const segs = targetPath.split("/").filter(Boolean);
          const alreadyInAssetsDir = segs[segs.length - 1] === "assets";
          if (!alreadyInAssetsDir) {
            targetPath = `${targetPath.replace(/\/+$/, "")}/assets`;
            autoCreatedAssetsDir = true;
          }
        }

        const qs = new URLSearchParams(
          options.in ? { parentPath: targetPath } : { path: targetPath }
        );
        if (options.parents || autoCreatedAssetsDir) qs.set("parents", "true");
        if (options.title) qs.set("title", options.title);
        else if (prepared.compressed) qs.set("title", basename(localFile));
        if (options.overwrite) qs.set("overwrite", "true");

        const result = await apiRequest<{ path: string; node: SpaceNode; asset: SpaceAsset; overwritten?: boolean }>(
          `/api/fs/put?${qs}`,
          {
            method: "POST",
            body: form
          }
        );

        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(`${result.path}\t${result.asset.url}`);
      }
    );

  program
    .command("get")
    .description("Download a document or asset to a local file")
    .argument("<remotePath>", "Remote virtual path, web URL, or /n/<nodeId>")
    .argument("[localFile]", "Destination local file path")
    .action(async (rawRemotePath: string, localFile?: string) => {
      const remotePath = await resolveCliTarget(rawRemotePath);
      const qs = new URLSearchParams({ path: remotePath });
      const result = await apiRequest<{
        kind: "doc" | "asset";
        path: string;
        node: SpaceNode;
        document?: SpaceDocument;
        asset?: SpaceAsset;
      }>(`/api/fs/read?${qs}`);

      if (result.kind === "doc" && result.document) {
        const outPath = localFile ?? (result.node.name.endsWith(".md") ? result.node.name : `${result.node.name}.md`);
        await writeFile(outPath, result.document.content, "utf8");
        console.log(`Saved ${outPath}`);
        return;
      }

      if (result.kind === "asset" && result.asset) {
        const outPath = localFile ?? result.asset.filename;
        const response = await apiFetchRaw(`${result.asset.url}?download=1`);
        const arrayBuf = await response.arrayBuffer();
        await writeFile(outPath, Buffer.from(arrayBuf));
        console.log(`Saved ${outPath}`);
        return;
      }

      throw new Error(`Unable to download ${remotePath}`);
    });

  program
    .command("mv")
    .description("Move or rename a node (supports moving across spaces)")
    .argument("<src>", "Source virtual path or web URL")
    .argument("<dst>", "Destination virtual path")
    .option("--json", "Output raw JSON")
    .action(async (rawSrc: string, rawDst: string, options: { json?: boolean }) => {
      const src = await resolveCliTarget(rawSrc);
      const dst = normalizeWritePath(rawDst);
      const result = await apiRequest<{ node: SpaceNode; path: string; warnings?: string[] }>(
        "/api/fs/move",
        {
          method: "POST",
          body: JSON.stringify({ src, dst })
        }
      );
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`${src} -> ${result.path}`);
      if (result.warnings) {
        for (const w of result.warnings) {
          console.error(`Warning: ${w}`);
        }
      }
    });

  program
    .command("links")
    .description("Inspect outbound/backlinks of a document, or scan broken internal links with --check")
    .argument("<path>", "Virtual path, web URL, or /n/<nodeId> (or space/folder path when --check is set)")
    .option("-c, --check", "Scan space or subtree for broken internal links")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { check?: boolean; json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({
        path,
        check: options.check ? "true" : "false"
      });

      if (options.check) {
        const result = await apiRequest<{ path: string; broken: FsBrokenLinkEntry[] }>(
          `/api/fs/links?${qs}`
        );
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
        } else if (result.broken.length === 0) {
          console.log(`OK: 0 broken links under ${result.path}`);
        } else {
          console.log(`Found ${result.broken.length} broken link(s) under ${result.path}:`);
          for (const b of result.broken) {
            console.log(`  ${b.sourcePath} -> ${b.targetPath}\t(${b.sourceTitle})`);
          }
          process.exitCode = 1;
        }
        return;
      }

      const result = await apiRequest<{
        path: string;
        entry: FsEntry;
        links: DocumentLinksSummary;
      }>(`/api/fs/links?${qs}`);

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      const { outbound, backlinks } = result.links;
      console.log(`Outbound (${outbound.length}):`);
      if (outbound.length === 0) {
        console.log("  (none)");
      } else {
        for (const item of outbound) {
          const status = item.broken ? "[broken]" : `[${item.kind}]`;
          console.log(`  ${status}\t${item.path}\t${item.title}`);
        }
      }

      console.log(`Backlinks (${backlinks.length}):`);
      if (backlinks.length === 0) {
        console.log("  (none)");
      } else {
        for (const item of backlinks) {
          console.log(`  [${item.kind}]\t${item.path}\t${item.title}`);
        }
      }
    });

  program
    .command("rm")
    .description("Remove a node from a space")
    .argument("<path>", "Virtual path or web URL to remove")
    .option("-r, --recursive", "Recursively delete node and all descendants")
    .option("--json", "Output raw JSON")
    .action(async (rawPath: string, options: { recursive?: boolean; json?: boolean }) => {
      const path = await resolveCliTarget(rawPath);
      const qs = new URLSearchParams({
        path,
        recursive: options.recursive ? "true" : "false"
      });
      const result = await apiRequest<{ ok: boolean; path: string }>(`/api/fs/rm?${qs}`, {
        method: "DELETE"
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Removed ${result.path}`);
    });
}
