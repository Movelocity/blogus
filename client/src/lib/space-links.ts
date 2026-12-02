/**
 * 前端站内空间链接与相对路径解析器。
 *
 * 将 Markdown / Lexical 中的虚拟路径（`/<space>/...`）或相对路径（`./拆解`、`../xxx`）
 * 统一转换为前端 React Router 路由 `/spaces/<space>/...`，实现单页无刷新跳转。
 */

const RESERVED_CLIENT_SPA_PREFIXES = new Set([
  "posts",
  "timeline",
  "notes",
  "login",
  "admin",
  "tools",
  "cli-auth",
  "n"
]);

const RESERVED_BACKEND_ASSET_PREFIXES = new Set([
  "api",
  "uploads",
  "assets"
]);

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
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(s);
    }
  }
  return out;
}

function encodeVirtualSegmentsToSpaceHref(segments: string[], suffix: string): string {
  const encoded = segments.map((s) => encodeURIComponent(s)).join("/");
  return `/spaces/${encoded}${suffix}`;
}

export interface ResolvedClientHref {
  href: string;
  /** true 表示站内路由或页内锚点（不弹新窗口）；false 表示外链或静态文件直链 */
  isInternal: boolean;
  /** true 表示应使用 React Router <Link> 进行 SPA 路由跳转 */
  isSpaRoute: boolean;
}

/**
 * 解析任意 Markdown / 富文本链接目标。
 * 若属于不安全协议（如 `javascript:`、`data:`），返回 `null`。
 */
export function resolveClientHref(
  rawUrl: string,
  currentDocPath?: string
): ResolvedClientHref | null {
  let trimmed = rawUrl.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return null;

  // 1. 页内锚点
  if (trimmed.startsWith("#")) {
    return { href: trimmed, isInternal: true, isSpaRoute: false };
  }

  // 2. 带协议的 URL：仅放行 http / https / mailto
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) {
    if (
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("mailto:")
    ) {
      return { href: trimmed, isInternal: false, isSpaRoute: false };
    }
    return null;
  }

  const { pathname, suffix } = splitUrlSuffix(trimmed);
  if (!pathname) {
    return suffix.startsWith("#")
      ? { href: suffix, isInternal: true, isSpaRoute: false }
      : null;
  }

  // 3. 以 `/` 开头的绝对路径
  if (pathname.startsWith("/")) {
    if (pathname === "/") {
      return { href: `/${suffix}`, isInternal: true, isSpaRoute: true };
    }

    const rawSegs = pathname.split("/").filter(Boolean);
    if (rawSegs.length === 0) {
      return { href: `/${suffix}`, isInternal: true, isSpaRoute: true };
    }

    const firstLower = safeDecodeSegment(rawSegs[0]).trim().toLowerCase();

    // 后端受控资产或上传文件：使用原生 <a> 打开/下载
    if (RESERVED_BACKEND_ASSET_PREFIXES.has(firstLower)) {
      return { href: trimmed, isInternal: false, isSpaRoute: false };
    }

    // 显式 `/spaces/...` 路由
    if (firstLower === "spaces") {
      const rest = normalizePosixSegments(rawSegs.slice(1));
      if (!rest || rest.length === 0) {
        return { href: `/admin${suffix}`, isInternal: true, isSpaRoute: true };
      }
      return {
        href: encodeVirtualSegmentsToSpaceHref(rest, suffix),
        isInternal: true,
        isSpaRoute: true
      };
    }

    // 站内其他 SPA 页面路由（如 /posts, /notes, /n/:id）
    if (RESERVED_CLIENT_SPA_PREFIXES.has(firstLower)) {
      return { href: trimmed, isInternal: true, isSpaRoute: true };
    }

    // 空间虚拟路径 `/<spaceSlug>/...` -> 映射为 `/spaces/<spaceSlug>/...`
    const norm = normalizePosixSegments(rawSegs);
    if (!norm || norm.length === 0) return null;
    return {
      href: encodeVirtualSegmentsToSpaceHref(norm, suffix),
      isInternal: true,
      isSpaRoute: true
    };
  }

  // 4. 相对路径（如 `./拆解`、`../B站-越级汇报/原文`、`comments`）
  if (!currentDocPath || !currentDocPath.startsWith("/")) {
    return null;
  }
  const curSegs = currentDocPath.split("/").filter(Boolean);
  if (curSegs.length < 2) {
    return null;
  }
  const baseDir = curSegs.slice(0, -1);
  const combined = normalizePosixSegments([...baseDir, ...pathname.split("/")]);
  if (!combined || combined.length === 0) {
    return null;
  }

  return {
    href: encodeVirtualSegmentsToSpaceHref(combined, suffix),
    isInternal: true,
    isSpaRoute: true
  };
}
