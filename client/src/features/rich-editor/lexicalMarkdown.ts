import type { SerializedEditorState } from "lexical";
import { createEmptyEditorState } from "./storage";

type JsonNode = Record<string, unknown>;

function renderInlineChildren(children: unknown): string {
  if (!Array.isArray(children)) return "";
  return children.map((child) => renderInlineNode(child as JsonNode)).join("");
}

function renderInlineNode(node: JsonNode): string {
  const type = String(node.type ?? "");
  if (type === "text" || type === "code-highlight") {
    let text = String(node.text ?? "");
    const format = typeof node.format === "number" ? node.format : 0;
    if (format & 16) text = `\`${text}\``;
    if (format & 1) text = `**${text}**`;
    if (format & 2) text = `*${text}*`;
    if (format & 4) text = `~~${text}~~`;
    return text;
  }
  if (type === "linebreak") {
    return "\n";
  }
  if (type === "link" || type === "autolink") {
    const url = String(node.url ?? "");
    const label = renderInlineChildren(node.children) || url;
    return `[${label}](${url})`;
  }
  if (type === "image") {
    const src = String(node.src ?? "");
    const alt = String(node.alt ?? "");
    return `![${alt}](${src})`;
  }
  return renderInlineChildren(node.children);
}

function renderBlockNode(node: JsonNode): string {
  const type = String(node.type ?? "");

  if (type === "heading") {
    const tag = String(node.tag ?? "h2");
    const level = Math.min(6, Math.max(1, Number(tag.replace("h", "")) || 2));
    return `${"#".repeat(level)} ${renderInlineChildren(node.children)}`;
  }

  if (type === "paragraph") {
    return renderInlineChildren(node.children);
  }

  if (type === "quote") {
    const text = renderInlineChildren(node.children);
    return text
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  }

  if (type === "code") {
    const lang = String(node.language ?? "");
    const body = renderInlineChildren(node.children);
    return `\`\`\`${lang}\n${body}\n\`\`\``;
  }

  if (type === "list") {
    const listType = String(node.listType ?? "bullet");
    const items = Array.isArray(node.children) ? (node.children as JsonNode[]) : [];
    return items
      .map((item, idx) => {
        const text = renderInlineChildren(item.children);
        if (listType === "number") {
          return `${idx + 1}. ${text}`;
        }
        if (listType === "check") {
          const checked = Boolean(item.checked);
          return `- [${checked ? "x" : " "}] ${text}`;
        }
        return `- ${text}`;
      })
      .join("\n");
  }

  if (type === "horizontalrule") {
    return "---";
  }

  if (type === "image") {
    const src = String(node.src ?? "");
    const alt = String(node.alt ?? "");
    return `![${alt}](${src})`;
  }

  if (type === "link-card" || type === "linkCard") {
    const url = String(node.url ?? "");
    const title = String(node.title ?? url);
    const desc = node.description ? ` — ${String(node.description)}` : "";
    return `[${title}](${url})${desc}`;
  }

  if (type === "attachment") {
    const url = String(node.url ?? "");
    const name = String(node.name ?? "附件");
    return `[附件: ${name}](${url})`;
  }

  return renderInlineChildren(node.children);
}

/** 将 Lexical SerializedEditorState 导出为派生 Markdown（供 CLI/Agent、搜索与摘要使用） */
export function lexicalStateToMarkdown(state: SerializedEditorState): string {
  const root = state.root as unknown as JsonNode | undefined;
  const children = Array.isArray(root?.children) ? (root.children as JsonNode[]) : [];
  return children
    .map((node) => renderBlockNode(node))
    .join("\n\n")
    .trim();
}

function makeTextNode(text: string): JsonNode {
  return {
    detail: 0,
    format: 0,
    mode: "normal",
    style: "",
    text,
    type: "text",
    version: 1
  };
}

function makeParagraphNode(text: string): JsonNode {
  return {
    children: text ? [makeTextNode(text)] : [],
    direction: null,
    format: "",
    indent: 0,
    type: "paragraph",
    version: 1,
    textFormat: 0,
    textStyle: ""
  };
}

/** 将 Markdown 文本转换为基础 Lexical SerializedEditorState（用于从 Markdown 切到富文本视图） */
export function markdownToLexicalState(markdown: string): SerializedEditorState {
  const trimmed = markdown.trim();
  if (!trimmed) {
    return createEmptyEditorState();
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: JsonNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const language = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push({
        children: [makeTextNode(codeLines.join("\n"))],
        direction: null,
        format: "",
        indent: 0,
        type: "code",
        language,
        version: 1
      });
      continue;
    }

    // Empty line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push({
        children: [makeTextNode(headingMatch[2].trim())],
        direction: null,
        format: "",
        indent: 0,
        type: "heading",
        tag: `h${level}`,
        version: 1
      });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      blocks.push({ type: "horizontalrule", version: 1 });
      i += 1;
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith("> ")) {
        quoteLines.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push({
        children: [makeTextNode(quoteLines.join("\n"))],
        direction: null,
        format: "",
        indent: 0,
        type: "quote",
        version: 1
      });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(line)) {
      const items: JsonNode[] = [];
      let value = 1;
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        const text = lines[i].replace(/^[-*+]\s+/, "");
        items.push({
          children: [makeTextNode(text)],
          direction: null,
          format: "",
          indent: 0,
          type: "listitem",
          value,
          version: 1
        });
        value += 1;
        i += 1;
      }
      blocks.push({
        children: items,
        direction: null,
        format: "",
        indent: 0,
        type: "list",
        listType: "bullet",
        start: 1,
        tag: "ul",
        version: 1
      });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: JsonNode[] = [];
      let value = 1;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\d+\.\s+/, "");
        items.push({
          children: [makeTextNode(text)],
          direction: null,
          format: "",
          indent: 0,
          type: "listitem",
          value,
          version: 1
        });
        value += 1;
        i += 1;
      }
      blocks.push({
        children: items,
        direction: null,
        format: "",
        indent: 0,
        type: "list",
        listType: "number",
        start: 1,
        tag: "ol",
        version: 1
      });
      continue;
    }

    // Regular paragraph (accumulate consecutive non-empty non-special lines)
    const paraLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s+|```|>\s+|[-*+]\s+|\d+\.\s+|(-{3,}|\*{3,})\s*$)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(makeParagraphNode(paraLines.join("\n")));
  }

  if (blocks.length === 0) {
    return createEmptyEditorState();
  }

  return {
    root: {
      children: blocks,
      direction: null,
      format: "",
      indent: 0,
      type: "root",
      version: 1
    }
  } as unknown as SerializedEditorState;
}
