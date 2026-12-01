import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import type {
  CreateNodeInput,
  CreateSpaceInput,
  CurrentUser,
  DocumentCalendarMonthIndex,
  DocumentContentFormat,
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
import type { AssetRepository, CreateAssetRecordInput } from "../repositories/assets.js";
import { buildAssetRawUrl } from "../repositories/assets.js";
import type { DocumentRepository, ListPublicDocumentsOptions } from "../repositories/documents.js";
import type { DeleteNodeResult, ResolvedNodePath, SpaceNodeRepository } from "../repositories/space-nodes.js";
import { buildNodePathMap, normalizeNodeName } from "../repositories/space-nodes.js";
import type { SpaceRepository } from "../repositories/spaces.js";
import { canReadSpace, normalizeSpaceSlug } from "../repositories/spaces.js";
import { createAssetRoutes } from "./assets.js";
import { createDocumentRoutes } from "./documents.js";
import { createFsRoutes } from "./fs.js";
import { createNodeRoutes } from "./nodes.js";
import { createPublicRoutes } from "./public.js";
import { createSpaceRoutes } from "./spaces.js";

class InMemorySpaceStore
  implements SpaceRepository, SpaceNodeRepository, DocumentRepository, AssetRepository
{
  readonly spaces = new Map<string, Space>();
  readonly nodes = new Map<string, SpaceNode>();
  readonly docs = new Map<string, SpaceDocument>();
  readonly assets = new Map<string, SpaceAsset>();
  readonly blobs = new Map<string, Buffer>();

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
    return (await this.getNodeById(node.id))!;
  }

  async updateNode(id: string, input: UpdateNodeInput): Promise<SpaceNode | null> {
    const existing = this.nodes.get(id);
    if (!existing) return null;
    const targetSpaceId = input.spaceId ?? existing.spaceId;
    const movingSpace = targetSpaceId !== existing.spaceId;
    const targetParentId = input.parentId === undefined ? (movingSpace ? null : existing.parentId) : input.parentId;
    const targetName = input.name !== undefined ? normalizeNodeName(input.name) : existing.name;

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
    return this.getNodeById(id);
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

  async getDocumentById(id: string): Promise<SpaceDocument | null> {
    const doc = this.docs.get(id);
    if (!doc) return null;
    const space = this.spaces.get(doc.spaceId);
    const node = Array.from(this.nodes.values()).find((n) => n.docId === id);
    let path: string | undefined;
    if (space && node) {
      const all = await this.listNodesBySpace(space.id);
      path = buildNodePathMap(space.slug, all).get(node.id);
    }
    return {
      ...doc,
      spaceSlug: space?.slug,
      spaceName: space?.name,
      spaceVisibility: space?.visibility,
      nodeId: node?.id,
      path
    };
  }

  async updateDocument(id: string, input: UpdateDocumentInput): Promise<SpaceDocument | null> {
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
    return this.getDocumentById(id);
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
      const { content: _c, richContent: _r, assets: _a, ...summary } = full;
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
      url: buildAssetRawUrl(id),
      createdBy: input.createdBy ?? undefined,
      createdAt: new Date().toISOString()
    };
    this.assets.set(id, asset);
    return asset;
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
      return {
        driver: "local" as const,
        bucket: "local",
        key,
        url: `/uploads/${key}`,
        sizeBytes: buf.length,
        sha256: "deadbeef"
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

  const repos = { spaces: store, nodes: store, documents: store, assets: store };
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
