import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import type {
  CreateNodeInput,
  CreateSpaceInput,
  CurrentUser,
  DocumentCalendarMonthIndex,
  DocumentContentFormat,
  DocumentLinkItem,
  DocumentLinksSummary,
  FsBrokenLinkEntry,
  FsSearchHit,
  PublicDocumentSummary,
  Space,
  SpaceAsset,
  SpaceDocument,
  SpaceNode,
  UpdateDocumentInput,
  UpdateNodeInput,
  UpdateSpaceInput
} from "@blogus/shared";
import multipart from "@fastify/multipart";
import Fastify from "fastify";
import { apiErrorHandler, sendApiError } from "../http/errors.js";
import {
  rankSearchCandidates,
  tokenizeSearchQuery,
  type SearchDocumentsInSpacesOptions
} from "../lib/doc-search.js";
import {
  extractInternalLinkPaths,
  rewriteLexicalInternalLinks,
  rewriteMarkdownInternalLinks
} from "../lib/space-links.js";
import { extractReferencedAssetIds, parseImageDimensions } from "../lib/asset-media.js";
import type { AssetRepository, CreateAssetRecordInput } from "../repositories/assets.js";
import { buildAssetRawUrl } from "../repositories/assets.js";
import type { DocumentRepository, ListPublicDocumentsOptions } from "../repositories/documents.js";
import type { NodeLinkRepository } from "../repositories/node-links.js";
import type {
  DeleteNodeResult,
  ReplaceNodeAssetResult,
  ResolvedNodePath,
  SpaceNodeRepository
} from "../repositories/space-nodes.js";
import {
  buildNodePathMap,
  normalizeNodeName
} from "../repositories/space-nodes.js";
import type { SpaceRepository } from "../repositories/spaces.js";
import { canReadSpace, normalizeSpaceSlug } from "../repositories/spaces.js";
import { createAssetRoutes } from "./assets.js";
import { createDocumentRoutes } from "./documents.js";
import { createFsRoutes } from "./fs.js";
import { createNodeRoutes } from "./nodes.js";
import { createPublicRoutes } from "./public.js";
import { createSpaceRoutes } from "./spaces.js";

class InMemorySpaceStore
  implements SpaceRepository, SpaceNodeRepository, DocumentRepository, AssetRepository, NodeLinkRepository
{
  readonly spaces = new Map<string, Space>();
  readonly nodes = new Map<string, SpaceNode>();
  readonly docs = new Map<string, SpaceDocument>();
  readonly assets = new Map<string, SpaceAsset>();
  readonly blobs = new Map<string, Buffer>();
  readonly linkEdges: Array<{ sourceDocId: string; targetNodeId: string | null; targetPath: string }> = [];

  private buildAllPathIndex() {
    const pathToNodeId = new Map<string, string>();
    const nodeIdToPath = new Map<string, string>();
    const docIdToNodeId = new Map<string, string>();

    for (const sp of this.spaces.values()) {
      const sNodes = Array.from(this.nodes.values()).filter((n) => n.spaceId === sp.id);
      const pMap = buildNodePathMap(sp.slug, sNodes);
      for (const [nid, vp] of pMap.entries()) {
        pathToNodeId.set(vp, nid);
        nodeIdToPath.set(nid, vp);
      }
      for (const n of sNodes) {
        if (n.docId) docIdToNodeId.set(n.docId, n.id);
      }
    }
    return { pathToNodeId, nodeIdToPath, docIdToNodeId };
  }

  private syncDocLinks(docId: string, docPath: string | undefined, content: string, richContent?: unknown) {
    for (let i = this.linkEdges.length - 1; i >= 0; i--) {
      if (this.linkEdges[i].sourceDocId === docId) {
        this.linkEdges.splice(i, 1);
      }
    }
    if (!docPath) return;
    const idx = this.buildAllPathIndex();
    for (const tp of extractInternalLinkPaths(content, docPath, richContent)) {
      this.linkEdges.push({
        sourceDocId: docId,
        targetNodeId: idx.pathToNodeId.get(tp) ?? null,
        targetPath: tp
      });
    }
  }

  async listSpaces(user?: CurrentUser): Promise<Space[]> {
    return Array.from(this.spaces.values())
      .filter((s) => canReadSpace(s, user))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
  }

  async getSpaceById(id: string): Promise<Space | null> {
    return this.spaces.get(id) ?? null;
  }

  async getSpaceBySlug(slug: string): Promise<Space | null> {
    return Array.from(this.spaces.values()).find((s) => s.slug === slug) ?? null;
  }

  async createSpace(ownerId: string, input: CreateSpaceInput): Promise<Space> {
    const slug = normalizeSpaceSlug(input.slug);
    if (!slug) throw Object.assign(new Error("Invalid slug"), { statusCode: 400 });
    if (await this.getSpaceBySlug(slug)) throw Object.assign(new Error("Slug exists"), { statusCode: 409 });
    const now = new Date().toISOString();
    const space: Space = {
      id: randomUUID(),
      ownerId,
      slug,
      name: input.name,
      description: input.description ?? "",
      icon: input.icon ?? undefined,
      coverImageUrl: input.coverImageUrl ?? undefined,
      visibility: input.visibility ?? "private",
      sortOrder: input.sortOrder ?? 0,
      createdAt: now,
      updatedAt: now
    };
    this.spaces.set(space.id, space);
    return space;
  }

  async updateSpace(id: string, input: UpdateSpaceInput): Promise<Space | null> {
    const existing = this.spaces.get(id);
    if (!existing) return null;
    const updated: Space = {
      ...existing,
      slug: input.slug ? normalizeSpaceSlug(input.slug) : existing.slug,
      name: input.name ?? existing.name,
      description: input.description ?? existing.description,
      visibility: input.visibility ?? existing.visibility,
      sortOrder: input.sortOrder ?? existing.sortOrder,
      updatedAt: new Date().toISOString()
    };
    this.spaces.set(id, updated);
    return updated;
  }

  async deleteSpace(id: string): Promise<boolean> {
    return this.spaces.delete(id);
  }

  async listNodesBySpace(spaceId: string): Promise<SpaceNode[]> {
    const all = Array.from(this.nodes.values())
      .filter((n) => n.spaceId === spaceId)
      .map((n) => {
        const doc = n.docId ? this.docs.get(n.docId) : undefined;
        const asset = n.assetId ? this.assets.get(n.assetId) : undefined;
        return {
          ...n,
          contentFormat: doc?.contentFormat,
          assetMimeType: asset?.mimeType,
          assetSizeBytes: asset?.sizeBytes
        };
      })
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));

    const parentIds = new Set(all.map((n) => n.parentId).filter(Boolean));
    return all.map((n) => ({ ...n, hasChildren: parentIds.has(n.id) }));
  }

  async getNodeById(id: string): Promise<SpaceNode | null> {
    const n = this.nodes.get(id);
    if (!n) return null;
    const hasChildren = Array.from(this.nodes.values()).some((c) => c.parentId === id);
    const doc = n.docId ? this.docs.get(n.docId) : undefined;
    const asset = n.assetId ? this.assets.get(n.assetId) : undefined;
    return {
      ...n,
      hasChildren,
      contentFormat: doc?.contentFormat,
      assetMimeType: asset?.mimeType,
      assetSizeBytes: asset?.sizeBytes
    };
  }

  async getNodeByDocId(docId: string): Promise<SpaceNode | null> {
    const n = Array.from(this.nodes.values()).find((x) => x.docId === docId);
    return n ? this.getNodeById(n.id) : null;
  }

  async getNodeByAssetId(assetId: string): Promise<SpaceNode | null> {
    const n = Array.from(this.nodes.values()).find((x) => x.assetId === assetId);
    return n ? this.getNodeById(n.id) : null;
  }

  async resolvePathInSpace(
    spaceId: string,
    spaceSlug: string,
    segments: string[]
  ): Promise<ResolvedNodePath | null> {
    const list = await this.listNodesBySpace(spaceId);
    let parentId: string | null = null;
    const ancestors: SpaceNode[] = [];
    let current: SpaceNode | undefined;
    for (const seg of segments) {
      current = list.find((n) => (n.parentId ?? null) === parentId && n.name === seg);
      if (!current) return null;
      ancestors.push(current);
      parentId = current.id;
    }
    if (!current) return null;
    return { node: current, ancestors: ancestors.slice(0, -1), path: `/${spaceSlug}/${segments.join("/")}` };
  }

  async createNode(input: CreateNodeInput, userId?: string): Promise<SpaceNode> {
    const parentId = input.parentId ?? null;
    if (parentId) {
      const parent = this.nodes.get(parentId);
      if (!parent || parent.spaceId !== input.spaceId) {
        throw Object.assign(new Error("Parent not found"), { statusCode: 404 });
      }
      if (parent.kind === "asset") {
        throw Object.assign(new Error("Asset cannot have children"), { statusCode: 400 });
      }
    }

    const name = input.name ? normalizeNodeName(input.name) : normalizeNodeName(input.title) || "item";
    const dup = Array.from(this.nodes.values()).some(
      (n) => n.spaceId === input.spaceId && (n.parentId ?? null) === parentId && n.name === name
    );
    if (dup) throw Object.assign(new Error("Duplicate name"), { statusCode: 409 });

    const now = new Date().toISOString();
    let docId: string | undefined;
    if (input.kind === "doc") {
      const contentFormat: DocumentContentFormat = input.contentFormat ?? "markdown";
      const doc: SpaceDocument = {
        id: randomUUID(),
        spaceId: input.spaceId,
        authorId: userId,
        title: input.title,
        contentFormat,
        content: input.content ?? "",
        richContent: contentFormat === "lexical" ? input.richContent : undefined,
        richSchemaVersion: contentFormat === "lexical" ? (input.richSchemaVersion ?? 1) : undefined,
        excerpt: input.excerpt ?? undefined,
        coverImageUrl: input.coverImageUrl ?? undefined,
        tags: input.tags ?? [],
        viewCount: 0,
        publishedAt: now,
        createdAt: now,
        updatedAt: now
      };
      this.docs.set(doc.id, doc);
      docId = doc.id;
    }

    const node: SpaceNode = {
      id: randomUUID(),
      spaceId: input.spaceId,
      parentId,
      kind: input.kind,
      name,
      title: input.title,
      icon: input.icon ?? undefined,
      position: input.position ?? (this.nodes.size + 1) * 1000,
      docId,
      assetId: input.assetId,
      createdBy: userId,
      createdAt: now,
      updatedAt: now
    };
    this.nodes.set(node.id, node);
    const idx = this.buildAllPathIndex();
    const createdPath = idx.nodeIdToPath.get(node.id);
    if (createdPath) {
      for (const edge of this.linkEdges) {
        if (edge.targetNodeId === null && edge.targetPath === createdPath) {
          edge.targetNodeId = node.id;
        }
      }
      if (node.kind === "doc" && node.docId) {
        this.syncDocLinks(
          node.docId,
          createdPath,
          input.content ?? "",
          input.contentFormat === "lexical" ? input.richContent : undefined
        );
      }
    }
    return (await this.getNodeById(node.id))!;
  }

  async updateNode(id: string, input: UpdateNodeInput): Promise<SpaceNode | null> {
    const existing = this.nodes.get(id);
    if (!existing) return null;
    const targetSpaceId = input.spaceId ?? existing.spaceId;
    const movingSpace = targetSpaceId !== existing.spaceId;
    const targetParentId = input.parentId === undefined ? (movingSpace ? null : existing.parentId) : input.parentId;
    const targetName = input.name !== undefined ? normalizeNodeName(input.name) : existing.name;
    if (input.name !== undefined && !targetName) {
      throw Object.assign(new Error("Invalid node name"), { statusCode: 400 });
    }
    if (input.name !== undefined && (targetName !== existing.name || movingSpace || targetParentId !== existing.parentId)) {
      const dup = Array.from(this.nodes.values()).some(
        (n) =>
          n.id !== id &&
          n.spaceId === targetSpaceId &&
          (n.parentId ?? null) === targetParentId &&
          n.name === targetName
      );
      if (dup) {
        throw Object.assign(new Error(`Node name already exists in parent: ${targetName}`), { statusCode: 409 });
      }
    }
    const pathChanging = movingSpace || targetParentId !== existing.parentId || targetName !== existing.name;

    const oldIdx = this.buildAllPathIndex();
    const movedNodeIds: string[] = [];
    const movedDocIds: string[] = [];
    if (pathChanging) {
      const stack = [id];
      while (stack.length > 0) {
        const curId = stack.pop()!;
        const cur = this.nodes.get(curId);
        if (!cur) continue;
        movedNodeIds.push(curId);
        if (cur.docId) movedDocIds.push(cur.docId);
        for (const child of this.nodes.values()) {
          if (child.parentId === curId) stack.push(child.id);
        }
      }
    }

    if (movingSpace) {
      const stack = [id];
      while (stack.length > 0) {
        const curId = stack.pop()!;
        const cur = this.nodes.get(curId);
        if (!cur) continue;
        this.nodes.set(curId, { ...cur, spaceId: targetSpaceId });
        if (cur.docId) {
          const doc = this.docs.get(cur.docId);
          if (doc) this.docs.set(doc.id, { ...doc, spaceId: targetSpaceId });
        }
        if (cur.assetId) {
          const asset = this.assets.get(cur.assetId);
          if (asset) this.assets.set(asset.id, { ...asset, spaceId: targetSpaceId });
        }
        for (const child of this.nodes.values()) {
          if (child.parentId === curId) stack.push(child.id);
        }
      }
    }

    const updated: SpaceNode = {
      ...existing,
      spaceId: targetSpaceId,
      parentId: targetParentId,
      name: targetName,
      title: input.title ?? existing.title,
      position: input.position ?? existing.position,
      updatedAt: new Date().toISOString()
    };
    this.nodes.set(id, updated);

    if (pathChanging) {
      const newIdx = this.buildAllPathIndex();
      const movedPathMap = new Map<string, string>();
      for (const nid of movedNodeIds) {
        const oldP = oldIdx.nodeIdToPath.get(nid);
        const newP = newIdx.nodeIdToPath.get(nid);
        if (oldP && newP && oldP !== newP) movedPathMap.set(oldP, newP);
      }

      if (movedPathMap.size > 0) {
        const affectedDocIds = new Set<string>(movedDocIds);
        for (const edge of this.linkEdges) {
          if (
            (edge.targetNodeId && movedNodeIds.includes(edge.targetNodeId)) ||
            movedPathMap.has(edge.targetPath)
          ) {
            affectedDocIds.add(edge.sourceDocId);
          }
        }

        const resolveMovedTargetPath = (p: string) => {
          const exact = movedPathMap.get(p);
          if (exact) return exact;
          for (const [op, np] of movedPathMap.entries()) {
            if (p.startsWith(`${op}/`)) return `${np}${p.slice(op.length)}`;
          }
          return p;
        };

        for (const docId of affectedDocIds) {
          const doc = this.docs.get(docId);
          if (!doc) continue;
          const oldNid = oldIdx.docIdToNodeId.get(docId);
          const newNid = newIdx.docIdToNodeId.get(docId);
          const newDocPath = newNid ? newIdx.nodeIdToPath.get(newNid) : undefined;
          if (!newDocPath) continue;
          const oldDocPath = (oldNid ? oldIdx.nodeIdToPath.get(oldNid) : undefined) ?? newDocPath;

          const ctx = { oldDocPath, newDocPath, resolveMovedTargetPath };
          const mdRes = rewriteMarkdownInternalLinks(doc.content, ctx);
          const richRes = rewriteLexicalInternalLinks(doc.richContent, ctx);

          if (mdRes.changed || richRes.changed) {
            this.docs.set(docId, {
              ...doc,
              content: mdRes.content,
              ...(richRes.changed ? { richContent: richRes.richContent } : {})
              // preserve updatedAt intentionally
            });
          }
          this.syncDocLinks(
            docId,
            newDocPath,
            mdRes.content,
            richRes.changed ? richRes.richContent : doc.richContent
          );
        }
      }
    }

    return this.getNodeById(id);
  }

  async replaceNodeAsset(
    id: string,
    input: { assetId: string; title?: string }
  ): Promise<ReplaceNodeAssetResult | null> {
    const existing = this.nodes.get(id);
    if (!existing) return null;
    if (existing.kind !== "asset") {
      throw Object.assign(new Error("Target path exists and is not an asset"), { statusCode: 409 });
    }

    const deletedObjectKeys: string[] = [];
    if (existing.assetId && existing.assetId !== input.assetId) {
      const oldAsset = this.assets.get(existing.assetId);
      if (oldAsset) {
        deletedObjectKeys.push(oldAsset.objectKey);
        this.assets.delete(existing.assetId);
      }
    }

    const nextTitle = input.title !== undefined && input.title.trim() ? input.title.trim() : existing.title;
    const updated: SpaceNode = {
      ...existing,
      assetId: input.assetId,
      title: nextTitle,
      updatedAt: new Date().toISOString()
    };
    this.nodes.set(id, updated);
    return { node: (await this.getNodeById(id))!, deletedObjectKeys };
  }

  async deleteNode(id: string, options: { recursive?: boolean } = {}): Promise<DeleteNodeResult> {
    const existing = this.nodes.get(id);
    if (!existing) return { deleted: false, deletedObjectKeys: [] };

    const subtree: SpaceNode[] = [];
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const node = this.nodes.get(cur);
      if (!node) continue;
      subtree.push(node);
      for (const child of this.nodes.values()) {
        if (child.parentId === cur) stack.push(child.id);
      }
    }

    if (subtree.length > 1 && !options.recursive) {
      throw Object.assign(new Error("Node has children"), { statusCode: 409 });
    }

    const deletedObjectKeys: string[] = [];
    for (const node of subtree) {
      this.nodes.delete(node.id);
      for (let i = this.linkEdges.length - 1; i >= 0; i--) {
        if (this.linkEdges[i].targetNodeId === node.id) {
          this.linkEdges[i].targetNodeId = null;
        }
        if (node.docId && this.linkEdges[i].sourceDocId === node.docId) {
          this.linkEdges.splice(i, 1);
        }
      }
      if (node.docId) this.docs.delete(node.docId);
      if (node.assetId) {
        const asset = this.assets.get(node.assetId);
        if (asset) {
          deletedObjectKeys.push(asset.objectKey);
          this.assets.delete(node.assetId);
        }
      }
    }

    return { deleted: true, deletedObjectKeys };
  }

  async getDocumentById(id: string, viewer?: CurrentUser): Promise<SpaceDocument | null> {
    const doc = this.docs.get(id);
    if (!doc) return null;
    const space = this.spaces.get(doc.spaceId);
    const node = Array.from(this.nodes.values()).find((n) => n.docId === id);
    let path: string | undefined;
    if (space && node) {
      const all = await this.listNodesBySpace(space.id);
      path = buildNodePathMap(space.slug, all).get(node.id);
    }
    const links = await this.getDocumentLinksSummary(id, node?.id, viewer);
    return {
      ...doc,
      spaceSlug: space?.slug,
      spaceName: space?.name,
      spaceVisibility: space?.visibility,
      nodeId: node?.id,
      path,
      links
    };
  }

  async updateDocument(
    id: string,
    input: UpdateDocumentInput,
    viewer?: CurrentUser
  ): Promise<SpaceDocument | null> {
    const existing = this.docs.get(id);
    if (!existing) return null;
    let contentFormat = input.contentFormat ?? existing.contentFormat;
    let richContent = input.richContent === undefined ? existing.richContent : input.richContent;
    let richSchemaVersion =
      input.richSchemaVersion === undefined ? existing.richSchemaVersion : (input.richSchemaVersion ?? undefined);

    if (input.contentFormat === "markdown") {
      contentFormat = "markdown";
      richContent = undefined;
      richSchemaVersion = undefined;
    }

    const updated: SpaceDocument = {
      ...existing,
      title: input.title ?? existing.title,
      contentFormat,
      content: input.content ?? existing.content,
      richContent,
      richSchemaVersion,
      excerpt: input.excerpt === undefined ? existing.excerpt : (input.excerpt ?? undefined),
      tags: input.tags ?? existing.tags,
      publishedAt: existing.publishedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.docs.set(id, updated);
    const idx = this.buildAllPathIndex();
    const nid = idx.docIdToNodeId.get(id);
    const docPath = nid ? idx.nodeIdToPath.get(nid) : undefined;
    this.syncDocLinks(
      id,
      docPath,
      updated.content,
      updated.contentFormat === "lexical" ? updated.richContent : undefined
    );
    return this.getDocumentById(id, viewer);
  }

  async listPublicDocuments(options: ListPublicDocumentsOptions = {}): Promise<PublicDocumentSummary[]> {
    const results: PublicDocumentSummary[] = [];
    for (const doc of this.docs.values()) {
      const space = this.spaces.get(doc.spaceId);
      if (!space || space.visibility !== "public") continue;
      if (options.spaceSlug && space.slug !== options.spaceSlug) continue;
      if (options.tag && !doc.tags.includes(options.tag)) continue;
      const full = await this.getDocumentById(doc.id);
      if (!full) continue;
      const { content: _c, richContent: _r, assets: _a, links: _l, ...summary } = full;
      results.push(summary);
    }
    if (options.sort === "view_count") {
      results.sort((a, b) => b.viewCount - a.viewCount);
    } else {
      results.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    }
    return results;
  }

  async listPublicCalendarByMonth(): Promise<DocumentCalendarMonthIndex> {
    return { index: {} };
  }

  async searchDocuments(options: SearchDocumentsInSpacesOptions): Promise<FsSearchHit[]> {
    const limit = options.limit ?? 20;
    const activeScopes = options.scopes.filter((s) => s.nodeMetaByDocId.size > 0);
    const spaceIds = new Set(activeScopes.map((s) => s.space.id));
    const candidates = Array.from(this.docs.values())
      .filter((d) => {
        if (!spaceIds.has(d.spaceId)) return false;
        if (options.tag && !d.tags.includes(options.tag)) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((d) => ({
        id: d.id,
        spaceId: d.spaceId,
        title: d.title,
        excerpt: d.excerpt,
        content: d.content,
        tags: d.tags,
        updatedAt: d.updatedAt
      }));

    return rankSearchCandidates(
      candidates,
      activeScopes,
      tokenizeSearchQuery(options.q),
      options.q,
      limit
    );
  }

  async createAsset(input: CreateAssetRecordInput): Promise<SpaceAsset> {
    const id = randomUUID();
    const asset: SpaceAsset = {
      id,
      spaceId: input.spaceId ?? undefined,
      storageDriver: input.storageDriver,
      bucket: input.bucket,
      objectKey: input.objectKey,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256 ?? undefined,
      width: input.width ?? undefined,
      height: input.height ?? undefined,
      url: buildAssetRawUrl(id),
      createdBy: input.createdBy ?? undefined,
      createdAt: new Date().toISOString()
    };
    this.assets.set(id, asset);
    return asset;
  }

  async findReusableLibraryAssetBySha256(spaceId: string, sha256: string): Promise<SpaceAsset | null> {
    const mountedAssetIds = new Set(
      Array.from(this.nodes.values())
        .map((n) => n.assetId)
        .filter((id): id is string => Boolean(id))
    );
    for (const a of this.assets.values()) {
      if (a.spaceId === spaceId && a.sha256 === sha256 && !mountedAssetIds.has(a.id)) {
        return a;
      }
    }
    return null;
  }

  async listOrphanLibraryAssets(spaceId: string): Promise<SpaceAsset[]> {
    const mountedAssetIds = new Set(
      Array.from(this.nodes.values())
        .map((n) => n.assetId)
        .filter((id): id is string => Boolean(id))
    );
    const sp = this.spaces.get(spaceId);
    const protectedIds = new Set<string>(
      extractReferencedAssetIds({ coverImageUrl: sp?.coverImageUrl })
    );
    for (const d of this.docs.values()) {
      if (d.spaceId !== spaceId) continue;
      for (const id of extractReferencedAssetIds({
        content: d.content,
        coverImageUrl: d.coverImageUrl,
        richContent: d.richContent
      })) {
        protectedIds.add(id);
      }
    }

    return Array.from(this.assets.values()).filter(
      (a) => a.spaceId === spaceId && !mountedAssetIds.has(a.id) && !protectedIds.has(a.id.toLowerCase())
    );
  }

  async getAssetById(id: string): Promise<SpaceAsset | null> {
    return this.assets.get(id) ?? null;
  }

  async listAssetsBySpace(spaceId: string): Promise<SpaceAsset[]> {
    return Array.from(this.assets.values()).filter((a) => a.spaceId === spaceId);
  }

  async listAssetsByDocument(): Promise<SpaceAsset[]> {
    return [];
  }

  async deleteAsset(id: string): Promise<SpaceAsset | null> {
    const existing = this.assets.get(id);
    if (!existing) return null;
    this.assets.delete(id);
    return existing;
  }

  async getDocumentLinksSummary(
    docId: string,
    nodeId: string | undefined,
    viewer?: CurrentUser
  ): Promise<DocumentLinksSummary> {
    const idx = this.buildAllPathIndex();
    const outbound: DocumentLinkItem[] = [];
    for (const edge of this.linkEdges) {
      if (edge.sourceDocId !== docId) continue;
      if (edge.targetNodeId) {
        const tNode = this.nodes.get(edge.targetNodeId);
        const tSpace = tNode ? this.spaces.get(tNode.spaceId) : undefined;
        if (!tNode || !tSpace || !canReadSpace(tSpace, viewer)) continue;
        outbound.push({
          nodeId: tNode.id,
          docId: tNode.docId,
          title: tNode.title,
          path: idx.nodeIdToPath.get(tNode.id) ?? edge.targetPath,
          spaceSlug: tSpace.slug,
          spaceName: tSpace.name,
          spaceVisibility: tSpace.visibility,
          kind: tNode.kind
        });
      } else {
        const slug = edge.targetPath.split("/").filter(Boolean)[0];
        const tSpace = slug ? Array.from(this.spaces.values()).find((s) => s.slug === slug) : undefined;
        if (!tSpace || !canReadSpace(tSpace, viewer)) continue;
        const segs = edge.targetPath.split("/").filter(Boolean);
        outbound.push({
          title: segs[segs.length - 1] ?? edge.targetPath,
          path: edge.targetPath,
          spaceSlug: tSpace.slug,
          spaceName: tSpace.name,
          spaceVisibility: tSpace.visibility,
          kind: "doc",
          broken: true
        });
      }
    }

    const backlinks: DocumentLinkItem[] = [];
    if (nodeId) {
      for (const edge of this.linkEdges) {
        if (edge.targetNodeId !== nodeId || edge.sourceDocId === docId) continue;
        const sDoc = this.docs.get(edge.sourceDocId);
        const sSpace = sDoc ? this.spaces.get(sDoc.spaceId) : undefined;
        const sNid = idx.docIdToNodeId.get(edge.sourceDocId);
        const sNode = sNid ? this.nodes.get(sNid) : undefined;
        const sPath = sNid ? idx.nodeIdToPath.get(sNid) : undefined;
        if (!sDoc || !sSpace || !sNode || !sPath || !canReadSpace(sSpace, viewer)) continue;
        backlinks.push({
          nodeId: sNode.id,
          docId: sDoc.id,
          title: sDoc.title,
          path: sPath,
          spaceSlug: sSpace.slug,
          spaceName: sSpace.name,
          spaceVisibility: sSpace.visibility,
          kind: sNode.kind
        });
      }
    }

    return { outbound, backlinks };
  }

  async findBrokenLinksInSpace(spaceId: string, prefix?: string): Promise<FsBrokenLinkEntry[]> {
    const idx = this.buildAllPathIndex();
    const out: FsBrokenLinkEntry[] = [];
    for (const edge of this.linkEdges) {
      if (edge.targetNodeId !== null) continue;
      const doc = this.docs.get(edge.sourceDocId);
      if (!doc || doc.spaceId !== spaceId) continue;
      const nid = idx.docIdToNodeId.get(doc.id);
      const srcPath = nid ? idx.nodeIdToPath.get(nid) : undefined;
      if (!srcPath) continue;
      if (prefix && srcPath !== prefix && !srcPath.startsWith(`${prefix}/`)) continue;
      out.push({ sourcePath: srcPath, sourceTitle: doc.title, targetPath: edge.targetPath });
    }
    return out;
  }

  async findPrivateOutboundWarnings(docIds: string[]): Promise<string[]> {
    const warnings: string[] = [];
    for (const edge of this.linkEdges) {
      if (!docIds.includes(edge.sourceDocId) || !edge.targetNodeId) continue;
      const tNode = this.nodes.get(edge.targetNodeId);
      const tSpace = tNode ? this.spaces.get(tNode.spaceId) : undefined;
      const sDoc = this.docs.get(edge.sourceDocId);
      if (tSpace?.visibility === "private" && sDoc) {
        warnings.push(`文档「${sDoc.title}」包含指向私有空间的链接：${edge.targetPath}`);
      }
    }
    return warnings;
  }
}

const ownerUser: CurrentUser = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "owner@example.com",
  name: "Owner",
  role: "admin"
};

const otherUser: CurrentUser = {
  id: "22222222-2222-2222-2222-222222222222",
  email: "other@example.com",
  name: "Other",
  role: "user"
};

async function createTestApp(store: InMemorySpaceStore) {
  const app = Fastify();
  app.setErrorHandler(apiErrorHandler);
  await app.register(multipart);

  const resolveUser = (authHeader?: string): CurrentUser | undefined => {
    if (authHeader === "Bearer owner") return ownerUser;
    if (authHeader === "Bearer other") return otherUser;
    return undefined;
  };

  app.decorate("authenticate", async (request, reply) => {
    const user = resolveUser(request.headers.authorization);
    if (!user) {
      return sendApiError(reply, 401, "unauthorized", "Unauthorized");
    }
    request.currentUser = user;
  });

  app.decorate("optionalAuthenticate", async (request) => {
    request.currentUser = resolveUser(request.headers.authorization);
  });

  app.decorate("storage", {
    async putFile(input) {
      const chunks: Buffer[] = [];
      for await (const chunk of input.stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const buf = Buffer.concat(chunks);
      const key = `${input.prefix ?? "spaces"}/${randomUUID()}-${input.filename}`;
      store.blobs.set(key, buf);
      const dims = parseImageDimensions(buf);
      return {
        driver: "local" as const,
        bucket: "local",
        key,
        url: `/uploads/${key}`,
        sizeBytes: buf.length,
        sha256: createHash("sha256").update(buf).digest("hex"),
        ...(dims ? { width: dims.width, height: dims.height } : {})
      };
    },
    async getFileStream(key) {
      const buf = store.blobs.get(key);
      if (!buf) return null;
      return { stream: Readable.from(buf), sizeBytes: buf.length };
    },
    async deleteFile(key) {
      store.blobs.delete(key);
    },
    async check() {
      return { ok: true as const, driver: "local" as const };
    }
  });

  const repos = { spaces: store, nodes: store, documents: store, assets: store, links: store };
  await app.register(createSpaceRoutes(() => repos), { prefix: "/api/spaces" });
  await app.register(createNodeRoutes(() => repos), { prefix: "/api/nodes" });
  await app.register(createDocumentRoutes(() => repos), { prefix: "/api/documents" });
  await app.register(createAssetRoutes(() => repos), { prefix: "/api/assets" });
  await app.register(createFsRoutes(() => repos), { prefix: "/api/fs" });
  await app.register(createPublicRoutes(() => store), { prefix: "/api/public" });

  return app;
}

test("spaces visibility isolation, feishu doc-under-doc tree, and public aggregation", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  // 1. Create public and private spaces
  const pubRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "public-docs", name: "Public Docs", visibility: "public" }
  });
  assert.equal(pubRes.statusCode, 201);
  const pubSpace = pubRes.json().space as Space;

  const privRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "secret-docs", name: "Secret Docs", visibility: "private" }
  });
  assert.equal(privRes.statusCode, 201);
  const privSpace = privRes.json().space as Space;

  // Anonymous only sees public space
  const anonSpaces = await app.inject({ method: "GET", url: "/api/spaces" });
  assert.equal(anonSpaces.statusCode, 200);
  assert.deepEqual(
    anonSpaces.json().spaces.map((s: Space) => s.slug),
    ["public-docs"]
  );

  // Anonymous cannot access private space tree
  const anonPrivTree = await app.inject({ method: "GET", url: "/api/spaces/secret-docs/tree" });
  assert.equal(anonPrivTree.statusCode, 404);

  // Other user cannot modify owner's space
  const forbiddenPatch = await app.inject({
    method: "PATCH",
    url: `/api/spaces/${privSpace.id}`,
    headers: { authorization: "Bearer other" },
    payload: { visibility: "public" }
  });
  assert.equal(forbiddenPatch.statusCode, 403);

  // 2. Feishu-style: create parent doc, then create child doc directly under parent doc
  const parentDocRes = await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: {
      spaceId: pubSpace.id,
      kind: "doc",
      name: "api-guide",
      title: "接口文档编写规范",
      content: "# Guide"
    }
  });
  assert.equal(parentDocRes.statusCode, 201);
  const parentNode = parentDocRes.json().node as SpaceNode;

  const childDocRes = await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: {
      spaceId: pubSpace.id,
      parentId: parentNode.id,
      kind: "doc",
      name: "template",
      title: "接口文档模板",
      content: "# Template"
    }
  });
  assert.equal(childDocRes.statusCode, 201);

  // Also create a doc in private space -> must NOT appear in /api/public/documents
  await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: {
      spaceId: privSpace.id,
      kind: "doc",
      name: "internal-plan",
      title: "内部计划"
    }
  });

  // Anonymous tree sees all docs in public space
  const anonTreeRes = await app.inject({ method: "GET", url: "/api/spaces/public-docs/tree" });
  assert.equal(anonTreeRes.statusCode, 200);
  const anonTree = anonTreeRes.json().tree;
  assert.equal(anonTree.length, 1);
  assert.equal(anonTree[0].path, "/public-docs/api-guide");
  assert.deepEqual(
    anonTree[0].children.map((c: { name: string }) => c.name),
    ["template"]
  );

  // Public aggregation only includes public space docs
  const publicDocsRes = await app.inject({ method: "GET", url: "/api/public/documents" });
  assert.equal(publicDocsRes.statusCode, 200);
  const pubDocs = publicDocsRes.json().documents as PublicDocumentSummary[];
  assert.equal(pubDocs.length, 2);
  assert.ok(pubDocs.every((d) => d.spaceSlug === "public-docs"));
  assert.ok(pubDocs.some((d) => d.path === "/public-docs/api-guide/template"));

  await app.close();
});

test("Lexical rich content persistence and Markdown round-trip clearing", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  const spaceRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "wiki", name: "Wiki", visibility: "public" }
  });
  const space = spaceRes.json().space as Space;

  const nodeRes = await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: {
      spaceId: space.id,
      kind: "doc",
      name: "rich-note",
      title: "Rich Note",
      contentFormat: "lexical",
      content: "Fallback markdown",
      richContent: { root: { type: "root", children: [] } },
      richSchemaVersion: 1
    }
  });
  assert.equal(nodeRes.statusCode, 201);
  const docId = nodeRes.json().node.docId as string;

  const getLexical = await app.inject({ method: "GET", url: `/api/documents/${docId}` });
  assert.equal(getLexical.statusCode, 200);
  assert.equal(getLexical.json().document.contentFormat, "lexical");
  assert.deepEqual(getLexical.json().document.richContent, { root: { type: "root", children: [] } });

  // Switch back to markdown via PATCH -> richContent must be cleared
  const patchMd = await app.inject({
    method: "PATCH",
    url: `/api/documents/${docId}`,
    headers: { authorization: "Bearer owner" },
    payload: { contentFormat: "markdown", content: "# Updated Markdown" }
  });
  assert.equal(patchMd.statusCode, 200);
  assert.equal(patchMd.json().document.contentFormat, "markdown");
  assert.equal(patchMd.json().document.richContent, undefined);
  assert.equal(patchMd.json().document.content, "# Updated Markdown");

  await app.close();
});

test("Private space asset access control via /api/assets/:id/raw", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  const spaceRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "vault", name: "Vault", visibility: "private" }
  });
  const space = spaceRes.json().space as Space;

  const boundary = "----BlogusTestBoundary";
  const payload =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="secret.png"\r\n` +
    `Content-Type: image/png\r\n\r\n` +
    `PNGDATA\r\n` +
    `--${boundary}--\r\n`;

  const uploadRes = await app.inject({
    method: "POST",
    url: `/api/assets?spaceId=${space.id}&attachToTree=true`,
    headers: {
      authorization: "Bearer owner",
      "content-type": `multipart/form-data; boundary=${boundary}`
    },
    payload
  });
  assert.equal(uploadRes.statusCode, 201);
  const asset = uploadRes.json().asset as SpaceAsset;
  assert.equal(asset.url, `/api/assets/${asset.id}/raw`);

  // Anonymous blocked
  const anonRaw = await app.inject({ method: "GET", url: asset.url });
  assert.equal(anonRaw.statusCode, 404);

  // Owner allowed with private cache control
  const ownerRaw = await app.inject({
    method: "GET",
    url: asset.url,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(ownerRaw.statusCode, 200);
  assert.equal(ownerRaw.headers["cache-control"], "private, no-store");
  assert.equal(ownerRaw.body, "PNGDATA");

  // Non-ASCII filename (e.g. Chinese .md) must not throw ERR_INVALID_CHAR in Content-Disposition
  const mdPayload =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="测试文档.md"\r\n` +
    `Content-Type: text/markdown\r\n\r\n` +
    `# 中文标题\r\n` +
    `--${boundary}--\r\n`;
  const mdUploadRes = await app.inject({
    method: "POST",
    url: `/api/assets?spaceId=${space.id}&attachToTree=true`,
    headers: {
      authorization: "Bearer owner",
      "content-type": `multipart/form-data; boundary=${boundary}`
    },
    payload: mdPayload
  });
  assert.equal(mdUploadRes.statusCode, 201);
  const mdAsset = mdUploadRes.json().asset as SpaceAsset;
  const mdRaw = await app.inject({
    method: "GET",
    url: mdAsset.url,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(mdRaw.statusCode, 200);
  assert.equal(mdRaw.headers["content-type"], "text/markdown; charset=utf-8");
  assert.match(String(mdRaw.headers["content-disposition"]), /filename\*=UTF-8''/);
  assert.equal(mdRaw.body, "# 中文标题");

  // List assets in private space: anonymous blocked, owner gets all or image-only
  const anonList = await app.inject({ method: "GET", url: `/api/assets?spaceId=${space.id}` });
  assert.equal(anonList.statusCode, 404);

  const ownerListAll = await app.inject({
    method: "GET",
    url: `/api/assets?spaceId=${space.id}`,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(ownerListAll.statusCode, 200);
  assert.equal((ownerListAll.json().assets as SpaceAsset[]).length, 2);

  const ownerListImages = await app.inject({
    method: "GET",
    url: `/api/assets?spaceId=${space.id}&kind=image`,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(ownerListImages.statusCode, 200);
  const imageAssets = ownerListImages.json().assets as SpaceAsset[];
  assert.equal(imageAssets.length, 1);
  assert.equal(imageAssets[0].filename, "secret.png");

  await app.close();
});

test("FS API supports mkdir -p, write, ls, tree, read, move across spaces, and rm -r", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "eng", name: "Engineering", visibility: "private" }
  });
  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "pub", name: "Public", visibility: "public" }
  });

  // write with parents=true creates missing folders and doc
  const writeRes = await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/eng/backend/api/auth.md",
      title: "Auth Design",
      content: "# Auth",
      parents: true
    }
  });
  assert.equal(writeRes.statusCode, 201);
  assert.equal(writeRes.json().path, "/eng/backend/api/auth.md");

  // read doc
  const readRes = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/eng/backend/api/auth.md",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(readRes.statusCode, 200);
  assert.equal(readRes.json().document.content, "# Auth");

  // move doc across space /eng/backend/api/auth.md -> /pub/auth-spec.md
  const moveRes = await app.inject({
    method: "POST",
    url: "/api/fs/move",
    headers: { authorization: "Bearer owner" },
    payload: { src: "/eng/backend/api/auth.md", dst: "/pub/auth-spec.md" }
  });
  assert.equal(moveRes.statusCode, 200);
  assert.equal(moveRes.json().path, "/pub/auth-spec.md");

  // Non-recursive rm of non-empty folder fails with 409
  const rmFail = await app.inject({
    method: "DELETE",
    url: "/api/fs/rm?path=/eng/backend",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(rmFail.statusCode, 409);

  // Recursive rm succeeds
  const rmOk = await app.inject({
    method: "DELETE",
    url: "/api/fs/rm?path=/eng/backend&recursive=true",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(rmOk.statusCode, 200);
  assert.equal(rmOk.json().ok, true);

  await app.close();
});

test("PATCH /api/nodes/:id migrates a subtree across spaces and updates visibility", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  const privRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "drafts", name: "Drafts", visibility: "private" }
  });
  const privSpace = privRes.json().space as Space;

  const pubRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });
  const pubSpace = pubRes.json().space as Space;

  const folderRes = await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: { spaceId: privSpace.id, kind: "folder", name: "notes", title: "Notes" }
  });
  const folder = folderRes.json().node as SpaceNode;

  await app.inject({
    method: "POST",
    url: "/api/nodes",
    headers: { authorization: "Bearer owner" },
    payload: { spaceId: privSpace.id, parentId: folder.id, kind: "doc", name: "hello", title: "Hello", content: "Hi" }
  });

  // Before migration: public documents list is empty
  const beforePub = await app.inject({ method: "GET", url: "/api/public/documents" });
  assert.equal(beforePub.json().documents.length, 0);

  // Other user cannot migrate
  const forbidden = await app.inject({
    method: "PATCH",
    url: `/api/nodes/${folder.id}`,
    headers: { authorization: "Bearer other" },
    payload: { spaceId: pubSpace.id, parentId: null }
  });
  assert.equal(forbidden.statusCode, 403);

  // Owner migrates folder subtree from private space to public space root
  const migrateRes = await app.inject({
    method: "PATCH",
    url: `/api/nodes/${folder.id}`,
    headers: { authorization: "Bearer owner" },
    payload: { spaceId: pubSpace.id, parentId: null }
  });
  assert.equal(migrateRes.statusCode, 200);
  assert.equal(migrateRes.json().node.spaceId, pubSpace.id);

  // After migration: child doc becomes publicly visible under /blog/notes/hello
  const afterPub = await app.inject({ method: "GET", url: "/api/public/documents" });
  const docs = afterPub.json().documents as PublicDocumentSummary[];
  assert.equal(docs.length, 1);
  assert.equal(docs[0].path, "/blog/notes/hello");

  await app.close();
});

test("internal links survive subtree move/cross-space migration, auto-bind dangling targets, and respect space visibility", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "topics", name: "话题库", visibility: "private" }
  });
  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "公开博客", visibility: "public" }
  });

  // 1. 先创建索引，包含一条已存在目标（待创建悬空）链接
  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/index",
      title: "总索引",
      content: "- [降本与增效](/topics/w49/cost-cut/拆解)\n- [未创建词条](/topics/inbox/todo)"
    }
  });

  // 此时两条均为 broken
  const brokenBefore = await app.inject({
    method: "GET",
    url: "/api/fs/links?path=/topics&check=true",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(brokenBefore.statusCode, 200);
  assert.equal(brokenBefore.json().broken.length, 2);

  // 2. 创建话题目录与兄弟文档（原文 使用相对路径 `./拆解` 引用同目录文档，并引用另一私有笔记）
  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/secret-ref",
      title: "内部参考",
      content: "私有背景材料",
      parents: true
    }
  });
  const writeBreakdown = await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/w49/cost-cut/拆解",
      title: "拆解 · 降本与增效",
      content: "核心论点，参考 [内部参考](../../secret-ref)",
      parents: true
    }
  });
  const breakdownNode = writeBreakdown.json().node as SpaceNode;

  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/w49/cost-cut/原文",
      title: "原文 · 降本与增效",
      content: "正文，见 [拆解](./拆解)",
      parents: true
    }
  });

  // 悬空链接 `/topics/w49/cost-cut/拆解` 已自动吸附，仅剩 `/topics/inbox/todo` 1 条断链
  const brokenMid = await app.inject({
    method: "GET",
    url: "/api/fs/links?path=/topics&check=true",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(brokenMid.json().broken.length, 1);
  assert.equal(brokenMid.json().broken[0].targetPath, "/topics/inbox/todo");

  // 3. 将整个话题目录 `/topics/w49/cost-cut` 先在空间内移到分类 `/topics/职场/cost-cut`，再跨空间迁入公开 `/blog/cost-cut`
  await app.inject({
    method: "POST",
    url: "/api/fs/mkdir",
    headers: { authorization: "Bearer owner" },
    payload: { path: "/topics/职场", title: "职场" }
  });

  const indexBeforeMove = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/topics/index",
    headers: { authorization: "Bearer owner" }
  });
  const indexOriginalUpdatedAt = indexBeforeMove.json().document.updatedAt as string;

  const moveInSpace = await app.inject({
    method: "POST",
    url: "/api/fs/move",
    headers: { authorization: "Bearer owner" },
    payload: { src: "/topics/w49/cost-cut", dst: "/topics/职场" }
  });
  assert.equal(moveInSpace.statusCode, 200);

  // 验证 `/topics/index` 内的链接已自动重写为 `/topics/职场/cost-cut/拆解`，且未篡改 updatedAt
  const indexAfterFirstMove = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/topics/index",
    headers: { authorization: "Bearer owner" }
  });
  assert.match(indexAfterFirstMove.json().document.content, /\/topics\/职场\/cost-cut\/拆解/);
  assert.equal(indexAfterFirstMove.json().document.updatedAt, indexOriginalUpdatedAt);

  // 跨空间发布到公开 `/blog`：应自动重写链接并返回私有外链提醒 warnings
  const moveToPublic = await app.inject({
    method: "POST",
    url: "/api/fs/move",
    headers: { authorization: "Bearer owner" },
    payload: { src: "/topics/职场/cost-cut", dst: "/blog" }
  });
  assert.equal(moveToPublic.statusCode, 200);
  assert.ok(Array.isArray(moveToPublic.json().warnings));
  assert.equal(moveToPublic.json().warnings.length, 1);

  // 验证：1) 私有 `/topics/index` 自动指向 `/blog/cost-cut/拆解`；2) 兄弟相对路径 `./拆解` 保持原样；3) 跨空间相对出链 `../../secret-ref` 自动升级为 `/topics/secret-ref`
  const indexAfterPubMove = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/topics/index",
    headers: { authorization: "Bearer owner" }
  });
  assert.match(indexAfterPubMove.json().document.content, /\/blog\/cost-cut\/拆解/);

  const rawAfterPubMove = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/blog/cost-cut/原文",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(rawAfterPubMove.json().document.content, "正文，见 [拆解](./拆解)");

  const breakdownAfterPubMove = await app.inject({
    method: "GET",
    url: "/api/fs/read?path=/blog/cost-cut/拆解",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(breakdownAfterPubMove.json().document.content, "核心论点，参考 [内部参考](/topics/secret-ref)");

  // 4. 权限边界校验：管理员查看公开文档可见来自 `/topics/index` 的反链及指向 `/topics/secret-ref` 的出链；匿名访客查看时只见公开反链 `/blog/cost-cut/原文`，绝不泄露私有空间标题与路径
  const ownerResolve = await app.inject({
    method: "GET",
    url: "/api/spaces/blog/resolve?path=cost-cut/拆解",
    headers: { authorization: "Bearer owner" }
  });
  const ownerLinks = ownerResolve.json().document.links as DocumentLinksSummary;
  assert.equal(ownerLinks.backlinks.length, 2); // /topics/index + /blog/cost-cut/原文
  assert.equal(ownerLinks.outbound.length, 1); // /topics/secret-ref

  const anonResolve = await app.inject({
    method: "GET",
    url: "/api/spaces/blog/resolve?path=cost-cut/拆解"
  });
  const anonLinks = anonResolve.json().document.links as DocumentLinksSummary;
  assert.equal(anonLinks.backlinks.length, 1);
  assert.equal(anonLinks.backlinks[0].path, "/blog/cost-cut/原文");
  assert.equal(anonLinks.outbound.length, 0);

  // 5. 永久节点 ID 定位接口在多次迁移后仍准确返回最新路径 `/blog/cost-cut/拆解`
  const locateRes = await app.inject({
    method: "GET",
    url: `/api/nodes/${breakdownNode.id}/locate`
  });
  assert.equal(locateRes.statusCode, 200);
  assert.equal(locateRes.json().path, "/blog/cost-cut/拆解");

  await app.close();
});

test("GET /api/fs/search searches across readable spaces by path, ancestor title, tags, and content with isolation", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "topics", name: "话题库", visibility: "private" }
  });
  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "博客", visibility: "public" }
  });

  await app.inject({
    method: "POST",
    url: "/api/fs/mkdir",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/认知成长/抖音-枕头材质与枕高选购",
      title: "枕头怎么选，一条视频所有信息都说了",
      parents: true
    }
  });

  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/topics/认知成长/抖音-枕头材质与枕高选购/拆解",
      title: "拆解 · 枕头怎么选，一条视频所有信息都说了",
      content: "核心对比：乳胶枕与记忆棉在侧睡高度上的差异。",
      tags: ["睡眠", "家居"]
    }
  });

  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/blog/deploy-guide",
      title: "生产部署笔记",
      content: "使用 PM2 与 webhook 自动发布。",
      tags: ["运维"]
    }
  });

  // 1. 多词组合：一个词命中目录路径（抖音），另一个词命中正文（记忆棉），返回精简片段
  const hitRes = await app.inject({
    method: "GET",
    url: `/api/fs/search?q=${encodeURIComponent("抖音 记忆棉")}`,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(hitRes.statusCode, 200);
  const hits = hitRes.json().hits as FsSearchHit[];
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, "/topics/认知成长/抖音-枕头材质与枕高选购/拆解");
  assert.match(hits[0].snippet ?? "", /记忆棉/);

  // 2. 其他登录用户搜不到 owner 的私有空间，只能搜到公开空间 /blog
  const otherSearch = await app.inject({
    method: "GET",
    url: `/api/fs/search?q=${encodeURIComponent("枕头")}`,
    headers: { authorization: "Bearer other" }
  });
  assert.equal(otherSearch.statusCode, 200);
  assert.equal(otherSearch.json().hits.length, 0);

  const otherPubSearch = await app.inject({
    method: "GET",
    url: `/api/fs/search?q=${encodeURIComponent("webhook")}`,
    headers: { authorization: "Bearer other" }
  });
  assert.equal(otherPubSearch.json().hits.length, 1);
  assert.equal(otherPubSearch.json().hits[0].path, "/blog/deploy-guide");

  // 3. 限定子树 + 标签过滤 + 无 q 最近更新列表
  const recentTopics = await app.inject({
    method: "GET",
    url: `/api/fs/search?path=${encodeURIComponent("/topics/认知成长")}&tag=${encodeURIComponent("睡眠")}`,
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(recentTopics.statusCode, 200);
  assert.equal(recentTopics.json().hits.length, 1);

  await app.close();
});

test("POST /api/fs/put supports overwrite=true in-place asset replacement while rejecting conflicts and non-assets", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });

  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: { path: "/blog/games/readme.md", title: "Readme", content: "# Readme", parents: true }
  });

  const makeUploadPayload = (filename: string, body: string) => {
    const boundary = "----BlogusPutTestBoundary";
    return {
      headers: {
        authorization: "Bearer owner",
        "content-type": `multipart/form-data; boundary=${boundary}`
      },
      payload:
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n` +
        `${body}\r\n` +
        `--${boundary}--\r\n`
    };
  };

  // 1. Initial upload with overwrite=true creates new asset node (upsert)
  const v1 = makeUploadPayload("index.html", "<h1>v1</h1>");
  const createRes = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent("/blog/games/wave-dash")}&title=${encodeURIComponent("Wave Dash v1")}&overwrite=true`,
    headers: v1.headers,
    payload: v1.payload
  });
  assert.equal(createRes.statusCode, 201);
  const created = createRes.json();
  assert.equal(created.overwritten, false);
  assert.equal(created.path, "/blog/games/wave-dash");
  const originalNodeId = created.node.id as string;
  const firstAsset = created.asset as SpaceAsset;
  assert.equal(store.blobs.has(firstAsset.objectKey), true);

  // 2. Uploading to the same path without overwrite=true returns 409
  const dup = makeUploadPayload("index.html", "<h1>v2</h1>");
  const conflictRes = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent("/blog/games/wave-dash")}`,
    headers: dup.headers,
    payload: dup.payload
  });
  assert.equal(conflictRes.statusCode, 409);

  // 3. Uploading with overwrite=true preserves nodeId/path, swaps assetId, updates title, and removes old blob
  const v2 = makeUploadPayload("index.html", "<h1>v2</h1>");
  const overwriteRes = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent("/blog/games/wave-dash")}&title=${encodeURIComponent("Wave Dash v2")}&overwrite=true`,
    headers: v2.headers,
    payload: v2.payload
  });
  assert.equal(overwriteRes.statusCode, 200);
  const overwritten = overwriteRes.json();
  assert.equal(overwritten.overwritten, true);
  assert.equal(overwritten.path, "/blog/games/wave-dash");
  assert.equal(overwritten.node.id, originalNodeId);
  assert.equal(overwritten.node.title, "Wave Dash v2");
  assert.notEqual(overwritten.asset.id, firstAsset.id);
  assert.equal(store.blobs.has(firstAsset.objectKey), false);
  assert.equal(store.blobs.has(overwritten.asset.objectKey), true);

  // Raw endpoint serves new content and removes old asset
  const oldRawRes = await app.inject({ method: "GET", url: firstAsset.url });
  assert.equal(oldRawRes.statusCode, 404);
  const newRawRes = await app.inject({ method: "GET", url: overwritten.asset.url });
  assert.equal(newRawRes.statusCode, 200);
  assert.equal(newRawRes.body, "<h1>v2</h1>");

  // 4. Overwriting a doc or folder node is rejected with 409
  const docUpload = makeUploadPayload("index.html", "<h1>hack</h1>");
  const docConflict = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent("/blog/games/readme.md")}&overwrite=true`,
    headers: docUpload.headers,
    payload: docUpload.payload
  });
  assert.equal(docConflict.statusCode, 409);

  const folderConflict = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent("/blog/games")}&overwrite=true`,
    headers: docUpload.headers,
    payload: docUpload.payload
  });
  assert.equal(folderConflict.statusCode, 409);

  // 5. parentPath + overwrite=true is rejected with 400
  const invalidCombo = await app.inject({
    method: "POST",
    url: `/api/fs/put?parentPath=${encodeURIComponent("/blog/games")}&overwrite=true`,
    headers: docUpload.headers,
    payload: docUpload.payload
  });
  assert.equal(invalidCombo.statusCode, 400);

  await app.close();
});

test("PATCH /api/nodes/:id supports semantic ASCII slug renaming and rejects sibling name conflicts", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });

  const folderA = await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: { path: "/blog/a1b2c3/doc-one", title: "Doc One", content: "# One", parents: true }
  });
  const docOneNodeId = folderA.json().node.id as string;

  const docTwo = await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: { path: "/blog/a1b2c3/existing-slug", title: "Doc Two", content: "# Two" }
  });
  assert.equal(docTwo.statusCode, 201);

  // Conflict with sibling name returns 409
  const conflictRes = await app.inject({
    method: "PATCH",
    url: `/api/nodes/${docOneNodeId}`,
    headers: { authorization: "Bearer owner" },
    payload: { name: "existing-slug" }
  });
  assert.equal(conflictRes.statusCode, 409);

  // Renaming to a unique semantic slug succeeds
  const renameRes = await app.inject({
    method: "PATCH",
    url: `/api/nodes/${docOneNodeId}`,
    headers: { authorization: "Bearer owner" },
    payload: { name: "guide-2026", title: "Guide 2026" }
  });
  assert.equal(renameRes.statusCode, 200);
  assert.equal(renameRes.json().node.name, "guide-2026");
  assert.equal(renameRes.json().node.title, "Guide 2026");

  // New semantic path resolves while old path is gone
  const newResolve = await app.inject({ method: "GET", url: "/api/spaces/blog/resolve?path=/a1b2c3/guide-2026" });
  assert.equal(newResolve.statusCode, 200);
  const oldResolve = await app.inject({ method: "GET", url: "/api/spaces/blog/resolve?path=/a1b2c3/doc-one" });
  assert.equal(oldResolve.statusCode, 404);

  await app.close();
});

test("space library /api/fs/assets deduplicates by SHA-256, extracts dimensions, and prunes only unreferenced orphans", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });

  // Build a valid 640x360 PNG header buffer
  const pngA = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngA, 0);
  pngA.writeUInt32BE(16, 8);
  pngA.write("IHDR", 12, "ascii");
  pngA.writeUInt32BE(640, 16);
  pngA.writeUInt32BE(360, 20);
  pngA.write("STAR", 24, "ascii");

  const makeMultipart = (filename: string, contentType: string, buf: Buffer) => {
    const boundary = `----BlogusTest${randomUUID().replace(/-/g, "")}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return {
      headers: {
        authorization: "Bearer owner",
        "content-type": `multipart/form-data; boundary=${boundary}`
      },
      payload: Buffer.concat([head, buf, tail])
    };
  };

  // 1. First upload to space library
  const up1Req = makeMultipart("galaxy.png", "application/octet-stream", pngA);
  const up1 = await app.inject({
    method: "POST",
    url: "/api/fs/assets?path=/blog",
    headers: up1Req.headers,
    payload: up1Req.payload
  });
  assert.equal(up1.statusCode, 201);
  const asset1 = up1.json().asset as SpaceAsset;
  assert.equal(up1.json().deduplicated, false);
  assert.equal(asset1.mimeType, "image/png");
  assert.equal(asset1.width, 640);
  assert.equal(asset1.height, 360);

  // 2. Second upload of identical bytes deduplicates in place without creating extra blobs
  const blobCountAfterFirst = store.blobs.size;
  const up2Req = makeMultipart("galaxy-copy.png", "image/png", pngA);
  const up2 = await app.inject({
    method: "POST",
    url: "/api/fs/assets?path=/blog",
    headers: up2Req.headers,
    payload: up2Req.payload
  });
  assert.equal(up2.statusCode, 201);
  assert.equal(up2.json().deduplicated, true);
  assert.equal(up2.json().asset.id, asset1.id);
  assert.equal(store.blobs.size, blobCountAfterFirst);

  // 3. Upload a second unreferenced image
  const pngOrphan = Buffer.from(pngA);
  pngOrphan.write("ORPH", 24, "ascii");
  const upOrphanReq = makeMultipart("unused.png", "image/png", pngOrphan);
  const upOrphan = await app.inject({
    method: "POST",
    url: "/api/fs/assets?path=/blog",
    headers: upOrphanReq.headers,
    payload: upOrphanReq.payload
  });
  const orphanAsset = upOrphan.json().asset as SpaceAsset;

  // 4. Write a document referencing asset1 (and NOT orphanAsset)
  const docWrite = await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      parentPath: "/blog",
      title: "Galactic Coordinates",
      content: `Look at ![galaxy](${asset1.url})`
    }
  });
  assert.equal(docWrite.statusCode, 201);

  // Space directory tree remains clean (only the doc node, 0 image nodes)
  const lsRes = await app.inject({
    method: "GET",
    url: "/api/fs/ls?path=/blog",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(lsRes.json().entries.length, 1);
  assert.equal(lsRes.json().entries[0].kind, "doc");

  // 5. Dry-run prune identifies only orphanAsset
  const dryPrune = await app.inject({
    method: "POST",
    url: "/api/fs/assets/prune?path=/blog&dryRun=true",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(dryPrune.statusCode, 200);
  assert.equal(dryPrune.json().deletedCount, 1);
  assert.equal(dryPrune.json().assets[0].id, orphanAsset.id);

  // 6. Real prune removes orphanAsset and keeps referenced asset1 intact
  const realPrune = await app.inject({
    method: "POST",
    url: "/api/fs/assets/prune?path=/blog&dryRun=false",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(realPrune.statusCode, 200);
  assert.equal(realPrune.json().deletedCount, 1);

  const rawReferenced = await app.inject({ method: "GET", url: asset1.url });
  assert.equal(rawReferenced.statusCode, 200);
  const rawOrphan = await app.inject({ method: "GET", url: orphanAsset.url });
  assert.equal(rawOrphan.statusCode, 404);

  await app.close();
});

test("stable /api/nodes/:id/raw and /api/fs/raw serve updated HTML inline across overwrite=true and support ETag 304", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });

  const makeHtmlUpload = (html: string) => {
    const boundary = `----HtmlTest${randomUUID().replace(/-/g, "")}`;
    const body = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="demo.html"\r\nContent-Type: application/octet-stream\r\n\r\n${html}\r\n--${boundary}--\r\n`
    );
    return {
      headers: {
        authorization: "Bearer owner",
        "content-type": `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    };
  };

  const v1 = makeHtmlUpload("<!doctype html><h1>v1</h1>");
  const put1 = await app.inject({
    method: "POST",
    url: `/api/fs/put?parentPath=${encodeURIComponent("/blog")}&title=Demo`,
    headers: v1.headers,
    payload: v1.payload
  });
  assert.equal(put1.statusCode, 201);
  const nodePath = put1.json().path as string;
  const nodeId = put1.json().node.id as string;
  const assetId1 = put1.json().asset.id as string;
  assert.equal(put1.json().asset.mimeType, "text/html");

  // Re-uploading identical HTML with overwrite=true preserves assetId (unchanged: true)
  const v1Same = makeHtmlUpload("<!doctype html><h1>v1</h1>");
  const putSame = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent(nodePath)}&overwrite=true`,
    headers: v1Same.headers,
    payload: v1Same.payload
  });
  assert.equal(putSame.statusCode, 200);
  assert.equal(putSame.json().unchanged, true);
  assert.equal(putSame.json().asset.id, assetId1);

  // Overwriting with v2 updates content while stable /api/nodes/:id/raw and /api/fs/raw URLs keep working
  const v2 = makeHtmlUpload("<!doctype html><h1>v2 galaxy</h1>");
  const put2 = await app.inject({
    method: "POST",
    url: `/api/fs/put?path=${encodeURIComponent(nodePath)}&overwrite=true`,
    headers: v2.headers,
    payload: v2.payload
  });
  assert.equal(put2.statusCode, 200);
  assert.notEqual(put2.json().asset.id, assetId1);

  const nodeRaw = await app.inject({ method: "GET", url: `/api/nodes/${nodeId}/raw` });
  assert.equal(nodeRaw.statusCode, 200);
  assert.match(String(nodeRaw.headers["content-type"]), /^text\/html;\s*charset=utf-8$/i);
  assert.match(String(nodeRaw.headers["content-disposition"]), /^inline;/);
  assert.equal(nodeRaw.body, "<!doctype html><h1>v2 galaxy</h1>");

  const etag = nodeRaw.headers.etag as string;
  assert.ok(etag);
  const notMod = await app.inject({
    method: "GET",
    url: `/api/fs/raw?path=${encodeURIComponent(nodePath)}`,
    headers: { "if-none-match": etag }
  });
  assert.equal(notMod.statusCode, 304);

  await app.close();
});

test("subFolder=assets creates and reuses a normal browsable assets/ directory and serves /api/nodes/:id/raw", async () => {
  const store = new InMemorySpaceStore();
  const app = await createTestApp(store);

  const spRes = await app.inject({
    method: "POST",
    url: "/api/spaces",
    headers: { authorization: "Bearer owner" },
    payload: { slug: "blog", name: "Blog", visibility: "public" }
  });
  const spaceId = spRes.json().space.id as string;

  // 1. Create article folder + upload two images into subFolder=assets + write article doc
  const dirRes = await app.inject({
    method: "POST",
    url: "/api/fs/mkdir",
    headers: { authorization: "Bearer owner" },
    payload: { path: "/blog/galaxy-post", title: "银河坐标", parents: true }
  });
  const dirNodeId = dirRes.json().node.id as string;

  const uploadImg = async (filename: string) => {
    const boundary = `----AssetFolderTest${randomUUID().replace(/-/g, "")}`;
    const imgBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/webp\r\n\r\nRIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x40\x01\xf0\x00\r\n--${boundary}--\r\n`,
        "latin1"
      )
    ]);
    return app.inject({
      method: "POST",
      url: `/api/assets?spaceId=${spaceId}&parentId=${dirNodeId}&attachToTree=true&subFolder=assets`,
      headers: {
        authorization: "Bearer owner",
        "content-type": `multipart/form-data; boundary=${boundary}`
      },
      payload: imgBody
    });
  };

  const assetUp1 = await uploadImg("dust.webp");
  assert.equal(assetUp1.statusCode, 201);
  const uploadedAsset = assetUp1.json().asset as SpaceAsset;
  const imgNode = assetUp1.json().node as SpaceNode;

  const assetUp2 = await uploadImg("plates.webp");
  assert.equal(assetUp2.statusCode, 201);

  await app.inject({
    method: "PUT",
    url: "/api/fs/write",
    headers: { authorization: "Bearer owner" },
    payload: {
      path: "/blog/galaxy-post/article",
      title: "人类怎么知道自己在银河系中的坐标",
      content: `![dust](${uploadedAsset.url})`
    }
  });

  // 2. Both assets/ folder and article are normally visible in tree, resolve, and fs ls (no duplicate assets folders)
  const treeRes = await app.inject({ method: "GET", url: "/api/spaces/blog/tree" });
  const folderChildren = treeRes.json().tree[0].children as Array<{
    name: string;
    title: string;
    children: Array<{ name: string }>;
  }>;
  assert.deepEqual(folderChildren.map((c) => c.name).sort(), ["article", "assets"]);
  const assetsFolderInTree = folderChildren.find((c) => c.name === "assets");
  assert.equal(assetsFolderInTree?.title, "assets");
  assert.equal(assetsFolderInTree?.children.length, 2);

  const resolveRes = await app.inject({
    method: "GET",
    url: "/api/spaces/blog/resolve?path=/galaxy-post"
  });
  assert.deepEqual(
    resolveRes.json().children.map((c: { name: string }) => c.name).sort(),
    ["article", "assets"]
  );

  const fsLsDir = await app.inject({
    method: "GET",
    url: "/api/fs/ls?path=/blog/galaxy-post",
    headers: { authorization: "Bearer owner" }
  });
  assert.deepEqual(
    fsLsDir.json().entries.map((e: { name: string }) => e.name).sort(),
    ["article", "assets"]
  );

  const fsLsAssets = await app.inject({
    method: "GET",
    url: "/api/fs/ls?path=/blog/galaxy-post/assets",
    headers: { authorization: "Bearer owner" }
  });
  assert.equal(fsLsAssets.json().entries.length, 2);

  // 3. Direct asset node raw URL serves the image
  const directRaw = await app.inject({ method: "GET", url: `/api/nodes/${imgNode.id}/raw` });
  assert.equal(directRaw.statusCode, 200);

  await app.close();
});
