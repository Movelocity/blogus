import type {
  CurrentUser,
  DocumentLinkItem,
  DocumentLinksSummary,
  FsBrokenLinkEntry,
  SpaceNodeKind,
  SpaceVisibility
} from "@blogus/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { documents, nodeLinks, spaceNodes, spaces } from "../db/schema.js";
import {
  extractInternalLinkPaths,
  rewriteLexicalInternalLinks,
  rewriteMarkdownInternalLinks
} from "../lib/space-links.js";
import { buildNodePathMap } from "./space-nodes.js";
import { canReadSpace } from "./spaces.js";

export type NodeLinksDatabase = PostgresJsDatabase<typeof schema>;

export interface NodeLinkRepository {
  getDocumentLinksSummary(
    docId: string,
    nodeId: string | undefined,
    viewer?: CurrentUser
  ): Promise<DocumentLinksSummary>;
  findBrokenLinksInSpace(spaceId: string, virtualPathPrefix?: string): Promise<FsBrokenLinkEntry[]>;
  findPrivateOutboundWarnings(docIds: string[]): Promise<string[]>;
}

export class DrizzleNodeLinkRepository implements NodeLinkRepository {
  constructor(private readonly db: NodeLinksDatabase) {}

  getDocumentLinksSummary(
    docId: string,
    nodeId: string | undefined,
    viewer?: CurrentUser
  ): Promise<DocumentLinksSummary> {
    return getDocumentLinksSummary(this.db, docId, nodeId, viewer);
  }

  findBrokenLinksInSpace(spaceId: string, virtualPathPrefix?: string): Promise<FsBrokenLinkEntry[]> {
    return findBrokenLinksInSpace(this.db, spaceId, virtualPathPrefix);
  }

  findPrivateOutboundWarnings(docIds: string[]): Promise<string[]> {
    return findPrivateOutboundWarnings(this.db, docIds);
  }
}

interface SpacePathIndex {
  pathToNodeId: Map<string, string>;
  nodeIdToPath: Map<string, string>;
  docIdToNodeId: Map<string, string>;
}

async function buildAllSpacesPathIndex(db: NodeLinksDatabase): Promise<SpacePathIndex> {
  const allSpaces = await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces);
  const allNodes = await db.select().from(spaceNodes);

  const nodesBySpace = new Map<string, Array<typeof spaceNodes.$inferSelect>>();
  for (const n of allNodes) {
    const arr = nodesBySpace.get(n.spaceId) ?? [];
    arr.push(n);
    nodesBySpace.set(n.spaceId, arr);
  }

  const pathToNodeId = new Map<string, string>();
  const nodeIdToPath = new Map<string, string>();
  const docIdToNodeId = new Map<string, string>();

  for (const sp of allSpaces) {
    const sNodes = (nodesBySpace.get(sp.id) ?? []).map((r) => ({
      id: r.id,
      spaceId: r.spaceId,
      parentId: r.parentId,
      kind: r.kind as SpaceNodeKind,
      name: r.name,
      title: r.title,
      position: r.position,
      docId: r.docId ?? undefined,
      assetId: r.assetId ?? undefined,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString()
    }));
    const pMap = buildNodePathMap(sp.slug, sNodes);
    for (const [nid, vpath] of pMap.entries()) {
      pathToNodeId.set(vpath, nid);
      nodeIdToPath.set(nid, vpath);
    }
    for (const n of sNodes) {
      if (n.docId) {
        docIdToNodeId.set(n.docId, n.id);
      }
    }
  }

  return { pathToNodeId, nodeIdToPath, docIdToNodeId };
}

/**
 * 新节点创建后，自动吸附此前指向该虚拟路径的悬空链接。
 */
export async function rebindDanglingLinksForPath(
  db: NodeLinksDatabase,
  nodeId: string,
  virtualPath: string
): Promise<void> {
  await db
    .update(nodeLinks)
    .set({ targetNodeId: nodeId })
    .where(and(isNull(nodeLinks.targetNodeId), eq(nodeLinks.targetPath, virtualPath)));
}

/**
 * 解析单篇文档正文中的站内链接并覆盖同步 `node_links` 表。
 */
export async function syncDocumentNodeLinks(
  db: NodeLinksDatabase,
  docId: string,
  docVirtualPath: string | undefined,
  content: string,
  richContent?: unknown,
  prebuiltIndex?: SpacePathIndex
): Promise<void> {
  await db.delete(nodeLinks).where(eq(nodeLinks.sourceDocId, docId));
  if (!docVirtualPath) return;

  const targetPaths = extractInternalLinkPaths(content, docVirtualPath, richContent);
  if (targetPaths.length === 0) return;

  const idx = prebuiltIndex ?? (await buildAllSpacesPathIndex(db));
  const values = targetPaths.map((tp) => ({
    sourceDocId: docId,
    targetNodeId: idx.pathToNodeId.get(tp) ?? null,
    targetPath: tp
  }));

  await db.insert(nodeLinks).values(values).onConflictDoNothing();
}

/**
 * 节点（含目录子树）发生移动、重命名或跨空间迁移后，在同一事务内：
 * 1. 自动重写所有上游引用文档（入链）与子树自身文档（跨目录相对路径出链）中的链接路径（保持原 updated_at 不变）；
 * 2. 同步刷新受影响文档在 `node_links` 中的记录。
 */
export async function syncLinksAfterSubtreeMove(
  db: NodeLinksDatabase,
  movedNodeIds: string[],
  movedDocIds: string[],
  oldNodePathMap: Map<string, string>,
  oldDocPathMap: Map<string, string>
): Promise<{ rewrittenDocCount: number }> {
  if (movedNodeIds.length === 0) {
    return { rewrittenDocCount: 0 };
  }

  const newIdx = await buildAllSpacesPathIndex(db);
  const movedPathMap = new Map<string, string>();

  for (const nid of movedNodeIds) {
    const oldP = oldNodePathMap.get(nid);
    const newP = newIdx.nodeIdToPath.get(nid);
    if (oldP && newP && oldP !== newP) {
      movedPathMap.set(oldP, newP);
    }
  }

  if (movedPathMap.size === 0) {
    return { rewrittenDocCount: 0 };
  }

  // 查找所有引用了该子树节点（按 nodeId 或按旧路径悬空匹配）的上游文档
  const oldPaths = Array.from(movedPathMap.keys());
  const incomingRows = await db
    .select({ sourceDocId: nodeLinks.sourceDocId })
    .from(nodeLinks)
    .where(
      or(
        inArray(nodeLinks.targetNodeId, movedNodeIds),
        inArray(nodeLinks.targetPath, oldPaths)
      )
    );

  const affectedDocIdSet = new Set<string>(movedDocIds);
  for (const row of incomingRows) {
    affectedDocIdSet.add(row.sourceDocId);
  }

  const affectedDocIds = Array.from(affectedDocIdSet);
  if (affectedDocIds.length === 0) {
    return { rewrittenDocCount: 0 };
  }

  // 补充吸附：若移动后的新路径正好命中某些既有悬空链接，一并绑定
  for (const nid of movedNodeIds) {
    const newP = newIdx.nodeIdToPath.get(nid);
    if (newP) {
      await rebindDanglingLinksForPath(db, nid, newP);
    }
  }

  const docRows = await db
    .select({
      id: documents.id,
      content: documents.content,
      richContent: documents.richContent
    })
    .from(documents)
    .where(inArray(documents.id, affectedDocIds));

  const resolveMovedTargetPath = (oldTargetPath: string): string => {
    const exact = movedPathMap.get(oldTargetPath);
    if (exact) return exact;
    for (const [oldPrefix, newPrefix] of movedPathMap.entries()) {
      if (oldTargetPath.startsWith(`${oldPrefix}/`)) {
        return `${newPrefix}${oldTargetPath.slice(oldPrefix.length)}`;
      }
    }
    return oldTargetPath;
  };

  let rewrittenDocCount = 0;

  for (const doc of docRows) {
    const newNodeId = newIdx.docIdToNodeId.get(doc.id);
    const newDocPath = newNodeId ? newIdx.nodeIdToPath.get(newNodeId) : undefined;
    if (!newDocPath) continue;
    const oldDocPath = oldDocPathMap.get(doc.id) ?? newDocPath;

    const ctx = {
      oldDocPath,
      newDocPath,
      resolveMovedTargetPath
    };

    const mdRes = rewriteMarkdownInternalLinks(doc.content, ctx);
    const richRes = rewriteLexicalInternalLinks(doc.richContent, ctx);

    if (mdRes.changed || richRes.changed) {
      rewrittenDocCount++;
      // 静默更新链接路径，故意不修改 updated_at 以免打乱文档更新时间排序
      await db
        .update(documents)
        .set({
          content: mdRes.content,
          ...(richRes.changed ? { richContent: richRes.richContent } : {})
        })
        .where(eq(documents.id, doc.id));
    }

    await syncDocumentNodeLinks(
      db,
      doc.id,
      newDocPath,
      mdRes.content,
      richRes.changed ? richRes.richContent : doc.richContent,
      newIdx
    );
  }

  return { rewrittenDocCount };
}

/**
 * 全库幂等重建 `node_links` 索引（用于首次升级自动回填或运维修复）。
 */
export async function rebuildAllNodeLinks(db: NodeLinksDatabase): Promise<{ scannedDocs: number; totalLinks: number }> {
  const idx = await buildAllSpacesPathIndex(db);
  const allDocs = await db
    .select({
      id: documents.id,
      content: documents.content,
      richContent: documents.richContent
    })
    .from(documents);

  await db.delete(nodeLinks);

  let totalLinks = 0;
  for (const doc of allDocs) {
    const nid = idx.docIdToNodeId.get(doc.id);
    const docPath = nid ? idx.nodeIdToPath.get(nid) : undefined;
    if (!docPath) continue;
    const targetPaths = extractInternalLinkPaths(doc.content, docPath, doc.richContent);
    if (targetPaths.length === 0) continue;

    const values = targetPaths.map((tp) => ({
      sourceDocId: doc.id,
      targetNodeId: idx.pathToNodeId.get(tp) ?? null,
      targetPath: tp
    }));
    await db.insert(nodeLinks).values(values).onConflictDoNothing();
    totalLinks += values.length;
  }

  return { scannedDocs: allDocs.length, totalLinks };
}

/**
 * 查询某篇文档的出链（outbound）与入链（backlinks），并严格按当前访问者的空间读权限过滤。
 */
export async function getDocumentLinksSummary(
  db: NodeLinksDatabase,
  docId: string,
  nodeId: string | undefined,
  viewer?: CurrentUser
): Promise<DocumentLinksSummary> {
  const allSpaces = await db.select().from(spaces);
  const readableSpaceMap = new Map<string, typeof spaces.$inferSelect>();
  const spaceBySlug = new Map<string, typeof spaces.$inferSelect>();
  for (const sp of allSpaces) {
    spaceBySlug.set(sp.slug, sp);
    if (
      canReadSpace(
        {
          ownerId: sp.ownerId,
          visibility: sp.visibility as SpaceVisibility
        },
        viewer
      )
    ) {
      readableSpaceMap.set(sp.id, sp);
    }
  }

  const idx = await buildAllSpacesPathIndex(db);

  // 1. Outbound links from this document
  const outRows = await db
    .select({
      targetNodeId: nodeLinks.targetNodeId,
      targetPath: nodeLinks.targetPath,
      node: spaceNodes
    })
    .from(nodeLinks)
    .leftJoin(spaceNodes, eq(nodeLinks.targetNodeId, spaceNodes.id))
    .where(eq(nodeLinks.sourceDocId, docId));

  const outbound: DocumentLinkItem[] = [];
  for (const row of outRows) {
    if (row.node) {
      const sp = readableSpaceMap.get(row.node.spaceId);
      if (!sp) continue; // 无权读取的目标空间不向当前访客暴露
      const currentPath = idx.nodeIdToPath.get(row.node.id) ?? row.targetPath;
      outbound.push({
        nodeId: row.node.id,
        docId: row.node.docId ?? undefined,
        title: row.node.title,
        path: currentPath,
        spaceSlug: sp.slug,
        spaceName: sp.name,
        spaceVisibility: sp.visibility as SpaceVisibility,
        kind: row.node.kind as SpaceNodeKind
      });
    } else {
      // 悬空链接：仅当目标所属空间对当前用户可读（如管理员在自己的空间内查看死链）时展示
      const segs = row.targetPath.split("/").filter(Boolean);
      const targetSp = segs[0] ? spaceBySlug.get(segs[0]) : undefined;
      if (!targetSp || !readableSpaceMap.has(targetSp.id)) continue;
      outbound.push({
        title: segs[segs.length - 1] ?? row.targetPath,
        path: row.targetPath,
        spaceSlug: targetSp.slug,
        spaceName: targetSp.name,
        spaceVisibility: targetSp.visibility as SpaceVisibility,
        kind: "doc",
        broken: true
      });
    }
  }

  // 2. Backlinks pointing to this document's node
  const backlinks: DocumentLinkItem[] = [];
  if (nodeId) {
    const inRows = await db
      .select({
        sourceDoc: documents,
        sourceNode: spaceNodes
      })
      .from(nodeLinks)
      .innerJoin(documents, eq(nodeLinks.sourceDocId, documents.id))
      .innerJoin(spaceNodes, eq(spaceNodes.docId, documents.id))
      .where(eq(nodeLinks.targetNodeId, nodeId));

    for (const row of inRows) {
      if (row.sourceDoc.id === docId) continue; // 排除自引用
      const sp = readableSpaceMap.get(row.sourceDoc.spaceId);
      if (!sp) continue;
      const srcPath = idx.nodeIdToPath.get(row.sourceNode.id);
      if (!srcPath) continue;
      backlinks.push({
        nodeId: row.sourceNode.id,
        docId: row.sourceDoc.id,
        title: row.sourceDoc.title,
        path: srcPath,
        spaceSlug: sp.slug,
        spaceName: sp.name,
        spaceVisibility: sp.visibility as SpaceVisibility,
        kind: row.sourceNode.kind as SpaceNodeKind
      });
    }
  }

  outbound.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  backlinks.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));

  return { outbound, backlinks };
}

/**
 * 巡检指定空间（及可选虚拟路径前缀）下的所有悬空断链。
 */
export async function findBrokenLinksInSpace(
  db: NodeLinksDatabase,
  spaceId: string,
  virtualPathPrefix?: string
): Promise<FsBrokenLinkEntry[]> {
  const idx = await buildAllSpacesPathIndex(db);
  const rows = await db
    .select({
      sourceDocId: nodeLinks.sourceDocId,
      targetPath: nodeLinks.targetPath,
      docTitle: documents.title,
      sourceNodeId: spaceNodes.id
    })
    .from(nodeLinks)
    .innerJoin(documents, eq(nodeLinks.sourceDocId, documents.id))
    .innerJoin(spaceNodes, eq(spaceNodes.docId, documents.id))
    .where(and(eq(documents.spaceId, spaceId), isNull(nodeLinks.targetNodeId)));

  const out: FsBrokenLinkEntry[] = [];
  for (const r of rows) {
    const srcPath = idx.nodeIdToPath.get(r.sourceNodeId);
    if (!srcPath) continue;
    if (
      virtualPathPrefix &&
      srcPath !== virtualPathPrefix &&
      !srcPath.startsWith(`${virtualPathPrefix}/`)
    ) {
      continue;
    }
    out.push({
      sourcePath: srcPath,
      sourceTitle: r.docTitle,
      targetPath: r.targetPath
    });
  }

  out.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath, "zh-CN") || a.targetPath.localeCompare(b.targetPath, "zh-CN"));
  return out;
}

/**
 * 检查子树中将迁入公开空间的文档是否包含指向私有空间的出链，返回可读提醒列表。
 */
export async function findPrivateOutboundWarnings(
  db: NodeLinksDatabase,
  docIds: string[]
): Promise<string[]> {
  if (docIds.length === 0) return [];
  const rows = await db
    .select({
      sourceTitle: documents.title,
      targetPath: nodeLinks.targetPath,
      targetSpaceVis: spaces.visibility
    })
    .from(nodeLinks)
    .innerJoin(documents, eq(nodeLinks.sourceDocId, documents.id))
    .innerJoin(spaceNodes, eq(nodeLinks.targetNodeId, spaceNodes.id))
    .innerJoin(spaces, eq(spaceNodes.spaceId, spaces.id))
    .where(and(inArray(nodeLinks.sourceDocId, docIds), eq(spaces.visibility, "private")));

  return rows.map((r) => `文档「${r.sourceTitle}」包含指向私有空间的链接：${r.targetPath}`);
}
