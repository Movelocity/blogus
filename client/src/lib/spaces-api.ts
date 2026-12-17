import type {
  CreateNodeInput,
  CreateSpaceInput,
  CurrentUser,
  DocumentCalendarMonthIndex,
  PublicDocumentSummary,
  Space,
  SpaceAsset,
  SpaceDocument,
  SpaceNode,
  SpaceNodeTreeItem,
  UpdateDocumentInput,
  UpdateNodeInput,
  UpdateSpaceInput
} from "@blogus/shared";
import { request } from "./api";

/** 静默检查当前登录用户：匿名访问返回 null，不触发会话过期弹窗 */
export async function tryWhoami(): Promise<CurrentUser | null> {
  try {
    const res = await fetch("/api/auth/whoami", { credentials: "include" });
    if (!res.ok) return null;
    const data = (await res.json()) as { user?: CurrentUser };
    return data.user ?? null;
  } catch {
    return null;
  }
}

export function listSpaces() {
  return request<{ spaces: Space[] }>("/spaces");
}

export function getSpaceBySlug(slug: string) {
  return request<{ space: Space }>(`/spaces/${encodeURIComponent(slug)}`);
}

export function getSpaceTree(slug: string) {
  return request<{ space: Space; tree: SpaceNodeTreeItem[] }>(
    `/spaces/${encodeURIComponent(slug)}/tree`
  );
}

export interface ResolveSpacePathResult {
  space: Space;
  node: SpaceNode | null;
  ancestors: SpaceNode[];
  path: string;
  children: SpaceNode[];
  document?: SpaceDocument;
  asset?: SpaceAsset;
}

export function resolveSpacePath(slug: string, subPath = "") {
  const params = new URLSearchParams();
  if (subPath) {
    params.set("path", subPath);
  }
  const suffix = params.size ? `?${params.toString()}` : "";
  return request<ResolveSpacePathResult>(
    `/spaces/${encodeURIComponent(slug)}/resolve${suffix}`
  );
}

export function createSpace(input: CreateSpaceInput) {
  return request<{ space: Space }>("/spaces", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateSpace(id: string, input: UpdateSpaceInput) {
  return request<{ space: Space }>(`/spaces/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function deleteSpace(id: string) {
  return request<{ ok: boolean }>(`/spaces/${id}`, {
    method: "DELETE"
  });
}

export function createSpaceNode(input: CreateNodeInput) {
  return request<{ node: SpaceNode }>("/nodes", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateSpaceNode(id: string, input: UpdateNodeInput) {
  return request<{ node: SpaceNode; warnings?: string[] }>(`/nodes/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function locateSpaceNode(id: string) {
  return request<{ node: SpaceNode; spaceSlug: string; path: string }>(
    `/nodes/${encodeURIComponent(id)}/locate`
  );
}

export function deleteSpaceNode(id: string, recursive = false) {
  return request<{ ok: boolean }>(`/nodes/${id}?recursive=${recursive ? "true" : "false"}`, {
    method: "DELETE"
  });
}

export function getDocumentById(id: string) {
  return request<{ document: SpaceDocument }>(`/documents/${id}`);
}

export function updateDocument(id: string, input: UpdateDocumentInput) {
  return request<{ document: SpaceDocument }>(`/documents/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function uploadSpaceAsset(
  spaceId: string,
  file: File,
  options: {
    parentId?: string | null;
    attachToTree?: boolean;
    subFolder?: string;
    name?: string;
    title?: string;
  } = {}
) {
  const formData = new FormData();
  formData.append("file", file);
  const params = new URLSearchParams({ spaceId });
  if (options.parentId) params.set("parentId", options.parentId);
  if (options.attachToTree) params.set("attachToTree", "true");
  if (options.subFolder) params.set("subFolder", options.subFolder);
  if (options.name) params.set("name", options.name);
  if (options.title) params.set("title", options.title);

  return request<{ asset: SpaceAsset; node?: SpaceNode }>(`/assets?${params.toString()}`, {
    method: "POST",
    body: formData
  });
}

export function listSpaceAssets(spaceId: string, options: { kind?: "image" } = {}) {
  const params = new URLSearchParams({ spaceId });
  if (options.kind) params.set("kind", options.kind);
  return request<{ assets: SpaceAsset[] }>(`/assets?${params.toString()}`);
}

export function deleteSpaceAsset(id: string) {
  return request<{ ok: boolean }>(`/assets/${id}`, {
    method: "DELETE"
  });
}

export function listPublicDocuments(
  options: { space?: string; tag?: string; q?: string; sort?: "published_at" | "view_count" } = {}
) {
  const params = new URLSearchParams();
  if (options.space) params.set("space", options.space);
  if (options.tag) params.set("tag", options.tag);
  if (options.q) params.set("q", options.q);
  if (options.sort) params.set("sort", options.sort);
  const suffix = params.size ? `?${params.toString()}` : "";
  return request<{ documents: PublicDocumentSummary[] }>(`/public/documents${suffix}`);
}

export function getPublicCalendar(year: number, month: number) {
  const params = new URLSearchParams({
    year: String(year),
    month: String(month)
  });
  return request<DocumentCalendarMonthIndex>(`/public/calendar?${params.toString()}`);
}

/** 根据文档的虚拟路径 /<spaceSlug>/<rest...> 构造前端路由 /spaces/<spaceSlug>/<rest...> */
export function buildSpaceDocHref(path?: string, spaceSlug?: string): string {
  if (path && path.startsWith("/")) {
    const encoded = path
      .split("/")
      .filter(Boolean)
      .map((s) => encodeURIComponent(s))
      .join("/");
    return `/spaces/${encoded}`;
  }
  if (spaceSlug) {
    return `/spaces/${encodeURIComponent(spaceSlug)}`;
  }
  return "/spaces";
}
