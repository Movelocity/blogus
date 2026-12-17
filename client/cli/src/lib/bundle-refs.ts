import { existsSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";

export interface LocalRefOccurrence {
  /** 源码中写的原始链接文本（含 ?query 与 #hash） */
  rawTarget: string;
  /** 去掉 ?query 与 #hash 后的纯路径部分 */
  rawPathPart: string;
  /** 原样保留的 ?query#hash 后缀 */
  suffix: string;
  /** 解析到磁盘上的绝对路径 */
  absFilePath: string;
  /** 相对于基准目录的 POSIX 相对键（用于 manifest 缓存键） */
  relKey: string;
}

function splitTargetSuffix(rawTarget: string): { rawPathPart: string; suffix: string } {
  const trimmed = rawTarget.trim();
  const qIdx = trimmed.indexOf("?");
  const hIdx = trimmed.indexOf("#");
  let cut = -1;
  if (qIdx >= 0 && hIdx >= 0) cut = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) cut = qIdx;
  else if (hIdx >= 0) cut = hIdx;

  if (cut === -1) {
    return { rawPathPart: trimmed, suffix: "" };
  }
  return {
    rawPathPart: trimmed.slice(0, cut),
    suffix: trimmed.slice(cut)
  };
}

function isRelativeLocalCandidate(rawTarget: string): boolean {
  const t = rawTarget.trim();
  if (!t) return false;
  if (
    t.startsWith("#") ||
    t.startsWith("?") ||
    t.startsWith("/") ||
    t.startsWith("//") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t)
  ) {
    return false;
  }
  return true;
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function resolveExistingLocalFile(
  rawTarget: string,
  sourceFileDir: string,
  manifestBaseDir: string
): LocalRefOccurrence | null {
  if (!isRelativeLocalCandidate(rawTarget)) return null;
  const { rawPathPart, suffix } = splitTargetSuffix(rawTarget);
  if (!rawPathPart) return null;

  let decoded = rawPathPart;
  try {
    decoded = decodeURIComponent(rawPathPart);
  } catch {
    // Keep rawPathPart
  }

  // Only treat paths with an explicit file extension as local bundle files
  // (avoids colliding with extensionless Blogus internal relative links like `./拆解`)
  if (!extname(decoded)) {
    return null;
  }

  const absFilePath = resolve(sourceFileDir, decoded);
  if (!existsSync(absFilePath)) return null;
  try {
    if (!statSync(absFilePath).isFile()) return null;
  } catch {
    return null;
  }

  return {
    rawTarget,
    rawPathPart,
    suffix,
    absFilePath,
    relKey: toPosixPath(relative(manifestBaseDir, absFilePath))
  };
}

/**
 * 扫描 Markdown 正文中的本地相对文件引用（图片、HTML 演示页、附件），跳过代码块与行内代码。
 */
export function scanMarkdownLocalFiles(
  markdownBody: string,
  markdownFilePath: string,
  manifestBaseDir = dirname(markdownFilePath)
): LocalRefOccurrence[] {
  const sourceDir = dirname(markdownFilePath);
  const results: LocalRefOccurrence[] = [];
  const seenRaw = new Set<string>();

  // Mask fenced code blocks and inline code spans while preserving character offsets
  const masked = markdownBody
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => " ".repeat(m.length))
    .replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));

  const mdLinkRegex = /!?\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of masked.matchAll(mdLinkRegex)) {
    const rawTarget = (match[1] ?? match[2] ?? "").trim();
    if (!rawTarget || seenRaw.has(rawTarget)) continue;
    const resolved = resolveExistingLocalFile(rawTarget, sourceDir, manifestBaseDir);
    if (resolved) {
      seenRaw.add(rawTarget);
      results.push(resolved);
    }
  }

  const htmlAttrRegex = /<(?:img|source|video|audio|a)\b[^>]*?\b(?:src|href)=["']([^"']+)["'][^>]*>/gi;
  for (const match of masked.matchAll(htmlAttrRegex)) {
    const rawTarget = (match[1] ?? "").trim();
    if (!rawTarget || seenRaw.has(rawTarget)) continue;
    const resolved = resolveExistingLocalFile(rawTarget, sourceDir, manifestBaseDir);
    if (resolved) {
      seenRaw.add(rawTarget);
      results.push(resolved);
    }
  }

  return results;
}

/**
 * 按 rawTarget -> replacement 映射重写 Markdown 正文中的本地链接/图片（严格跳过围栏代码块与行内代码）。
 */
export function rewriteMarkdownLocalFiles(
  markdownBody: string,
  replacementsByRawTarget: Map<string, string>
): string {
  if (replacementsByRawTarget.size === 0) return markdownBody;

  const protectedRanges: Array<[number, number]> = [];
  for (const m of markdownBody.matchAll(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`/g)) {
    if (m.index !== undefined) {
      protectedRanges.push([m.index, m.index + m[0].length]);
    }
  }
  const isProtected = (idx: number) => protectedRanges.some(([s, e]) => idx >= s && idx < e);

  const mdReplaced = markdownBody.replace(
    /(!?\[[^\]]*\]\(\s*)(<[^>\n]+>|[^)\s]+)((?:\s+["'][^"']*["'])?\s*\))/g,
    (full, prefix: string, targetToken: string, suffixPart: string, offset: number) => {
      if (isProtected(offset)) return full;
      const wrapped = targetToken.startsWith("<") && targetToken.endsWith(">");
      const rawTarget = wrapped ? targetToken.slice(1, -1).trim() : targetToken.trim();
      const nextUrl = replacementsByRawTarget.get(rawTarget);
      if (!nextUrl) return full;
      return `${prefix}${wrapped ? `<${nextUrl}>` : nextUrl}${suffixPart}`;
    }
  );

  return mdReplaced.replace(
    /(<(?:img|source|video|audio|a)\b[^>]*?\b(?:src|href)=["'])([^"']+)(["'])/gi,
    (full, prefix: string, rawTarget: string, quote: string) => {
      const nextUrl = replacementsByRawTarget.get(rawTarget.trim());
      return nextUrl ? `${prefix}${nextUrl}${quote}` : full;
    }
  );
}

const ASSET_EXT_REGEX = /\.(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|mp3|wav|ogg|mp4|webm|json|csv|pdf)$/i;

/**
 * 扫描独立 HTML 文件中的本地相对媒体/数据资产引用（覆盖 HTML 属性与脚本内相对路径字面量）。
 */
export function scanHtmlLocalAssets(
  htmlContent: string,
  htmlFilePath: string,
  manifestBaseDir = dirname(htmlFilePath)
): LocalRefOccurrence[] {
  const sourceDir = dirname(htmlFilePath);
  const results: LocalRefOccurrence[] = [];
  const seenRaw = new Set<string>();

  const tryAdd = (rawTarget: string) => {
    const trimmed = rawTarget.trim();
    if (!trimmed || seenRaw.has(trimmed)) return;
    const { rawPathPart } = splitTargetSuffix(trimmed);
    if (!ASSET_EXT_REGEX.test(rawPathPart)) return;
    const resolved = resolveExistingLocalFile(trimmed, sourceDir, manifestBaseDir);
    if (resolved) {
      seenRaw.add(trimmed);
      results.push(resolved);
    }
  };

  // 1. HTML tag attributes: src / href / poster
  for (const m of htmlContent.matchAll(/\b(?:src|href|poster)=["']([^"']+)["']/gi)) {
    tryAdd(m[1]);
  }

  // 2. Quoted relative path literals inside inline CSS url(...) or inline <script> objects
  for (const m of htmlContent.matchAll(/["'](\.\.?\/[^"'\s<>]+)["']/g)) {
    tryAdd(m[1]);
  }

  return results;
}

/**
 * 在内存中将独立 HTML 文件内的本地相对资产路径替换为线上绝对图床 URL（不改动磁盘源文件）。
 */
export function rewriteHtmlLocalAssets(
  htmlContent: string,
  replacementsByRawTarget: Map<string, string>
): string {
  if (replacementsByRawTarget.size === 0) return htmlContent;

  let out = htmlContent.replace(
    /(\b(?:src|href|poster)=["'])([^"']+)(["'])/gi,
    (full, prefix: string, rawTarget: string, quote: string) => {
      const nextUrl = replacementsByRawTarget.get(rawTarget.trim());
      return nextUrl ? `${prefix}${nextUrl}${quote}` : full;
    }
  );

  out = out.replace(/([("'])(\.\.?\/[^"'\s<>]+)([)"'])/g, (full, open: string, rawTarget: string, close: string) => {
    const nextUrl = replacementsByRawTarget.get(rawTarget.trim());
    return nextUrl ? `${open}${nextUrl}${close}` : full;
  });

  return out;
}
