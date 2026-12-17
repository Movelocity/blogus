import type { SpaceAsset } from "@blogus/shared";
import type { Command } from "commander";
import { readConfig } from "../lib/config.js";
import { apiRequest } from "../lib/http.js";
import { prepareUploadPayload } from "../lib/image-compress.js";
import { parseCliTargetInput } from "../lib/target.js";

function formatSize(bytes?: number): string {
  if (bytes === undefined) return "-";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}M`;
}

function deriveWebOrigin(apiBaseUrl: string, webBaseUrl?: string): string {
  if (webBaseUrl) return webBaseUrl.replace(/\/+$/, "");
  try {
    const u = new URL(apiBaseUrl);
    if ((u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "3009") {
      u.port = "5177";
      return u.toString().replace(/\/+$/, "");
    }
    return u.origin;
  } catch {
    return apiBaseUrl.replace(/\/+$/, "");
  }
}

function extractSpacePath(rawSpace: string): string {
  const parsed = parseCliTargetInput(rawSpace);
  if (parsed.kind === "node") {
    throw new Error("Pass a space path such as /blog rather than a /n/<nodeId> shortlink");
  }
  const segs = parsed.path.split("/").filter(Boolean);
  if (segs.length === 0) {
    throw new Error("Specify a space path such as /blog or /saved");
  }
  return `/${segs[0]}`;
}

export function registerAssetCommands(program: Command) {
  const assetCmd = program
    .command("asset")
    .description("Manage space image/asset library without cluttering directory trees");

  assetCmd
    .command("ls")
    .description("List assets in a space library (pass --orphans to find unreferenced assets)")
    .argument("[spacePath]", "Space virtual path (default: /blog)", "/blog")
    .option("--images", "Only list image assets")
    .option("--orphans", "Only list unreferenced orphan library assets")
    .option("--json", "Output raw JSON")
    .action(
      async (
        rawSpace: string,
        options: { images?: boolean; orphans?: boolean; json?: boolean }
      ) => {
        const spacePath = extractSpacePath(rawSpace);
        const qs = new URLSearchParams({ path: spacePath });
        if (options.images) qs.set("kind", "image");
        if (options.orphans) qs.set("orphans", "true");

        const result = await apiRequest<{ spaceSlug: string; assets: SpaceAsset[] }>(
          `/api/fs/assets?${qs}`
        );

        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.assets.length === 0) {
          console.log(options.orphans ? "(no orphan library assets)" : "(no assets in space)");
          return;
        }

        for (const item of result.assets) {
          const dims = item.width && item.height ? `${item.width}x${item.height}` : "-";
          console.log(
            `${item.id}\t${formatSize(item.sizeBytes)}\t${dims}\t${item.mimeType}\t${item.filename}\t${item.url}`
          );
        }
      }
    );

  assetCmd
    .command("put")
    .description("Upload file(s) to a space library (auto-compresses raster images to WebP and deduplicates by SHA-256)")
    .argument("<files...>", "Local file path(s)")
    .option("-s, --space <spacePath>", "Target space path (default: /blog)", "/blog")
    .option("--no-compress", "Disable automatic WebP compression for PNG/JPEG images")
    .option("--max-width <px>", "Max image width when compressing (default: 1600)", "1600")
    .option("--quality <q>", "WebP quality 30-100 (default: 82)", "82")
    .option("--md", "Print ready-to-paste Markdown image syntax")
    .option("--full-url", "Print full absolute https:// URL instead of relative /api/assets/:id/raw")
    .option("--json", "Output raw JSON")
    .action(
      async (
        files: string[],
        options: {
          space: string;
          compress: boolean;
          maxWidth: string;
          quality: string;
          md?: boolean;
          fullUrl?: boolean;
          json?: boolean;
        }
      ) => {
        const spacePath = extractSpacePath(options.space);
        const cfg = await readConfig();
        const webOrigin = deriveWebOrigin(cfg.apiBaseUrl, cfg.webBaseUrl);
        const maxWidth = Number(options.maxWidth) || 1600;
        const quality = Number(options.quality) || 82;

        const uploaded: Array<{
          localFile: string;
          asset: SpaceAsset;
          fullUrl: string;
          deduplicated: boolean;
          compressed: boolean;
          originalBytes: number;
        }> = [];

        for (const file of files) {
          const prepared = await prepareUploadPayload(file, {
            compress: options.compress,
            maxWidth,
            quality
          });

          const form = new FormData();
          form.append(
            "file",
            new Blob([new Uint8Array(prepared.buffer)], { type: prepared.mimeType }),
            prepared.filename
          );

          const qs = new URLSearchParams({ path: spacePath });
          const res = await apiRequest<{
            spaceSlug: string;
            asset: SpaceAsset;
            deduplicated: boolean;
          }>(`/api/fs/assets?${qs}`, {
            method: "POST",
            body: form
          });

          uploaded.push({
            localFile: file,
            asset: res.asset,
            fullUrl: `${webOrigin}${res.asset.url}`,
            deduplicated: res.deduplicated,
            compressed: prepared.compressed,
            originalBytes: prepared.originalBytes
          });
        }

        if (options.json) {
          console.log(JSON.stringify({ spacePath, items: uploaded }, null, 2));
          return;
        }

        for (const item of uploaded) {
          const displayUrl = options.fullUrl ? item.fullUrl : item.asset.url;
          if (options.md) {
            const alt = item.asset.filename.replace(/\.[^.]+$/, "");
            console.log(`![${alt}](${displayUrl})`);
          } else {
            const noteParts: string[] = [];
            if (item.compressed) {
              noteParts.push(`${formatSize(item.originalBytes)}->${formatSize(item.asset.sizeBytes)}`);
            } else {
              noteParts.push(formatSize(item.asset.sizeBytes));
            }
            if (item.deduplicated) noteParts.push("dedup");
            console.log(`${item.localFile}\t${displayUrl}\t(${noteParts.join(", ")})`);
          }
        }
      }
    );

  assetCmd
    .command("prune")
    .description("Remove orphan library assets not mounted in the tree and not referenced by any document")
    .argument("[spacePath]", "Space virtual path (default: /blog)", "/blog")
    .option("--dry-run", "Preview orphan assets without deleting them")
    .option("--json", "Output raw JSON")
    .action(async (rawSpace: string, options: { dryRun?: boolean; json?: boolean }) => {
      const spacePath = extractSpacePath(rawSpace);
      const qs = new URLSearchParams({
        path: spacePath,
        dryRun: options.dryRun ? "true" : "false"
      });
      const result = await apiRequest<{
        spaceSlug: string;
        dryRun: boolean;
        deletedCount: number;
        freedBytes: number;
        assets: SpaceAsset[];
      }>(`/api/fs/assets/prune?${qs}`, {
        method: "POST"
      });

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      if (result.deletedCount === 0) {
        console.log(`No orphan library assets found in ${spacePath}.`);
        return;
      }

      const verb = result.dryRun ? "Would prune" : "Pruned";
      console.log(
        `${verb} ${result.deletedCount} orphan asset(s) in ${spacePath} (${formatSize(result.freedBytes)}):`
      );
      for (const a of result.assets) {
        console.log(`  ${a.id}\t${formatSize(a.sizeBytes)}\t${a.filename}`);
      }
    });
}
