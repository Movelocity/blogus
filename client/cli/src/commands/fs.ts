import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type {
  DocumentLinksSummary,
  FsBrokenLinkEntry,
  FsEntry,
  FsTreeNode,
  SpaceAsset,
  SpaceDocument,
  SpaceNode
} from "@blogus/shared";
import type { Command } from "commander";
import { apiFetchRaw, apiRequest } from "../lib/http.js";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".csv": "text/csv",
  ".zip": "application/zip"
};

function guessMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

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

function printTree(nodes: FsTreeNode[], prefix = "") {
  nodes.forEach((node, index) => {
    const isLast = index === nodes.length - 1;
    const connector = isLast ? "└── " : "├── ";
    const badge = `[${formatKindBadge(node)}]`;
    const titlePart = node.title && node.title !== node.name ? `  (${node.title})` : "";
    console.log(`${prefix}${connector}${node.name} ${badge}${titlePart}`);
    if (node.children.length > 0) {
      printTree(node.children, `${prefix}${isLast ? "    " : "│   "}`);
    }
  });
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
    .argument("[path]", "Virtual path (default: /)", "/")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { json?: boolean }) => {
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
    .description("Display spaces and nodes in a tree view")
    .argument("[path]", "Virtual path (default: /)", "/")
    .option("-d, --depth <depth>", "Max tree depth")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { depth?: string; json?: boolean }) => {
      const qs = new URLSearchParams({ path });
      if (options.depth) qs.set("depth", options.depth);
      const result = await apiRequest<{ path: string; tree: FsTreeNode[] }>(`/api/fs/tree?${qs}`);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(result.path);
      printTree(result.tree);
    });

  program
    .command("stat")
    .description("Show metadata for a space, folder, document, or asset")
    .argument("<path>", "Virtual path")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { json?: boolean }) => {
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
    .argument("<path>", "Document virtual path (e.g. /blog/hello)")
    .option("--frontmatter", "Include YAML frontmatter header")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { frontmatter?: boolean; json?: boolean }) => {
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
    .description("Create a folder node in a space")
    .argument("<path>", "Target folder path (e.g. /eng/backend/api)")
    .option("-t, --title <title>", "Display title")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { title?: string; parents?: boolean; json?: boolean }) => {
      const result = await apiRequest<{ path: string; node: SpaceNode; created: boolean }>("/api/fs/mkdir", {
        method: "POST",
        body: JSON.stringify({
          path,
          title: options.title,
          parents: Boolean(options.parents)
        })
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(result.path);
    });

  program
    .command("write")
    .description("Create or overwrite a document from a file or stdin")
    .argument("<path>", "Target document path (e.g. /eng/dev/api-spec)")
    .option("-f, --file <localFile>", "Read Markdown content from local file")
    .option("-t, --title <title>", "Document display title")
    .option("-e, --excerpt <excerpt>", "Document excerpt")
    .option("-c, --cover <url>", "Cover image URL")
    .option("--tags <tags>", "Comma-separated tags")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--json", "Output raw JSON")
    .action(
      async (
        path: string,
        options: {
          file?: string;
          title?: string;
          excerpt?: string;
          cover?: string;
          tags?: string;
          parents?: boolean;
          json?: boolean;
        }
      ) => {
        const content = options.file ? await readFile(options.file, "utf8") : await readStdin();

        const result = await apiRequest<{
          path: string;
          node: SpaceNode;
          document: SpaceDocument;
          created: boolean;
        }>("/api/fs/write", {
          method: "PUT",
          body: JSON.stringify({
            path,
            title: options.title,
            content,
            excerpt: options.excerpt,
            coverImageUrl: options.cover,
            tags: options.tags ? parseTags(options.tags) : undefined,
            parents: Boolean(options.parents)
          })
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
    .description("Upload a local image or file to a space path")
    .argument("<localFile>", "Local file path")
    .argument("<remotePath>", "Destination virtual path (e.g. /eng/assets/arch.png)")
    .option("-t, --title <title>", "Display title")
    .option("-p, --parents", "Create missing parent folders automatically")
    .option("--json", "Output raw JSON")
    .action(
      async (
        localFile: string,
        remotePath: string,
        options: { title?: string; parents?: boolean; json?: boolean }
      ) => {
        const buffer = await readFile(localFile);
        const filename = basename(localFile);
        const mimeType = guessMimeType(localFile);

        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);

        const qs = new URLSearchParams({ path: remotePath });
        if (options.parents) qs.set("parents", "true");
        if (options.title) qs.set("title", options.title);

        const result = await apiRequest<{ path: string; node: SpaceNode; asset: SpaceAsset }>(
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
    .argument("<remotePath>", "Remote virtual path")
    .argument("[localFile]", "Destination local file path")
    .action(async (remotePath: string, localFile?: string) => {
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
    .argument("<src>", "Source virtual path")
    .argument("<dst>", "Destination virtual path")
    .option("--json", "Output raw JSON")
    .action(async (src: string, dst: string, options: { json?: boolean }) => {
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
    .argument("<path>", "Virtual path (document path, or space/folder path when --check is set)")
    .option("-c, --check", "Scan space or subtree for broken internal links")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { check?: boolean; json?: boolean }) => {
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
    .argument("<path>", "Virtual path to remove")
    .option("-r, --recursive", "Recursively delete node and all descendants")
    .option("--json", "Output raw JSON")
    .action(async (path: string, options: { recursive?: boolean; json?: boolean }) => {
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
