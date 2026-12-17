export interface ParsedFrontmatterAttributes {
  title?: string;
  path?: string;
  excerpt?: string;
  cover?: string;
  tags?: string[];
}

export interface ParsedMarkdownDocument {
  hasFrontmatter: boolean;
  attributes: ParsedFrontmatterAttributes;
  body: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

function parseInlineList(raw: string): string[] {
  const trimmed = raw.trim();
  const inner =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  if (!inner.trim()) return [];
  return inner
    .split(",")
    .map((item) => unquoteYamlScalar(item))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 解析 Markdown 顶部的 YAML Frontmatter（与 `blogus-cli cat --frontmatter` 输出对称兼容）。
 */
export function parseMarkdownFrontmatter(rawContent: string): ParsedMarkdownDocument {
  const normalized = rawContent.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) {
    return {
      hasFrontmatter: false,
      attributes: {},
      body: rawContent
    };
  }

  const yamlBlock = match[1];
  const body = normalized.slice(match[0].length);
  const attributes: ParsedFrontmatterAttributes = {};

  const lines = yamlBlock.split(/\r?\n/);
  let currentListKey: string | null = null;
  const collectedTags: string[] = [];

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }

    const listItemMatch = line.match(/^[ \t]+-[ \t]+(.+)$/);
    if (listItemMatch && currentListKey === "tags") {
      const tag = unquoteYamlScalar(listItemMatch[1]).trim();
      if (tag) collectedTags.push(tag);
      continue;
    }

    currentListKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/);
    if (!kvMatch) continue;

    const key = kvMatch[1].trim();
    const rawVal = kvMatch[2].trim();

    if (key === "tags") {
      if (!rawVal) {
        currentListKey = "tags";
      } else {
        collectedTags.push(...parseInlineList(rawVal));
      }
      continue;
    }

    const val = unquoteYamlScalar(rawVal);
    if (!val) continue;

    if (key === "title") {
      attributes.title = val;
    } else if (key === "path") {
      attributes.path = val;
    } else if (key === "excerpt" || key === "description" || key === "summary") {
      attributes.excerpt ??= val;
    } else if (key === "cover" || key === "coverImageUrl" || key === "cover_image_url") {
      attributes.cover ??= val;
    }
  }

  if (collectedTags.length > 0) {
    attributes.tags = Array.from(new Set(collectedTags)).slice(0, 20);
  }

  return {
    hasFrontmatter: true,
    attributes,
    body
  };
}
