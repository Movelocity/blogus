import type { FsSearchHit, Space, SpaceNode } from "@blogus/shared";
import { buildNodePathMap } from "../repositories/space-nodes.js";

export interface DocNodeSearchMeta {
  nodeId: string;
  path: string;
  ancestorTitles: string;
}

export interface SearchDocumentsScopeSpace {
  space: Space;
  nodeMetaByDocId: Map<string, DocNodeSearchMeta>;
}

export interface SearchDocumentsInSpacesOptions {
  scopes: SearchDocumentsScopeSpace[];
  q?: string;
  tag?: string;
  limit?: number;
}

export interface SearchCandidateDoc {
  id: string;
  spaceId: string;
  title: string;
  excerpt?: string;
  content: string;
  tags: string[];
  updatedAt: string;
}

/** 将查询串按空白切分为小写关键词（去重，最多 8 个） */
export function tokenizeSearchQuery(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.trim().split(/\s+/)) {
    const token = part.toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out;
}

/** 构建空间内文档节点的路径与祖先展示标题索引，可选按子树路径前缀过滤 */
export function buildSpaceDocSearchMeta(
  spaceSlug: string,
  nodes: SpaceNode[],
  subtreePrefix?: string
): Map<string, DocNodeSearchMeta> {
  const pathMap = buildNodePathMap(spaceSlug, nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));

  function getAncestorTitles(node: SpaceNode): string {
    const titles: string[] = [];
    const seen = new Set<string>();
    let curId = node.parentId;
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      const parent = byId.get(curId);
      if (!parent) break;
      titles.unshift(parent.title);
      curId = parent.parentId;
    }
    return titles.join(" / ");
  }

  const map = new Map<string, DocNodeSearchMeta>();
  for (const node of nodes) {
    if (node.kind !== "doc" || !node.docId) continue;
    const path = pathMap.get(node.id) ?? `/${spaceSlug}/${node.name}`;
    if (subtreePrefix && path !== subtreePrefix && !path.startsWith(`${subtreePrefix}/`)) {
      continue;
    }
    map.set(node.docId, {
      nodeId: node.id,
      path,
      ancestorTitles: getAncestorTitles(node)
    });
  }
  return map;
}

/** 从正文或摘要中提取简短单行命中上下文 */
export function extractSearchSnippet(text: string, tokens: string[], maxLen = 96): string | undefined {
  if (!text || tokens.length === 0) return undefined;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();

  let matchIndex = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }
  if (matchIndex === -1) return undefined;

  const start = Math.max(0, matchIndex - 28);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < clean.length ? "..." : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

/** 对候选文档进行多词匹配、相关性打分并返回排序后的 FsSearchHit */
export function rankSearchCandidates(
  candidates: SearchCandidateDoc[],
  scopes: SearchDocumentsScopeSpace[],
  tokens: string[],
  rawQuery: string | undefined,
  limit: number
): FsSearchHit[] {
  const scopeBySpaceId = new Map(scopes.map((s) => [s.space.id, s]));
  const fullPhrase = rawQuery?.trim().toLowerCase() ?? "";

  const scored: Array<{ score: number; updatedAt: string; hit: FsSearchHit }> = [];

  for (const doc of candidates) {
    const scope = scopeBySpaceId.get(doc.spaceId);
    const meta = scope?.nodeMetaByDocId.get(doc.id);
    if (!scope || !meta) continue;

    if (tokens.length === 0) {
      scored.push({
        score: 0,
        updatedAt: doc.updatedAt,
        hit: {
          docId: doc.id,
          nodeId: meta.nodeId,
          path: meta.path,
          title: doc.title,
          spaceSlug: scope.space.slug,
          spaceVisibility: scope.space.visibility,
          tags: doc.tags,
          excerpt: doc.excerpt ? doc.excerpt.slice(0, 120) : undefined,
          updatedAt: doc.updatedAt
        }
      });
      continue;
    }

    const titleLower = doc.title.toLowerCase();
    const pathLower = meta.path.toLowerCase();
    const ancLower = meta.ancestorTitles.toLowerCase();
    const tagsLower = doc.tags.join(" ").toLowerCase();
    const excerptLower = (doc.excerpt ?? "").toLowerCase();
    const contentLower = doc.content.toLowerCase();

    let allMatched = true;
    let score = 0;
    const unmatchedInHeader: string[] = [];

    for (const token of tokens) {
      const inTitle = titleLower.includes(token);
      const inPath = pathLower.includes(token);
      const inAnc = ancLower.includes(token);
      const inTags = tagsLower.includes(token);
      const inExcerpt = excerptLower.includes(token);
      const inContent = contentLower.includes(token);

      if (!inTitle && !inPath && !inAnc && !inTags && !inExcerpt && !inContent) {
        allMatched = false;
        break;
      }

      if (inTitle) score += 12;
      if (inPath) score += 10;
      else if (inAnc) score += 6;
      if (inTags) score += 8;
      if (inExcerpt) score += 4;
      if (inContent) score += 2;

      if (!inTitle && !inPath) {
        unmatchedInHeader.push(token);
      }
    }

    if (!allMatched) continue;

    if (tokens.length > 1 && fullPhrase) {
      if (titleLower.includes(fullPhrase) || pathLower.includes(fullPhrase)) {
        score += 15;
      } else if (contentLower.includes(fullPhrase)) {
        score += 5;
      }
    }

    const snippetTokens = unmatchedInHeader.length > 0 ? unmatchedInHeader : tokens;
    const snippet =
      extractSearchSnippet(doc.excerpt ?? "", snippetTokens) ??
      extractSearchSnippet(doc.content, snippetTokens);

    scored.push({
      score,
      updatedAt: doc.updatedAt,
      hit: {
        docId: doc.id,
        nodeId: meta.nodeId,
        path: meta.path,
        title: doc.title,
        spaceSlug: scope.space.slug,
        spaceVisibility: scope.space.visibility,
        tags: doc.tags,
        excerpt: doc.excerpt ? doc.excerpt.slice(0, 120) : undefined,
        ...(snippet ? { snippet } : {}),
        updatedAt: doc.updatedAt
      }
    });
  }

  scored.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
  return scored.slice(0, limit).map((x) => x.hit);
}
