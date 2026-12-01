import type {
  CreateNodeInput,
  DocumentContentFormat,
  DocumentStatus,
  SpaceNode,
  SpaceNodeKind,
  SpaceNodeTreeItem,
  UpdateNodeInput
} from "@blogus/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { assets, documentDateEvents, documents, spaceNodes } from "../db/schema.js";

export type SpaceNodesDatabase = PostgresJsDatabase<typeof schema>;

export interface DeleteNodeResult {
  deleted: boolean;
  deletedObjectKeys: string[];
}

export interface ResolvedNodePath {
  node: SpaceNode;
  ancestors: SpaceNode[];
  path: string;
}

export interface SpaceNodeRepository {
  listNodesBySpace(spaceId: string, options?: { includeUnpublished?: boolean }): Promise<SpaceNode[]>;
  getNodeById(id: string): Promise<SpaceNode | null>;
  getNodeByDocId(docId: string): Promise<SpaceNode | null>;
  getNodeByAssetId(assetId: string): Promise<SpaceNode | null>;
  resolvePathInSpace(
    spaceId: string,
    spaceSlug: string,
    segments: string[],
    options?: { includeUnpublished?: boolean }
  ): Promise<ResolvedNodePath | null>;
  createNode(input: CreateNodeInput, userId?: string): Promise<SpaceNode>;
  updateNode(id: string, input: UpdateNodeInput): Promise<SpaceNode | null>;
  deleteNode(id: string, options?: { recursive?: boolean }): Promise<DeleteNodeResult>;
}

/** 清理路径段：移除斜杠与首尾空白，禁止 "." 与 ".." */
export function normalizeNodeName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "";
  }
  return cleaned;
}

/** 解析虚拟路径 "/space/a/b" -> ["space", "a", "b"] */
export function splitFsPath(rawPath: string): string[] {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "/") {
    return [];
  }
  const parts = trimmed
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part === "." || part === "..") {
      throw Object.assign(new Error(`Invalid path segment: ${part}`), { statusCode: 400 });
    }
  }
  return parts;
}

export function buildNodePathMap(spaceSlug: string, nodes: SpaceNode[]): Map<string, string> {
  const byId = new Map<string, SpaceNode>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }

  const cache = new Map<string, string>();
  function compute(id: string, seen = new Set<string>()): string {
    const existing = cache.get(id);
    if (existing) {
      return existing;
    }
    const node = byId.get(id);
    if (!node) {
      return `/${spaceSlug}`;
    }
    if (seen.has(id)) {
      return `/${spaceSlug}/${node.name}`;
    }
    seen.add(id);
    const parentPath = node.parentId ? compute(node.parentId, seen) : `/${spaceSlug}`;
    const fullPath = `${parentPath}/${node.name}`;
    cache.set(id, fullPath);
    return fullPath;
  }

  for (const node of nodes) {
    compute(node.id);
  }
  return cache;
}

export function buildNodeTree(spaceSlug: string, nodes: SpaceNode[]): SpaceNodeTreeItem[] {
  const pathMap = buildNodePathMap(spaceSlug, nodes);
  const childrenByParent = new Map<string | null, SpaceNode[]>();

  for (const node of nodes) {
    const key = node.parentId ?? null;
    const list = childrenByParent.get(key) ?? [];
    list.push(node);
    childrenByParent.set(key, list);
  }

  const sortSiblings = (list: SpaceNode[]) =>
    list.sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));

  function build(parentId: string | null): SpaceNodeTreeItem[] {
    const siblings = sortSiblings([...(childrenByParent.get(parentId) ?? [])]);
    return siblings.map((node) => {
      const children = build(node.id);
      return {
        ...node,
        hasChildren: children.length > 0,
        path: pathMap.get(node.id) ?? `/${spaceSlug}/${node.name}`,
        children
      };
    });
  }

  return build(null);
}

interface JoinedNodeRow {
  node: typeof spaceNodes.$inferSelect;
  docStatus: string | null;
  contentFormat: string | null;
  assetMimeType: string | null;
  assetSizeBytes: number | null;
}

function toSpaceNode(row: JoinedNodeRow): SpaceNode {
  return {
    id: row.node.id,
    spaceId: row.node.spaceId,
    parentId: row.node.parentId,
    kind: row.node.kind as SpaceNodeKind,
    name: row.node.name,
    title: row.node.title,
    icon: row.node.icon ?? undefined,
    position: row.node.position,
    docId: row.node.docId ?? undefined,
    assetId: row.node.assetId ?? undefined,
    createdBy: row.node.createdBy ?? undefined,
    createdAt: row.node.createdAt.toISOString(),
    updatedAt: row.node.updatedAt.toISOString(),
    docStatus: (row.docStatus as DocumentStatus | null) ?? undefined,
    contentFormat: (row.contentFormat as DocumentContentFormat | null) ?? undefined,
    assetMimeType: row.assetMimeType ?? undefined,
    assetSizeBytes: row.assetSizeBytes !== null ? Number(row.assetSizeBytes) : undefined
  };
}

export class DrizzleSpaceNodeRepository implements SpaceNodeRepository {
  constructor(private readonly db: SpaceNodesDatabase) {}

  private async queryNodesWithMeta(spaceId: string): Promise<SpaceNode[]> {
    const rows = await this.db
      .select({
        node: spaceNodes,
        docStatus: documents.status,
        contentFormat: documents.contentFormat,
        assetMimeType: assets.mimeType,
        assetSizeBytes: assets.sizeBytes
      })
      .from(spaceNodes)
      .leftJoin(documents, eq(spaceNodes.docId, documents.id))
      .leftJoin(assets, eq(spaceNodes.assetId, assets.id))
      .where(eq(spaceNodes.spaceId, spaceId))
      .orderBy(asc(spaceNodes.position), asc(spaceNodes.createdAt));

    const list = rows.map(toSpaceNode);
    const parentIds = new Set(list.map((n) => n.parentId).filter((id): id is string => Boolean(id)));
    return list.map((n) => ({ ...n, hasChildren: parentIds.has(n.id) }));
  }

  async listNodesBySpace(spaceId: string, options: { includeUnpublished?: boolean } = {}): Promise<SpaceNode[]> {
    const all = await this.queryNodesWithMeta(spaceId);
    if (options.includeUnpublished) {
      return all;
    }

    // 匿名/公开视图：过滤掉未发布文档及其子树
    const hiddenIds = new Set<string>();
    for (const node of all) {
      if (node.kind === "doc" && node.docStatus !== "published") {
        hiddenIds.add(node.id);
      }
    }

    // 向下传播隐藏标记
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of all) {
        if (!hiddenIds.has(node.id) && node.parentId && hiddenIds.has(node.parentId)) {
          hiddenIds.add(node.id);
          changed = true;
        }
      }
    }

    const visible = all.filter((node) => !hiddenIds.has(node.id));
    const parentIds = new Set(visible.map((n) => n.parentId).filter((id): id is string => Boolean(id)));
    return visible.map((n) => ({ ...n, hasChildren: parentIds.has(n.id) }));
  }

  async getNodeById(id: string): Promise<SpaceNode | null> {
    const [row] = await this.db
      .select({
        node: spaceNodes,
        docStatus: documents.status,
        contentFormat: documents.contentFormat,
        assetMimeType: assets.mimeType,
        assetSizeBytes: assets.sizeBytes
      })
      .from(spaceNodes)
      .leftJoin(documents, eq(spaceNodes.docId, documents.id))
      .leftJoin(assets, eq(spaceNodes.assetId, assets.id))
      .where(eq(spaceNodes.id, id))
      .limit(1);

    if (!row) {
      return null;
    }

    const [child] = await this.db
      .select({ id: spaceNodes.id })
      .from(spaceNodes)
      .where(eq(spaceNodes.parentId, id))
      .limit(1);

    return {
      ...toSpaceNode(row),
      hasChildren: Boolean(child)
    };
  }

  async getNodeByDocId(docId: string): Promise<SpaceNode | null> {
    const [row] = await this.db
      .select({
        node: spaceNodes,
        docStatus: documents.status,
        contentFormat: documents.contentFormat,
        assetMimeType: assets.mimeType,
        assetSizeBytes: assets.sizeBytes
      })
      .from(spaceNodes)
      .leftJoin(documents, eq(spaceNodes.docId, documents.id))
      .leftJoin(assets, eq(spaceNodes.assetId, assets.id))
      .where(eq(spaceNodes.docId, docId))
      .limit(1);

    return row ? toSpaceNode(row) : null;
  }

  async getNodeByAssetId(assetId: string): Promise<SpaceNode | null> {
    const [row] = await this.db
      .select({
        node: spaceNodes,
        docStatus: documents.status,
        contentFormat: documents.contentFormat,
        assetMimeType: assets.mimeType,
        assetSizeBytes: assets.sizeBytes
      })
      .from(spaceNodes)
      .leftJoin(documents, eq(spaceNodes.docId, documents.id))
      .leftJoin(assets, eq(spaceNodes.assetId, assets.id))
      .where(eq(spaceNodes.assetId, assetId))
      .limit(1);

    return row ? toSpaceNode(row) : null;
  }

  async resolvePathInSpace(
    spaceId: string,
    spaceSlug: string,
    segments: string[],
    options: { includeUnpublished?: boolean } = {}
  ): Promise<ResolvedNodePath | null> {
    if (segments.length === 0) {
      return null;
    }

    const nodes = await this.listNodesBySpace(spaceId, options);
    const ancestors: SpaceNode[] = [];
    let currentParentId: string | null = null;
    let currentNode: SpaceNode | undefined;

    for (const seg of segments) {
      currentNode = nodes.find((n) => (n.parentId ?? null) === currentParentId && n.name === seg);
      if (!currentNode) {
        return null;
      }
      ancestors.push(currentNode);
      currentParentId = currentNode.id;
    }

    if (!currentNode) {
      return null;
    }

    return {
      node: currentNode,
      ancestors: ancestors.slice(0, -1),
      path: `/${spaceSlug}/${segments.join("/")}`
    };
  }

  private async getNextPosition(spaceId: string, parentId: string | null): Promise<number> {
    const siblings = await this.db
      .select({ position: spaceNodes.position })
      .from(spaceNodes)
      .where(
        and(
          eq(spaceNodes.spaceId, spaceId),
          parentId === null ? isNull(spaceNodes.parentId) : eq(spaceNodes.parentId, parentId)
        )
      );

    if (siblings.length === 0) {
      return 1000;
    }
    const max = Math.max(...siblings.map((s) => s.position));
    return max + 1000;
  }

  private async ensureUniqueSiblingName(
    spaceId: string,
    parentId: string | null,
    baseName: string,
    excludeNodeId?: string
  ): Promise<string> {
    const siblings = await this.db
      .select({ id: spaceNodes.id, name: spaceNodes.name })
      .from(spaceNodes)
      .where(
        and(
          eq(spaceNodes.spaceId, spaceId),
          parentId === null ? isNull(spaceNodes.parentId) : eq(spaceNodes.parentId, parentId)
        )
      );

    const used = new Set(siblings.filter((s) => s.id !== excludeNodeId).map((s) => s.name));
    if (!used.has(baseName)) {
      return baseName;
    }

    let suffix = 2;
    while (used.has(`${baseName}-${suffix}`)) {
      suffix += 1;
    }
    return `${baseName}-${suffix}`;
  }

  async createNode(input: CreateNodeInput, userId?: string): Promise<SpaceNode> {
    const parentId = input.parentId ?? null;
    if (parentId) {
      const parent = await this.getNodeById(parentId);
      if (!parent || parent.spaceId !== input.spaceId) {
        throw Object.assign(new Error("Parent node not found in target space"), { statusCode: 404 });
      }
      if (parent.kind === "asset") {
        throw Object.assign(new Error("Asset node cannot contain children"), { statusCode: 400 });
      }
    }

    const explicitName = input.name !== undefined ? normalizeNodeName(input.name) : "";
    if (input.name !== undefined && !explicitName) {
      throw Object.assign(new Error("Invalid node name"), { statusCode: 400 });
    }

    const baseName = explicitName || normalizeNodeName(input.title) || (input.kind === "folder" ? "folder" : "doc");
    const finalName =
      input.name !== undefined
        ? await this.assertSiblingNameAvailable(input.spaceId, parentId, baseName)
        : await this.ensureUniqueSiblingName(input.spaceId, parentId, baseName);

    const position = input.position ?? (await this.getNextPosition(input.spaceId, parentId));

    const createdId = await this.db.transaction(async (tx) => {
      let docId: string | null = null;
      let assetId: string | null = null;

      if (input.kind === "doc") {
        const status: DocumentStatus = input.status ?? "draft";
        const publishedAt = status === "published" ? new Date() : null;
        const contentFormat: DocumentContentFormat = input.contentFormat ?? "markdown";

        const [doc] = await tx
          .insert(documents)
          .values({
            spaceId: input.spaceId,
            authorId: userId ?? null,
            title: input.title.trim(),
            contentFormat,
            content: input.content ?? "",
            richContent: contentFormat === "lexical" ? (input.richContent ?? null) : null,
            richSchemaVersion: contentFormat === "lexical" ? (input.richSchemaVersion ?? 1) : null,
            excerpt: input.excerpt ?? null,
            coverImageUrl: input.coverImageUrl ?? null,
            tags: input.tags?.length ? input.tags : null,
            status,
            publishedAt
          })
          .returning();

        docId = doc.id;

        if (status === "published" && publishedAt) {
          await tx.insert(documentDateEvents).values({
            spaceId: input.spaceId,
            documentId: doc.id,
            eventDate: publishedAt,
            title: doc.title,
            publishedAt
          });
        }
      } else if (input.kind === "asset") {
        if (!input.assetId) {
          throw Object.assign(new Error("assetId is required for asset node"), { statusCode: 400 });
        }
        assetId = input.assetId;
      }

      const [node] = await tx
        .insert(spaceNodes)
        .values({
          spaceId: input.spaceId,
          parentId,
          kind: input.kind,
          name: finalName,
          title: input.title.trim(),
          icon: input.icon ?? null,
          position,
          docId,
          assetId,
          createdBy: userId ?? null
        })
        .returning({ id: spaceNodes.id });

      return node.id;
    });

    const created = await this.getNodeById(createdId);
    if (!created) {
      throw new Error("Failed to reload created node");
    }
    return created;
  }

  private async assertSiblingNameAvailable(
    spaceId: string,
    parentId: string | null,
    name: string,
    excludeNodeId?: string
  ): Promise<string> {
    const siblings = await this.db
      .select({ id: spaceNodes.id })
      .from(spaceNodes)
      .where(
        and(
          eq(spaceNodes.spaceId, spaceId),
          parentId === null ? isNull(spaceNodes.parentId) : eq(spaceNodes.parentId, parentId),
          eq(spaceNodes.name, name)
        )
      );

    if (siblings.some((s) => s.id !== excludeNodeId)) {
      throw Object.assign(new Error(`Node name already exists in parent: ${name}`), { statusCode: 409 });
    }
    return name;
  }

  private async collectSubtreeIds(spaceId: string, rootId: string): Promise<{
    nodeIds: string[];
    docIds: string[];
    assetIds: string[];
  }> {
    const all = await this.db
      .select({
        id: spaceNodes.id,
        parentId: spaceNodes.parentId,
        docId: spaceNodes.docId,
        assetId: spaceNodes.assetId
      })
      .from(spaceNodes)
      .where(eq(spaceNodes.spaceId, spaceId));

    const childrenMap = new Map<string, typeof all>();
    for (const row of all) {
      if (row.parentId) {
        const list = childrenMap.get(row.parentId) ?? [];
        list.push(row);
        childrenMap.set(row.parentId, list);
      }
    }

    const byId = new Map(all.map((r) => [r.id, r]));
    const nodeIds: string[] = [];
    const docIds: string[] = [];
    const assetIds: string[] = [];

    const stack = [rootId];
    while (stack.length > 0) {
      const currentId = stack.pop()!;
      const row = byId.get(currentId);
      if (!row) continue;
      nodeIds.push(row.id);
      if (row.docId) docIds.push(row.docId);
      if (row.assetId) assetIds.push(row.assetId);
      for (const child of childrenMap.get(currentId) ?? []) {
        stack.push(child.id);
      }
    }

    return { nodeIds, docIds, assetIds };
  }

  async updateNode(id: string, input: UpdateNodeInput): Promise<SpaceNode | null> {
    const existing = await this.getNodeById(id);
    if (!existing) {
      return null;
    }

    const targetSpaceId = input.spaceId ?? existing.spaceId;
    const targetParentId = input.parentId === undefined ? existing.parentId : input.parentId;
    const movingSpace = targetSpaceId !== existing.spaceId;
    const movingParent = targetParentId !== existing.parentId;

    if (targetParentId === id) {
      throw Object.assign(new Error("Cannot move a node under itself"), { statusCode: 400 });
    }

    if (targetParentId) {
      const parent = await this.getNodeById(targetParentId);
      if (!parent || parent.spaceId !== targetSpaceId) {
        throw Object.assign(new Error("Target parent node not found in target space"), { statusCode: 404 });
      }
      if (parent.kind === "asset") {
        throw Object.assign(new Error("Asset node cannot contain children"), { statusCode: 400 });
      }
      // 防环路检测（同一空间内）
      if (!movingSpace) {
        const subtree = await this.collectSubtreeIds(existing.spaceId, id);
        if (subtree.nodeIds.includes(targetParentId)) {
          throw Object.assign(new Error("Cannot move a node into its own descendant"), { statusCode: 400 });
        }
      }
    }

    let nextName = existing.name;
    if (input.name !== undefined) {
      const normalized = normalizeNodeName(input.name);
      if (!normalized) {
        throw Object.assign(new Error("Invalid node name"), { statusCode: 400 });
      }
      nextName = normalized;
    }

    if (nextName !== existing.name || movingSpace || movingParent) {
      await this.assertSiblingNameAvailable(targetSpaceId, targetParentId, nextName, id);
    }

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    const nextPosition =
      input.position !== undefined
        ? input.position
        : movingSpace || movingParent
          ? await this.getNextPosition(targetSpaceId, targetParentId)
          : existing.position;

    await this.db.transaction(async (tx) => {
      if (movingSpace) {
        const subtree = await this.collectSubtreeIds(existing.spaceId, id);
        if (subtree.nodeIds.length > 0) {
          await tx
            .update(spaceNodes)
            .set({ spaceId: targetSpaceId, updatedAt: new Date() })
            .where(inArray(spaceNodes.id, subtree.nodeIds));
        }
        if (subtree.docIds.length > 0) {
          await tx
            .update(documents)
            .set({ spaceId: targetSpaceId, updatedAt: new Date() })
            .where(inArray(documents.id, subtree.docIds));
          await tx
            .update(documentDateEvents)
            .set({ spaceId: targetSpaceId })
            .where(inArray(documentDateEvents.documentId, subtree.docIds));
        }
        if (subtree.assetIds.length > 0) {
          await tx
            .update(assets)
            .set({ spaceId: targetSpaceId })
            .where(inArray(assets.id, subtree.assetIds));
        }
      }

      await tx
        .update(spaceNodes)
        .set({
          spaceId: targetSpaceId,
          parentId: targetParentId,
          name: nextName,
          title: nextTitle,
          icon: input.icon === undefined ? existing.icon ?? null : input.icon,
          position: nextPosition,
          updatedAt: new Date()
        })
        .where(eq(spaceNodes.id, id));

      // 标题修改同步到绑定的文档
      if (existing.docId && input.title !== undefined && nextTitle !== existing.title) {
        await tx
          .update(documents)
          .set({ title: nextTitle, updatedAt: new Date() })
          .where(eq(documents.id, existing.docId));
        await tx
          .update(documentDateEvents)
          .set({ title: nextTitle })
          .where(eq(documentDateEvents.documentId, existing.docId));
      }
    });

    return this.getNodeById(id);
  }

  async deleteNode(id: string, options: { recursive?: boolean } = {}): Promise<DeleteNodeResult> {
    const existing = await this.getNodeById(id);
    if (!existing) {
      return { deleted: false, deletedObjectKeys: [] };
    }

    const subtree = await this.collectSubtreeIds(existing.spaceId, id);
    if (subtree.nodeIds.length > 1 && !options.recursive) {
      throw Object.assign(new Error("Node has children; pass recursive=true to delete subtree"), {
        statusCode: 409
      });
    }

    const deletedObjectKeys: string[] = [];

    await this.db.transaction(async (tx) => {
      if (subtree.assetIds.length > 0) {
        const assetRows = await tx
          .select({ objectKey: assets.objectKey })
          .from(assets)
          .where(inArray(assets.id, subtree.assetIds));
        for (const r of assetRows) {
          deletedObjectKeys.push(r.objectKey);
        }
      }

      // 先删根节点（外键级联删除所有子 space_nodes）
      await tx.delete(spaceNodes).where(eq(spaceNodes.id, id));

      // 显式清理被该子树独占绑定的 documents 与 assets
      if (subtree.docIds.length > 0) {
        await tx.delete(documents).where(inArray(documents.id, subtree.docIds));
      }
      if (subtree.assetIds.length > 0) {
        await tx.delete(assets).where(inArray(assets.id, subtree.assetIds));
      }
    });

    return { deleted: true, deletedObjectKeys };
  }
}
