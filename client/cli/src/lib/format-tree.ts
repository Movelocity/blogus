import type { FsEntry, FsTreeNode } from "@blogus/shared";

const MAX_INLINE_LEAVES = 8;

/**
 * 消除子节点对父节点标题的冗余复读：
 * 例如父目录 title="工程师的传承卷"，子文档 name="拆解", title="拆解 · 工程师的传承卷" -> 返回 ""
 */
export function compactNodeTitle(
  node: Pick<FsEntry, "name" | "title">,
  parent?: Pick<FsEntry, "kind" | "name" | "title">
): string {
  const name = node.name.trim();
  const title = (node.title ?? "").trim();
  if (!title || title === name) {
    return "";
  }

  if (parent && parent.kind !== "space") {
    const pTitle = (parent.title ?? "").trim();
    const pName = parent.name.trim();

    if (title === pTitle || title === pName) {
      return "";
    }

    if (title.startsWith(name)) {
      const rest = title
        .slice(name.length)
        .replace(/^[\s·•\-—–:：/|]+/, "")
        .trim();
      if (!rest || rest === pTitle || rest === pName) {
        return "";
      }
    }

    for (const candidate of [pTitle, pName]) {
      if (candidate.length >= 2 && title.endsWith(candidate)) {
        const before = title.slice(0, title.length - candidate.length);
        const trimmedHead = before.replace(/[\s·•\-—–:：/|]+$/, "").trim();
        if (trimmedHead.length < before.length) {
          return trimmedHead === name ? "" : trimmedHead;
        }
      }
    }
  }

  return title;
}

/** 消除文档标题对自身路径尾段名的冗余前缀（如 path="/topics/.../拆解", title="拆解 · 枕头怎么选" -> "枕头怎么选"） */
export function compactHitTitle(path: string, title: string): string {
  const leaf = path.split("/").filter(Boolean).pop()?.trim() ?? "";
  const trimmed = title.trim();
  if (!trimmed || trimmed === leaf) return "";
  if (leaf && trimmed.startsWith(leaf)) {
    const rest = trimmed.slice(leaf.length).replace(/^[\s·•\-—–:：/|]+/, "").trim();
    if (rest) return rest;
  }
  return trimmed;
}

function formatFullBadge(entry: FsEntry): string {
  if (entry.kind === "space") return `space:${entry.visibility ?? "private"}`;
  if (entry.kind === "folder") return "dir";
  if (entry.kind === "doc") return entry.hasChildren ? "doc+" : "doc";
  if (entry.mimeType?.startsWith("image/")) return "img";
  return "file";
}

function formatCompactLabel(node: FsTreeNode): string {
  if (node.kind === "space") {
    return `${node.name}/ [${node.visibility ?? "private"}]`;
  }
  if (node.kind === "folder") {
    return `${node.name}/`;
  }
  if (node.kind === "doc") {
    return node.children.length > 0 || node.hasChildren ? `${node.name}/ [doc+]` : node.name;
  }
  return `${node.name} [${node.mimeType?.startsWith("image/") ? "img" : "file"}]`;
}

function formatInlineLeaf(node: FsTreeNode): string {
  if (node.kind === "doc") return node.name;
  return `${node.name} [${node.mimeType?.startsWith("image/") ? "img" : "file"}]`;
}

function canInlineLeaves(node: FsTreeNode): boolean {
  if (node.kind === "space") return false;
  if (node.children.length === 0 || node.children.length > MAX_INLINE_LEAVES) return false;
  return node.children.every(
    (ch) => ch.children.length === 0 && ch.kind !== "folder" && compactNodeTitle(ch, node) === ""
  );
}

export function formatTreeLines(
  nodes: FsTreeNode[],
  options: { full?: boolean } = {},
  prefix = "",
  parent?: FsTreeNode
): string[] {
  const lines: string[] = [];

  nodes.forEach((node, index) => {
    const isLast = index === nodes.length - 1;
    const connector = isLast ? "└── " : "├── ";
    const childPrefix = `${prefix}${isLast ? "    " : "│   "}`;

    if (options.full) {
      const badge = `[${formatFullBadge(node)}]`;
      const titlePart = node.title && node.title !== node.name ? `  (${node.title})` : "";
      lines.push(`${prefix}${connector}${node.name} ${badge}${titlePart}`);
      if (node.children.length > 0) {
        lines.push(...formatTreeLines(node.children, options, childPrefix, node));
      }
      return;
    }

    const label = formatCompactLabel(node);
    const shortTitle = compactNodeTitle(node, parent);
    const titlePart = shortTitle ? `  (${shortTitle})` : "";

    if (canInlineLeaves(node)) {
      const leaves = node.children.map(formatInlineLeaf).join(", ");
      lines.push(`${prefix}${connector}${label}${titlePart}  [${leaves}]`);
      return;
    }

    lines.push(`${prefix}${connector}${label}${titlePart}`);
    if (node.children.length > 0) {
      lines.push(...formatTreeLines(node.children, options, childPrefix, node));
    }
  });

  return lines;
}
