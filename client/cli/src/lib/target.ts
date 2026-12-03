import { apiRequest } from "./http.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedCliTarget =
  | { kind: "path"; path: string }
  | { kind: "node"; nodeId: string };

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * 将用户或浏览器复制的任意引用归一化为虚拟路径或节点短链 ID：
 * - 完整 URL：https://hollway.top/spaces/topics/%E8%81%8C%E5%9C%BA/%E6%8B%86%E8%A7%A3
 * - 永久短链：https://hollway.top/n/<uuid> 或 /n/<uuid>
 * - 前端路由：/spaces/topics/...
 * - 虚拟路径：/topics/... 或含百分号编码的路径
 */
export function parseCliTargetInput(raw: string): ParsedCliTarget {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") {
    return { kind: "path", path: "/" };
  }

  let pathname = trimmed;
  let fromHttpUrl = false;
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    pathname = parsed.pathname;
    fromHttpUrl = true;
  } else {
    // 剥离可能附带的查询串或锚点（如 /spaces/topics/doc?fullscreen=1#h1）
    const qIdx = pathname.search(/[?#]/);
    if (qIdx !== -1) {
      pathname = pathname.slice(0, qIdx);
    }
  }

  const segments = pathname
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((s) => safeDecodeSegment(s).trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { kind: "path", path: "/" };
  }

  if (segments.length === 2 && segments[0] === "n" && (fromHttpUrl || UUID_RE.test(segments[1]))) {
    return { kind: "node", nodeId: segments[1] };
  }

  if (segments[0] === "spaces") {
    const rest = segments.slice(1);
    return {
      kind: "path",
      path: rest.length === 0 ? "/" : `/${rest.join("/")}`
    };
  }

  return {
    kind: "path",
    path: `/${segments.join("/")}`
  };
}

/** 解析任意 CLI 目标参数（若为 /n/:nodeId 短链则自动向服务端换取最新虚拟路径） */
export async function resolveCliTarget(raw: string): Promise<string> {
  const parsed = parseCliTargetInput(raw);
  if (parsed.kind === "node") {
    const located = await apiRequest<{ path: string }>(
      `/api/nodes/${encodeURIComponent(parsed.nodeId)}/locate`
    );
    return located.path;
  }
  return parsed.path;
}
