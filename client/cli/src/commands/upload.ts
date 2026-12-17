import type { SpaceAsset } from "@blogus/shared";
import type { Command } from "commander";
import { apiRequest } from "../lib/http.js";
import { prepareUploadPayload } from "../lib/image-compress.js";
import { parseCliTargetInput } from "../lib/target.js";

export function registerUploadCommands(program: Command) {
  program
    .command("upload")
    .description("Upload an image/file and print its URL (pass -s /<space> to store in controlled space library)")
    .argument("<path>", "File path")
    .option("-s, --space <spacePath>", "Store in a space asset library (e.g. /blog) with SHA-256 deduplication")
    .option("-c, --compress", "Compress PNG/JPEG raster images to WebP before uploading")
    .option("--max-width <px>", "Max image width when --compress is enabled (default: 1600)", "1600")
    .option("--quality <q>", "WebP quality 30-100 when --compress is enabled (default: 82)", "82")
    .action(
      async (
        path: string,
        options: { space?: string; compress?: boolean; maxWidth?: string; quality?: string }
      ) => {
        const prepared = await prepareUploadPayload(path, {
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

        if (options.space) {
          const parsed = parseCliTargetInput(options.space);
          if (parsed.kind === "node") {
            throw new Error("Pass a space path such as /blog rather than /n/<nodeId>");
          }
          const segs = parsed.path.split("/").filter(Boolean);
          if (segs.length === 0) {
            throw new Error("Specify a space path such as /blog");
          }
          const qs = new URLSearchParams({ path: `/${segs[0]}` });
          const res = await apiRequest<{ asset: SpaceAsset }>(`/api/fs/assets?${qs}`, {
            method: "POST",
            body: form
          });
          console.log(res.asset.url);
          return;
        }

        const result = await apiRequest<{ file: { url: string } }>("/api/upload", {
          method: "POST",
          body: form
        });
        console.log(result.file.url);
      }
    );
}
