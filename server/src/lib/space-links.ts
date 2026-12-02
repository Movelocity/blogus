/**
 * 站内空间链接解析、归一化与迁移后双向重写模块。
 *
 * 支持在 Markdown 与 Lexical 富文本中使用以下写法引用空间节点：
 * 1. 相对路径：`./拆解`、`../B站-越级汇报/原文`、`comments`（相对于当前文档所在目录）
 * 2. 虚拟绝对路径：`/topics/职场与组织管理/B站-降本与增效/拆解`（与 blogus-cli 一致，无需 /spaces 前缀与百分号编码）
 * 3. 前端路由兼容路径：`/spaces/topics/...`（自动解码并归一化为虚拟路径 `/topics/...`）
 */

/** 系统前端与 API 保留顶层前缀（不视作空间 slug） */
export const RESERVED_APP_PREFIXES = new Set([
  "api",
  "uploads",
  "assets",
  "posts",
  "timeline",
  "notes",
  "login",
  "admin",
  "tools",
  "cli-auth",
  "n"
]);

export interface ParsedInternalLink {
  /** 归一化后的虚拟路径，形如 `/topics/职场与组织管理/B站-降本与增效/拆解` */
  virtualPath: string;
  /** 目标空间 slug */
  spaceSlug: string;
  /** 空间内路径段 */
  segments: string[];
  /** 原链接附带的 ?query 与 #hash 后缀（原样保留） */
  suffix: string;
  /** 原链接写法风格：relative（相对路径） | virtual（/<space>/...） | web（/spaces/<space>/...） */
  style: "relative" | "virtual" | "web";
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function splitUrlSuffix(rawUrl: string): { pathname: string; suffix: string } {
  const trimmed = rawUrl.trim();
  const qIdx = trimmed.indexOf("?");
  const hIdx = trimmed.indexOf("#");
  let cut = -1;
  if (qIdx >= 0 && hIdx >= 0) cut = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) cut = qIdx;
  else if (hIdx >= 0) cut = hIdx;

  if (cut === -1) {
    return { pathname: trimmed, suffix: "" };
  }
  return {
    pathname: trimmed.slice(0, cut),
    suffix: trimmed.slice(cut)
  };
}

function normalizePosixSegments(segments: string[]): string[] | null {
  const out: string[] = [];
  for (const raw of segments) {
    const s = safeDecodeSegment(raw).trim();
    if (!s || s === ".") continue;
    if (s === "..") {
      if (out.length === 0) {
        // 越过根路径，非法
        return null;
      }
      out.pop();
    } else {
      out.push(s);
    }
  }
  return out;
}

/**
 * 解析一段链接 URL 是否为站内空间节点引用。
 * @param rawUrl 原始链接目标（不含外层尖括号）
 * @param currentDocPath 当前文档的虚拟路径（例如 `/topics/分类/话题/原文`），用于解析相对路径
 */
export function parseInternalSpaceLink(
  rawUrl: string,
  currentDocPath?: string
): ParsedInternalLink | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // 排除纯锚点、协议相对路径与带协议的外部/特殊链接
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("?") ||
    trimmed.startsWith("//") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return null;
  }

  const { pathname, suffix } = splitUrlSuffix(trimmed);
  if (!pathname) return null;

  // 1. 兼容 `/spaces/<spaceSlug>/...`
  if (pathname === "/spaces" || pathname.startsWith("/spaces/")) {
    const rest = pathname.slice("/spaces".length).split("/").filter(Boolean);
    const norm = normalizePosixSegments(rest);
    if (!norm || norm.length < 2) {
      // 至少包含 /<spaceSlug>/<node> 才构成节点引用
      return null;
    }
    const [spaceSlug, ...segments] = norm;
    return {
      virtualPath: `/${[spaceSlug, ...segments].join("/")}`,
      spaceSlug,
      segments,
      suffix,
      style: "web"
    };
  }

  // 2. 虚拟绝对路径 `/<spaceSlug>/<seg>...`
  if (pathname.startsWith("/")) {
    const rawSegs = pathname.split("/").filter(Boolean);
    if (rawSegs.length < 2) return null;
    const first = safeDecodeSegment(rawSegs[0]).trim();
    if (!first || RESERVED_APP_PREFIXES.has(first.toLowerCase())) {
      return null;
    }
    const norm = normalizePosixSegments(rawSegs);
    if (!norm || norm.length < 2) return null;
    const [spaceSlug, ...segments] = norm;
    if (RESERVED_APP_PREFIXES.has(spaceSlug.toLowerCase())) return null;
    return {
      virtualPath: `/${[spaceSlug, ...segments].join("/")}`,
      spaceSlug,
      segments,
      suffix,
      style: "virtual"
    };
  }

  // 3. 相对路径（需要 currentDocPath 上下文）
  if (!currentDocPath || !currentDocPath.startsWith("/")) {
    return null;
  }
  const curSegs = currentDocPath.split("/").filter(Boolean);
  if (curSegs.length < 2) {
    return null;
  }
  // 当前文档所在目录（去掉末尾文档名本身）
  const baseDirSegs = curSegs.slice(0, -1);
  const relSegs = pathname.split("/");
  const combined = normalizePosixSegments([...baseDirSegs, ...relSegs]);
  if (!combined || combined.length < 2) {
    // 越出空间根或仅指到空间本身，不视为空间内节点
    return null;
  }
  const [spaceSlug, ...segments] = combined;
  if (RESERVED_APP_PREFIXES.has(spaceSlug.toLowerCase())) {
    return null;
  }
  return {
    virtualPath: `/${[spaceSlug, ...segments].join("/")}`,
    spaceSlug,
    segments,
    suffix,
    style: "relative"
  };
}

/**
 * 计算从源文档虚拟路径指向目标节点虚拟路径的相对路径（仅同空间内使用）。
 */
export function buildRelativeVirtualPath(fromDocPath: string, toNodePath: string): string | null {
  const fromSegs = fromDocPath.split("/").filter(Boolean);
  const toSegs = toNodePath.split("/").filter(Boolean);
  if (fromSegs.length < 2 || toSegs.length < 2 || fromSegs[0] !== toSegs[0]) {
    return null;
  }
  const fromDir = fromSegs.slice(1, -1); // 空间内父目录段
  const target = toSegs.slice(1); // 空间内目标段

  let common = 0;
  while (common < fromDir.length && common < target.length - 1 && fromDir[common] === target[common]) {
    common++;
  }

  const ups = fromDir.length - common;
  const downs = target.slice(common);
  if (ups === 0) {
    return `./${downs.join("/")}`;
  }
  return `${"../".repeat(ups)}${downs.join("/")}`;
}

/**
 * 若 Markdown 链接目标含空格或未配对括号，使用尖括号 `<...>` 包裹以确保标准 CommonMark 解析。
 */
export function formatMarkdownLinkDestination(url: string): string {
  if (/[\s()]/.test(url)) {
    return `<${url}>`;
  }
  return url;
}

interface MarkdownLinkSpan {
  /** 整个 `[label](...)` 在行内的起始索引 */
  fullStart: number;
  /** `(` 后链接目标部分的起始索引（含可选尖括号） */
  destStart: number;
  /** `)` 前链接目标部分的结束索引（含可选尖括号） */
  destEnd: number;
  /** 去除首尾尖括号与空白后的原始 URL（不含可选 title） */
  rawUrl: string;
  /** 可选的链接 title 部分（如 ` "title"`），原样保留 */
  titlePart: string;
  /** 原目标是否使用了 `<...>` 包裹 */
  angleWrapped: boolean;
}

/**
 * 扫描单行 Markdown（跳过行内代码 span 与图片 `![...]`），定位所有普通行内链接 `[label](dest)`。
 */
function findInlineLinksInLine(line: string): MarkdownLinkSpan[] {
  const results: MarkdownLinkSpan[] = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    const ch = line[i];

    // 跳过转义字符
    if (ch === "\\" && i + 1 < n) {
      i += 2;
      continue;
    }

    // 跳过行内反引号代码段 `...` / ``...``
    if (ch === "`") {
      let ticks = 0;
      while (i + ticks < n && line[i + ticks] === "`") ticks++;
      const fence = "`".repeat(ticks);
      const closeIdx = line.indexOf(fence, i + ticks);
      if (closeIdx !== -1) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // 跳过图片 `![`
    if (ch === "!" && line[i + 1] === "[") {
      i += 2;
      continue;
    }

    if (ch === "[") {
      // 寻找配对的 `]`（允许内部含反引号或转义，不嵌套未闭合 `[`）
      let j = i + 1;
      let bracketDepth = 1;
      while (j < n && bracketDepth > 0) {
        if (line[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === "`") {
          let ticks = 0;
          while (j + ticks < n && line[j + ticks] === "`") ticks++;
          const closeTick = line.indexOf("`".repeat(ticks), j + ticks);
          if (closeTick !== -1) {
            j = closeTick + ticks;
            continue;
          }
        }
        if (line[j] === "[") bracketDepth++;
        else if (line[j] === "]") bracketDepth--;
        j++;
      }

      if (bracketDepth === 0 && j < n && line[j] === "(") {
        const destOpenParen = j;
        let k = destOpenParen + 1;
        while (k < n && (line[k] === " " || line[k] === "\t")) k++;

        if (k < n && line[k] === "<") {
          // 尖括号形式 `[label](<url> "opt title")`
          const closeAngle = line.indexOf(">", k + 1);
          if (closeAngle !== -1) {
            const closeParen = line.indexOf(")", closeAngle + 1);
            if (closeParen !== -1) {
              const rawUrl = line.slice(k + 1, closeAngle).trim();
              const titlePart = line.slice(closeAngle + 1, closeParen);
              results.push({
                fullStart: i,
                destStart: destOpenParen + 1,
                destEnd: closeParen,
                rawUrl,
                titlePart,
                angleWrapped: true
              });
              i = closeParen + 1;
              continue;
            }
          }
        } else {
          // 普通括号形式（支持一层平衡内嵌括号）
          let p = k;
          let parenDepth = 1;
          while (p < n && parenDepth > 0) {
            if (line[p] === "\\" && p + 1 < n) {
              p += 2;
              continue;
            }
            if (line[p] === "(") parenDepth++;
            else if (line[p] === ")") parenDepth--;
            if (parenDepth > 0) p++;
          }
          if (parenDepth === 0) {
            const inside = line.slice(k, p);
            // 分离可选的尾部 `"title"` / `'title'`
            const titleMatch = /^(\S+)(\s+["'][^"']*["']\s*)$/.exec(inside);
            const rawUrl = titleMatch ? titleMatch[1] : inside.trim();
            const titlePart = titleMatch ? titleMatch[2] : "";
            results.push({
              fullStart: i,
              destStart: destOpenParen + 1,
              destEnd: p,
              rawUrl,
              titlePart,
              angleWrapped: false
            });
            i = p + 1;
            continue;
          }
        }
      }
    }

    i++;
  }

  return results;
}

/**
 * 从 Markdown 与可选的 Lexical JSON 状态中提取去重后的站内目标虚拟路径列表。
 */
export function extractInternalLinkPaths(
  markdown: string,
  currentDocPath: string,
  richContent?: unknown
): string[] {
  const paths = new Set<string>();

  // 1. 扫描 Markdown（跳过围栏代码块 ``` / ~~~）
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
        continue;
      } else if (ch === fenceChar && len >= fenceLen && trimmed.slice(len).trim() === "") {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;

    for (const span of findInlineLinksInLine(line)) {
      const parsed = parseInternalSpaceLink(span.rawUrl, currentDocPath);
      if (parsed) {
        paths.add(parsed.virtualPath);
      }
    }
  }

  // 2. 补充扫描 Lexical richContent（若存在）
  if (richContent && typeof richContent === "object") {
    const visit = (node: Record<string, unknown>) => {
      const t = String(node.type ?? "");
      if ((t === "link" || t === "autolink" || t === "link-card" || t === "linkCard") && typeof node.url === "string") {
        const parsed = parseInternalSpaceLink(node.url, currentDocPath);
        if (parsed) {
          paths.add(parsed.virtualPath);
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (child && typeof child === "object") {
            visit(child as Record<string, unknown>);
          }
        }
      }
      if (node.root && typeof node.root === "object") {
        visit(node.root as Record<string, unknown>);
      }
    };
    visit(richContent as Record<string, unknown>);
  }

  return Array.from(paths);
}

export interface LinkRewriteContext {
  /** 该文档在移动前的虚拟路径 */
  oldDocPath: string;
  /** 该文档在移动后的虚拟路径（若文档自身未移动则等于 oldDocPath） */
  newDocPath: string;
  /**
   * 映射一个移动前的目标虚拟路径 -> 移动后的目标虚拟路径。
   * 若目标未移动，返回原路径本身。
   */
  resolveMovedTargetPath: (oldTargetVirtualPath: string) => string;
}

function computeRewrittenUrl(rawUrl: string, ctx: LinkRewriteContext): string | null {
  const parsed = parseInternalSpaceLink(rawUrl, ctx.oldDocPath);
  if (!parsed) return null;

  const nextTargetPath = ctx.resolveMovedTargetPath(parsed.virtualPath);
  const docMoved = ctx.oldDocPath !== ctx.newDocPath;
  const targetMoved = nextTargetPath !== parsed.virtualPath;

  if (!docMoved && !targetMoved) {
    return null;
  }

  // 如果原写法是相对路径，检查在 newDocPath 下保持原相对写法是否仍然指向 nextTargetPath
  if (parsed.style === "relative") {
    const reparsedInNew = parseInternalSpaceLink(rawUrl, ctx.newDocPath);
    if (reparsedInNew && reparsedInNew.virtualPath === nextTargetPath) {
      // 例如同一话题目录整体搬家，`./拆解` 依然完全准确，无需改动字面量
      return null;
    }
    // 若仍在同一空间内，重算简洁的相对路径；若已跨空间，则自动升级为干净的虚拟绝对路径
    const rel = buildRelativeVirtualPath(ctx.newDocPath, nextTargetPath);
    if (rel) {
      return `${rel}${parsed.suffix}`;
    }
    return `${nextTargetPath}${parsed.suffix}`;
  }

  // 原写法是绝对路径（`/<space>/...` 或 `/spaces/<space>/...`）：统一重写为干净的虚拟绝对路径 `/<space>/...`
  if (!targetMoved) {
    return null;
  }
  return `${nextTargetPath}${parsed.suffix}`;
}

/**
 * 在节点移动/重命名/跨空间迁移后，精准重写 Markdown 正文中的受影响站内链接（跳过代码块与图片）。
 */
export function rewriteMarkdownInternalLinks(
  markdown: string,
  ctx: LinkRewriteContext
): { content: string; changed: boolean } {
  const hasCrLf = markdown.includes("\r\n");
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let anyChanged = false;

  const outLines = lines.map((line) => {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
        return line;
      } else if (ch === fenceChar && len >= fenceLen && trimmed.slice(len).trim() === "") {
        fenceChar = null;
        fenceLen = 0;
        return line;
      }
    }
    if (fenceChar) return line;

    const spans = findInlineLinksInLine(line);
    if (spans.length === 0) return line;

    let rebuilt = "";
    let cursor = 0;
    let lineChanged = false;

    for (const span of spans) {
      const nextUrl = computeRewrittenUrl(span.rawUrl, ctx);
      if (nextUrl === null || nextUrl === span.rawUrl) {
        continue;
      }
      lineChanged = true;
      anyChanged = true;
      rebuilt += line.slice(cursor, span.destStart);
      const formattedDest = span.angleWrapped
        ? `<${nextUrl}>`
        : formatMarkdownLinkDestination(nextUrl);
      rebuilt += `${formattedDest}${span.titlePart}`;
      cursor = span.destEnd;
    }

    if (!lineChanged) return line;
    rebuilt += line.slice(cursor);
    return rebuilt;
  });

  if (!anyChanged) {
    return { content: markdown, changed: false };
  }
  return {
    content: outLines.join(hasCrLf ? "\r\n" : "\n"),
    changed: true
  };
}

/**
 * 同步重写 Lexical SerializedEditorState 中的站内链接节点 URL。
 */
export function rewriteLexicalInternalLinks(
  richContent: unknown,
  ctx: LinkRewriteContext
): { richContent: unknown; changed: boolean } {
  if (!richContent || typeof richContent !== "object") {
    return { richContent, changed: false };
  }

  let changed = false;

  const cloneAndRewrite = (val: unknown): unknown => {
    if (Array.isArray(val)) {
      return val.map(cloneAndRewrite);
    }
    if (!val || typeof val !== "object") {
      return val;
    }
    const obj = val as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      next[k] = cloneAndRewrite(v);
    }
    const t = String(obj.type ?? "");
    if ((t === "link" || t === "autolink" || t === "link-card" || t === "linkCard") && typeof obj.url === "string") {
      const rewritten = computeRewrittenUrl(obj.url, ctx);
      if (rewritten !== null && rewritten !== obj.url) {
        next.url = rewritten;
        changed = true;
      }
    }
    return next;
  };

  const nextRich = cloneAndRewrite(richContent);
  return { richContent: changed ? nextRich : richContent, changed };
}
