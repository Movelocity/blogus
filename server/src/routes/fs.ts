import type { FsEntry, FsTreeNode, Space, SpaceNode, SpaceNodeTreeItem } from "@blogus/shared";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { Readable } from "node:stream";
import { sendApiError } from "../http/errors.js";
import { inferMimeType } from "../lib/asset-media.js";
import { buildSpaceDocSearchMeta, type SearchDocumentsScopeSpace } from "../lib/doc-search.js";
import { DrizzleAssetRepository, type AssetRepository } from "../repositories/assets.js";
import { DrizzleDocumentRepository, type DocumentRepository } from "../repositories/documents.js";
import { DrizzleNodeLinkRepository, type NodeLinkRepository } from "../repositories/node-links.js";
import {
  buildNodePathMap,
  buildNodeTree,
  DrizzleSpaceNodeRepository,
  normalizeNodeName,
  splitFsPath,
  type SpaceNodeRepository
} from "../repositories/space-nodes.js";
import {
  canReadSpace,
  canWriteSpace,
  DrizzleSpaceRepository,
  type SpaceRepository
} from "../repositories/spaces.js";
import {
  fsLinksQuerySchema,
  fsMkdirBodySchema,
  fsMoveBodySchema,
  fsPathQuerySchema,
  fsRmQuerySchema,
  fsSearchQuerySchema,
  fsWriteBodySchema
} from "../schema/spaces.js";
import { sendAssetRawResponse } from "./assets.js";

export interface FsRouteRepositories {
  spaces: SpaceRepository;
  nodes: SpaceNodeRepository;
  documents: DocumentRepository;
  assets: AssetRepository;
  links?: NodeLinkRepository;
}

type FsRepoFactory = (app: FastifyInstance) => FsRouteRepositories;

function spaceToFsEntry(space: Space): FsEntry {
  return {
    kind: "space",
    id: space.id,
    name: space.slug,
    title: space.name,
    path: `/${space.slug}`,
    spaceId: space.id,
    spaceSlug: space.slug,
    visibility: space.visibility,
    hasChildren: true,
    updatedAt: space.updatedAt
  };
}

function nodeToFsEntry(space: Space, node: SpaceNode, path: string): FsEntry {
  return {
    kind: node.kind,
    id: node.id,
    name: node.name,
    title: node.title,
    path,
    spaceId: space.id,
    spaceSlug: space.slug,
    visibility: space.visibility,
    docId: node.docId,
    contentFormat: node.contentFormat,
    assetId: node.assetId,
    mimeType: node.assetMimeType,
    sizeBytes: node.assetSizeBytes,
    hasChildren: node.hasChildren,
    updatedAt: node.updatedAt
  };
}

function treeItemToFsTree(space: Space, item: SpaceNodeTreeItem, remainingDepth?: number): FsTreeNode {
  const children =
    remainingDepth === undefined || remainingDepth > 1
      ? item.children.map((child) =>
          treeItemToFsTree(space, child, remainingDepth === undefined ? undefined : remainingDepth - 1)
        )
      : [];

  return {
    ...nodeToFsEntry(space, item, item.path),
    children
  };
}

export function createFsRoutes(
  createRepos: FsRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    nodes: new DrizzleSpaceNodeRepository(app.db),
    documents: new DrizzleDocumentRepository(app.db),
    assets: new DrizzleAssetRepository(app.db),
    links: new DrizzleNodeLinkRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

    async function ensureParentPath(
      space: Space,
      parentSegments: string[],
      userId: string,
      createParents: boolean
    ): Promise<string | null> {
      if (parentSegments.length === 0) {
        return null;
      }

      const nodes = await repos.nodes.listNodesBySpace(space.id);
      let currentParentId: string | null = null;

      for (const seg of parentSegments) {
        const match = nodes.find((n) => (n.parentId ?? null) === currentParentId && n.name === seg);
        if (match) {
          if (match.kind === "asset") {
            throw Object.assign(new Error(`Path segment is an asset and cannot contain children: ${seg}`), {
              statusCode: 400
            });
          }
          currentParentId = match.id;
          continue;
        }

        if (!createParents) {
          throw Object.assign(new Error(`Parent path not found: ${seg}`), { statusCode: 404 });
        }

        const created = await repos.nodes.createNode(
          {
            spaceId: space.id,
            parentId: currentParentId,
            kind: "folder",
            name: seg,
            title: seg
          },
          userId
        );
        nodes.push(created);
        currentParentId = created.id;
      }

      return currentParentId;
    }

    async function getNodeVirtualPath(space: Space, nodeId: string): Promise<string> {
      const allNodes = await repos.nodes.listNodesBySpace(space.id);
      const pathMap = buildNodePathMap(space.slug, allNodes);
      return pathMap.get(nodeId) ?? `/${space.slug}`;
    }

    // GET /api/fs/ls?path=/...
    app.get<{ Querystring: unknown }>("/ls", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsPathQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);

      if (segments.length === 0) {
        const spaces = await repos.spaces.listSpaces(request.currentUser);
        return {
          path: "/",
          entries: spaces.map(spaceToFsEntry)
        };
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const allNodes = await repos.nodes.listNodesBySpace(space.id);
      const pathMap = buildNodePathMap(space.slug, allNodes);

      if (rest.length === 0) {
        const rootChildren = allNodes.filter((n) => n.parentId === null);
        return {
          path: `/${space.slug}`,
          entries: rootChildren.map((n) => nodeToFsEntry(space, n, pathMap.get(n.id) ?? `/${space.slug}/${n.name}`))
        };
      }

      const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (!resolved) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const children = allNodes.filter((n) => n.parentId === resolved.node.id);
      return {
        path: resolved.path,
        node: nodeToFsEntry(space, resolved.node, resolved.path),
        entries: children.map((n) => nodeToFsEntry(space, n, pathMap.get(n.id) ?? `${resolved.path}/${n.name}`))
      };
    });

    // GET /api/fs/tree?path=/...&depth=N
    app.get<{ Querystring: unknown }>("/tree", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsPathQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);

      if (segments.length === 0) {
        const spaces = await repos.spaces.listSpaces(request.currentUser);
        const trees: FsTreeNode[] = [];
        for (const space of spaces) {
          const nodes = await repos.nodes.listNodesBySpace(space.id);
          const rootItems = buildNodeTree(space.slug, nodes);
          const children =
            query.depth === 1
              ? []
              : rootItems.map((item) =>
                  treeItemToFsTree(space, item, query.depth === undefined ? undefined : query.depth - 1)
                );
          trees.push({
            ...spaceToFsEntry(space),
            children
          });
        }
        return { path: "/", tree: trees };
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const nodes = await repos.nodes.listNodesBySpace(space.id);
      const rootItems = buildNodeTree(space.slug, nodes);

      if (rest.length === 0) {
        return {
          path: `/${space.slug}`,
          tree: rootItems.map((item) => treeItemToFsTree(space, item, query.depth))
        };
      }

      const targetPath = `/${space.slug}/${rest.join("/")}`;
      function findSubtree(items: SpaceNodeTreeItem[]): SpaceNodeTreeItem | null {
        for (const item of items) {
          if (item.path === targetPath) return item;
          const found = findSubtree(item.children);
          if (found) return found;
        }
        return null;
      }

      const found = findSubtree(rootItems);
      if (!found) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      return {
        path: found.path,
        tree: [treeItemToFsTree(space, found, query.depth)]
      };
    });

    // GET /api/fs/search?q=...&path=/...&tag=...&limit=20
    app.get<{ Querystring: unknown }>("/search", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsSearchQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);

      const scopes: SearchDocumentsScopeSpace[] = [];
      let scopePath = "/";

      if (segments.length === 0) {
        const readableSpaces = await repos.spaces.listSpaces(request.currentUser);
        for (const space of readableSpaces) {
          const nodes = await repos.nodes.listNodesBySpace(space.id);
          scopes.push({
            space,
            nodeMetaByDocId: buildSpaceDocSearchMeta(space.slug, nodes)
          });
        }
      } else {
        const [spaceSlug, ...rest] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
        }

        let subtreePrefix: string | undefined;
        if (rest.length > 0) {
          const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
          if (!resolved) {
            return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
          }
          subtreePrefix = resolved.path;
          scopePath = resolved.path;
        } else {
          scopePath = `/${space.slug}`;
        }

        const nodes = await repos.nodes.listNodesBySpace(space.id);
        scopes.push({
          space,
          nodeMetaByDocId: buildSpaceDocSearchMeta(space.slug, nodes, subtreePrefix)
        });
      }

      const hits = await repos.documents.searchDocuments({
        scopes,
        q: query.q || undefined,
        tag: query.tag,
        limit: query.limit
      });

      return {
        path: scopePath,
        query: query.q ?? "",
        hits
      };
    });

    // GET /api/fs/stat?path=/...
    app.get<{ Querystring: unknown }>("/stat", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsPathQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);

      if (segments.length === 0) {
        return {
          entry: {
            kind: "root",
            path: "/"
          }
        };
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      if (rest.length === 0) {
        return { entry: spaceToFsEntry(space), space };
      }

      const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (!resolved) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const asset = resolved.node.assetId ? await repos.assets.getAssetById(resolved.node.assetId) : undefined;
      const links =
        resolved.node.docId && repos.links
          ? await repos.links.getDocumentLinksSummary(
              resolved.node.docId,
              resolved.node.id,
              request.currentUser
            )
          : undefined;
      return {
        entry: nodeToFsEntry(space, resolved.node, resolved.path),
        ...(asset ? { asset } : {}),
        ...(links ? { links } : {})
      };
    });

    // GET /api/fs/links?path=/...&check=true|false
    app.get<{ Querystring: unknown }>("/links", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsLinksQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);
      if (segments.length < 1) {
        return sendApiError(reply, 400, "invalid_path", "Specify at least /<space>");
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      if (!repos.links) {
        return {
          path: `/${segments.join("/")}`,
          ...(query.check ? { broken: [] } : { links: { outbound: [], backlinks: [] } })
        };
      }

      if (query.check) {
        const prefix = rest.length > 0 ? `/${space.slug}/${rest.join("/")}` : undefined;
        if (rest.length > 0) {
          const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
          if (!resolved) {
            return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
          }
        }
        const broken = await repos.links.findBrokenLinksInSpace(space.id, prefix);
        return {
          path: prefix ?? `/${space.slug}`,
          broken
        };
      }

      if (rest.length === 0) {
        return sendApiError(
          reply,
          400,
          "not_a_document",
          `Specify a document path, or pass --check to scan space /${space.slug} for broken links`
        );
      }

      const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (!resolved) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }
      if (resolved.node.kind !== "doc" || !resolved.node.docId) {
        return sendApiError(
          reply,
          400,
          "not_a_document",
          `Path is a ${resolved.node.kind}; specify a document path or pass --check to scan broken links under ${resolved.path}`
        );
      }

      const links = await repos.links.getDocumentLinksSummary(
        resolved.node.docId,
        resolved.node.id,
        request.currentUser
      );
      return {
        path: resolved.path,
        entry: nodeToFsEntry(space, resolved.node, resolved.path),
        links
      };
    });

    // GET /api/fs/read?path=/...
    app.get<{ Querystring: unknown }>("/read", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsPathQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);
      if (segments.length < 2) {
        return sendApiError(reply, 400, "invalid_path", "Provide a path to a document or asset");
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (!resolved) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      if (resolved.node.kind === "doc" && resolved.node.docId) {
        const document = await repos.documents.getDocumentById(resolved.node.docId);
        if (!document) {
          return sendApiError(reply, 404, "document_not_found", "Document not found");
        }
        return {
          kind: "doc",
          path: resolved.path,
          node: resolved.node,
          document
        };
      }

      if (resolved.node.kind === "asset" && resolved.node.assetId) {
        const asset = await repos.assets.getAssetById(resolved.node.assetId);
        if (!asset) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }
        return {
          kind: "asset",
          path: resolved.path,
          node: resolved.node,
          asset
        };
      }

      return sendApiError(reply, 400, "is_directory", `Path is a folder, not a readable file: ${resolved.path}`);
    });

    // GET /api/fs/raw?path=/<space>/...&download=1 (基于稳定虚拟路径直接流式读取最新资产内容)
    app.get<{ Querystring: { path?: string; download?: string } }>(
      "/raw",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const rawPath = request.query.path ?? "";
        const segments = splitFsPath(rawPath);
        if (segments.length < 2) {
          return sendApiError(reply, 400, "invalid_path", "Provide a virtual path to an asset node");
        }

        const [spaceSlug, ...rest] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "not_found", `Path not found: ${rawPath}`);
        }

        const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
        if (!resolved || resolved.node.kind !== "asset" || !resolved.node.assetId) {
          return sendApiError(reply, 404, "asset_not_found", `Asset node not found: ${rawPath}`);
        }

        const asset = await repos.assets.getAssetById(resolved.node.assetId);
        if (!asset) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }

        return sendAssetRawResponse(app, request, reply, asset, space.visibility === "public", {
          download: request.query.download === "1",
          mutableCache: true
        });
      }
    );

    // GET /api/fs/assets?path=/<space>&kind=image&orphans=true
    app.get<{ Querystring: { path?: string; kind?: string; orphans?: string } }>(
      "/assets",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const segments = splitFsPath(request.query.path ?? "");
        if (segments.length < 1) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space>");
        }
        const [spaceSlug] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }

        let list =
          request.query.orphans === "true" && repos.assets.listOrphanLibraryAssets
            ? await repos.assets.listOrphanLibraryAssets(space.id)
            : await repos.assets.listAssetsBySpace(space.id);

        if (request.query.kind === "image") {
          list = list.filter((item) => inferMimeType(item.filename, item.mimeType).startsWith("image/"));
        }

        return { spaceSlug: space.slug, assets: list };
      }
    );

    // POST /api/fs/assets?path=/<space> (上传至空间图片/资产库，不建目录树节点，同空间自动按 sha256 秒传去重)
    app.post<{ Querystring: { path?: string } }>(
      "/assets",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const segments = splitFsPath(request.query.path ?? "");
        if (segments.length < 1) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space>");
        }
        const [spaceSlug] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }
        if (!canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to upload to this space");
        }

        const file = await request.file();
        if (!file) {
          return sendApiError(reply, 400, "missing_file", "Missing multipart file field");
        }

        const filename = file.filename || "asset";
        const effectiveMime = inferMimeType(filename, file.mimetype);
        const stored = await app.storage.putFile({
          filename,
          contentType: effectiveMime,
          stream: file.file,
          prefix: "spaces"
        });

        if (stored.sha256 && repos.assets.findReusableLibraryAssetBySha256) {
          const reusable = await repos.assets.findReusableLibraryAssetBySha256(space.id, stored.sha256);
          if (reusable) {
            if (reusable.objectKey !== stored.key) {
              await app.storage.deleteFile(stored.key);
            }
            reply.code(201);
            return { spaceSlug: space.slug, asset: reusable, deduplicated: true };
          }
        }

        const asset = await repos.assets.createAsset({
          spaceId: space.id,
          storageDriver: stored.driver,
          bucket: stored.bucket,
          objectKey: stored.key,
          filename,
          mimeType: effectiveMime,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          width: stored.width ?? null,
          height: stored.height ?? null,
          createdBy: request.currentUser!.id
        });

        reply.code(201);
        return { spaceSlug: space.slug, asset, deduplicated: false };
      }
    );

    // POST /api/fs/assets/prune?path=/<space>&dryRun=true|false (清理空间内无树节点且无文档引用的孤儿库资产)
    app.post<{ Querystring: { path?: string; dryRun?: string } }>(
      "/assets/prune",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const segments = splitFsPath(request.query.path ?? "");
        if (segments.length < 1) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space>");
        }
        const [spaceSlug] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }
        if (!canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to prune assets in this space");
        }
        if (!repos.assets.listOrphanLibraryAssets) {
          return { spaceSlug: space.slug, dryRun: true, deletedCount: 0, freedBytes: 0, assets: [] };
        }

        const dryRun = request.query.dryRun === "true";
        const orphans = await repos.assets.listOrphanLibraryAssets(space.id);
        const freedBytes = orphans.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);

        if (!dryRun) {
          for (const orphan of orphans) {
            const deleted = await repos.assets.deleteAsset(orphan.id);
            if (deleted) {
              await app.storage.deleteFile(deleted.objectKey);
            }
          }
        }

        return {
          spaceSlug: space.slug,
          dryRun,
          deletedCount: orphans.length,
          freedBytes,
          assets: orphans
        };
      }
    );

    // POST /api/fs/mkdir
    app.post<{ Body: unknown }>("/mkdir", { preHandler: app.authenticate }, async (request, reply) => {
      const input = fsMkdirBodySchema.parse(request.body);

      if (input.parentPath) {
        const parentSegs = splitFsPath(input.parentPath);
        if (parentSegs.length < 1) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space> or /<space>/<parent-path>");
        }
        const [spaceSlug, ...parentSegments] = parentSegs;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }
        if (!canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to write to this space");
        }
        const parentId = await ensureParentPath(space, parentSegments, request.currentUser!.id, Boolean(input.parents));
        const node = await repos.nodes.createNode(
          {
            spaceId: space.id,
            parentId,
            kind: "folder",
            title: input.title ?? "新建文件夹"
          },
          request.currentUser!.id
        );
        const createdPath = await getNodeVirtualPath(space, node.id);
        reply.code(201);
        return { path: createdPath, node, created: true };
      }

      const segments = splitFsPath(input.path!);
      if (segments.length < 2) {
        return sendApiError(reply, 400, "invalid_path", "Specify /<space>/<folder-path>");
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space) {
        return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
      }
      if (!canWriteSpace(space, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to write to this space");
      }

      const leafName = normalizeNodeName(rest[rest.length - 1]);
      if (!leafName) {
        return sendApiError(reply, 400, "invalid_name", "Invalid directory name");
      }

      const parentSegments = rest.slice(0, -1);
      const parentId = await ensureParentPath(space, parentSegments, request.currentUser!.id, Boolean(input.parents));

      // parents=true 时如果目标目录已存在则幂等返回
      const existing = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (existing) {
        if (input.parents && existing.node.kind === "folder") {
          return {
            path: existing.path,
            node: existing.node,
            created: false
          };
        }
        return sendApiError(reply, 409, "already_exists", `Path already exists: ${existing.path}`);
      }

      const node = await repos.nodes.createNode(
        {
          spaceId: space.id,
          parentId,
          kind: "folder",
          name: leafName,
          title: input.title ?? leafName
        },
        request.currentUser!.id
      );

      const createdPath = await getNodeVirtualPath(space, node.id);
      reply.code(201);
      return {
        path: createdPath,
        node,
        created: true
      };
    });

    // PUT /api/fs/write
    app.put<{ Body: unknown }>("/write", { preHandler: app.authenticate }, async (request, reply) => {
      const input = fsWriteBodySchema.parse(request.body);

      if (input.parentPath) {
        const parentSegs = splitFsPath(input.parentPath);
        if (parentSegs.length < 1) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space> or /<space>/<parent-path>");
        }
        const [spaceSlug, ...parentSegments] = parentSegs;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }
        if (!canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to write to this space");
        }
        const parentId = await ensureParentPath(space, parentSegments, request.currentUser!.id, Boolean(input.parents));
        const node = await repos.nodes.createNode(
          {
            spaceId: space.id,
            parentId,
            kind: "doc",
            title: input.title ?? "未命名文档",
            content: input.content,
            contentFormat: input.contentFormat ?? "markdown",
            richContent: input.richContent,
            richSchemaVersion: input.richSchemaVersion,
            excerpt: input.excerpt,
            coverImageUrl: input.coverImageUrl,
            tags: input.tags
          },
          request.currentUser!.id
        );
        const createdPath = await getNodeVirtualPath(space, node.id);
        const document = node.docId ? await repos.documents.getDocumentById(node.docId) : null;
        reply.code(201);
        return {
          path: createdPath,
          node,
          document,
          created: true
        };
      }

      const segments = splitFsPath(input.path!);
      if (segments.length < 2) {
        return sendApiError(reply, 400, "invalid_path", "Specify /<space>/<doc-path>");
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space) {
        return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
      }
      if (!canWriteSpace(space, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to write to this space");
      }

      const existing = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (existing) {
        if (existing.node.kind !== "doc" || !existing.node.docId) {
          return sendApiError(reply, 409, "not_a_document", `Path exists and is not a document: ${existing.path}`);
        }

        const updated = await repos.documents.updateDocument(existing.node.docId, {
          title: input.title,
          content: input.content,
          contentFormat: input.contentFormat ?? "markdown",
          richContent: input.richContent,
          richSchemaVersion: input.richSchemaVersion,
          excerpt: input.excerpt,
          coverImageUrl: input.coverImageUrl,
          tags: input.tags
        });

        return {
          path: existing.path,
          node: existing.node,
          document: updated,
          created: false
        };
      }

      const leafName = normalizeNodeName(rest[rest.length - 1]);
      if (!leafName) {
        return sendApiError(reply, 400, "invalid_name", "Invalid document name");
      }
      const parentSegments = rest.slice(0, -1);
      const parentId = await ensureParentPath(space, parentSegments, request.currentUser!.id, Boolean(input.parents));

      const node = await repos.nodes.createNode(
        {
          spaceId: space.id,
          parentId,
          kind: "doc",
          name: leafName,
          title: input.title ?? leafName,
          content: input.content,
          contentFormat: input.contentFormat ?? "markdown",
          richContent: input.richContent,
          richSchemaVersion: input.richSchemaVersion,
          excerpt: input.excerpt,
          coverImageUrl: input.coverImageUrl,
          tags: input.tags
        },
        request.currentUser!.id
      );

      const createdPath = await getNodeVirtualPath(space, node.id);
      const document = node.docId ? await repos.documents.getDocumentById(node.docId) : null;
      reply.code(201);
      return {
        path: createdPath,
        node,
        document,
        created: true
      };
    });

    async function storeUploadedAsset(options: {
      spaceId: string;
      filename: string;
      mimetype: string;
      stream: Readable;
      userId: string;
    }) {
      const effectiveMime = inferMimeType(options.filename, options.mimetype);
      const stored = await app.storage.putFile({
        filename: options.filename,
        contentType: effectiveMime,
        stream: options.stream,
        prefix: "spaces"
      });

      return repos.assets.createAsset({
        spaceId: options.spaceId,
        storageDriver: stored.driver,
        bucket: stored.bucket,
        objectKey: stored.key,
        filename: options.filename,
        mimeType: effectiveMime,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        width: stored.width ?? null,
        height: stored.height ?? null,
        createdBy: options.userId
      });
    }

    // POST /api/fs/put?path=/<space>/...&parents=true&overwrite=true (or ?parentPath=/<space>/...)
    app.post<{
      Querystring: {
        path?: string;
        parentPath?: string;
        parents?: string;
        title?: string;
        overwrite?: string;
      };
    }>(
      "/put",
      { preHandler: app.authenticate },
      async (request, reply) => {
        if (!request.query.path && !request.query.parentPath) {
          return sendApiError(reply, 400, "missing_path", "Query parameter path or parentPath is required");
        }

        const overwrite = request.query.overwrite === "true";

        if (request.query.parentPath) {
          if (overwrite) {
            return sendApiError(reply, 400, "invalid_query", "overwrite cannot be combined with parentPath");
          }
          const parentSegs = splitFsPath(request.query.parentPath);
          if (parentSegs.length < 1) {
            return sendApiError(reply, 400, "invalid_path", "Specify /<space> or /<space>/<parent-path>");
          }
          const [spaceSlug, ...parentSegments] = parentSegs;
          const space = await repos.spaces.getSpaceBySlug(spaceSlug);
          if (!space) {
            return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
          }
          if (!canWriteSpace(space, request.currentUser)) {
            return sendApiError(reply, 403, "forbidden", "You do not have permission to upload to this space");
          }

          const file = await request.file();
          if (!file) {
            return sendApiError(reply, 400, "missing_file", "Missing multipart file field");
          }

          const parentId = await ensureParentPath(
            space,
            parentSegments,
            request.currentUser!.id,
            request.query.parents === "true"
          );

          const asset = await storeUploadedAsset({
            spaceId: space.id,
            filename: file.filename || "asset",
            mimetype: file.mimetype,
            stream: file.file,
            userId: request.currentUser!.id
          });

          const node = await repos.nodes.createNode(
            {
              spaceId: space.id,
              parentId,
              kind: "asset",
              title: request.query.title?.trim() || file.filename || "asset",
              assetId: asset.id
            },
            request.currentUser!.id
          );

          const createdPath = await getNodeVirtualPath(space, node.id);
          reply.code(201);
          return { path: createdPath, node, asset, overwritten: false };
        }

        const segments = splitFsPath(request.query.path!);
        if (segments.length < 2) {
          return sendApiError(reply, 400, "invalid_path", "Specify /<space>/<file-path>");
        }

        const [spaceSlug, ...rest] = segments;
        const space = await repos.spaces.getSpaceBySlug(spaceSlug);
        if (!space) {
          return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
        }
        if (!canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to upload to this space");
        }

        const leafName = normalizeNodeName(rest[rest.length - 1]);
        if (!leafName) {
          return sendApiError(reply, 400, "invalid_name", "Invalid file name");
        }

        const existing = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
        if (existing) {
          if (!overwrite) {
            return sendApiError(reply, 409, "already_exists", `Path already exists: ${existing.path}`);
          }
          if (existing.node.kind !== "asset") {
            return sendApiError(reply, 409, "not_an_asset", `Path exists and is not an asset: ${existing.path}`);
          }
        }

        const file = await request.file();
        if (!file) {
          return sendApiError(reply, 400, "missing_file", "Missing multipart file field");
        }

        if (existing) {
          const prevAsset = existing.node.assetId
            ? await repos.assets.getAssetById(existing.node.assetId)
            : null;
          const uploadFilename = file.filename || leafName;
          const effectiveMime = inferMimeType(uploadFilename, file.mimetype);
          const stored = await app.storage.putFile({
            filename: uploadFilename,
            contentType: effectiveMime,
            stream: file.file,
            prefix: "spaces"
          });

          // 内容 sha256 与 MIME 完全未变时原地保留旧 assetId，避免外部 /api/assets/:id/raw 引用无谓失效
          if (
            prevAsset &&
            prevAsset.sha256 &&
            prevAsset.sha256 === stored.sha256 &&
            prevAsset.mimeType === effectiveMime
          ) {
            if (prevAsset.objectKey !== stored.key) {
              await app.storage.deleteFile(stored.key);
            }
            const nextTitle = request.query.title?.trim();
            const updatedNode =
              nextTitle && nextTitle !== existing.node.title
                ? (await repos.nodes.updateNode(existing.node.id, { title: nextTitle })) ?? existing.node
                : existing.node;
            return {
              path: existing.path,
              node: updatedNode,
              asset: prevAsset,
              overwritten: true,
              unchanged: true
            };
          }

          const asset = await repos.assets.createAsset({
            spaceId: space.id,
            storageDriver: stored.driver,
            bucket: stored.bucket,
            objectKey: stored.key,
            filename: uploadFilename,
            mimeType: effectiveMime,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
            width: stored.width ?? null,
            height: stored.height ?? null,
            createdBy: request.currentUser!.id
          });

          const replaced = await repos.nodes.replaceNodeAsset(existing.node.id, {
            assetId: asset.id,
            title: request.query.title?.trim() || undefined
          });
          if (!replaced) {
            await app.storage.deleteFile(asset.objectKey);
            return sendApiError(reply, 404, "not_found", `Node not found: ${existing.path}`);
          }

          for (const key of replaced.deletedObjectKeys) {
            await app.storage.deleteFile(key);
          }

          return {
            path: existing.path,
            node: replaced.node,
            asset,
            overwritten: true
          };
        }

        const parentSegments = rest.slice(0, -1);
        const parentId = await ensureParentPath(
          space,
          parentSegments,
          request.currentUser!.id,
          request.query.parents === "true"
        );

        const asset = await storeUploadedAsset({
          spaceId: space.id,
          filename: file.filename || leafName,
          mimetype: file.mimetype,
          stream: file.file,
          userId: request.currentUser!.id
        });

        const node = await repos.nodes.createNode(
          {
            spaceId: space.id,
            parentId,
            kind: "asset",
            name: leafName,
            title: request.query.title?.trim() || file.filename || leafName,
            assetId: asset.id
          },
          request.currentUser!.id
        );

        const createdPath = await getNodeVirtualPath(space, node.id);
        reply.code(201);
        return {
          path: createdPath,
          node,
          asset,
          overwritten: false
        };
      }
    );

    // POST /api/fs/move
    app.post<{ Body: unknown }>("/move", { preHandler: app.authenticate }, async (request, reply) => {
      const input = fsMoveBodySchema.parse(request.body);
      const srcSegments = splitFsPath(input.src);
      const dstSegments = splitFsPath(input.dst);

      if (srcSegments.length < 2 || dstSegments.length < 1) {
        return sendApiError(reply, 400, "invalid_path", "Invalid source or destination path");
      }

      const [srcSpaceSlug, ...srcRest] = srcSegments;
      const [dstSpaceSlug, ...dstRest] = dstSegments;

      const srcSpace = await repos.spaces.getSpaceBySlug(srcSpaceSlug);
      const dstSpace = await repos.spaces.getSpaceBySlug(dstSpaceSlug);
      if (!srcSpace) {
        return sendApiError(reply, 404, "space_not_found", `Source space not found: ${srcSpaceSlug}`);
      }
      if (!dstSpace) {
        return sendApiError(reply, 404, "space_not_found", `Target space not found: ${dstSpaceSlug}`);
      }
      if (!canWriteSpace(srcSpace, request.currentUser) || !canWriteSpace(dstSpace, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to move across these spaces");
      }

      const srcResolved = await repos.nodes.resolvePathInSpace(srcSpace.id, srcSpace.slug, srcRest);
      if (!srcResolved) {
        return sendApiError(reply, 404, "not_found", `Source path not found: ${input.src}`);
      }

      let targetParentId: string | null = null;
      let targetName = srcResolved.node.name;

      if (dstRest.length === 0) {
        // 移动到目标空间根目录，保持原名
        targetParentId = null;
      } else {
        const dstResolved = await repos.nodes.resolvePathInSpace(dstSpace.id, dstSpace.slug, dstRest);
        if (dstResolved) {
          // 目标路径已存在：若为 folder 或 doc，则移入其下并保持原名
          if (dstResolved.node.kind === "asset") {
            return sendApiError(reply, 409, "target_exists", `Destination is an existing asset: ${dstResolved.path}`);
          }
          targetParentId = dstResolved.node.id;
        } else {
          // 目标路径不存在：视作移动到父目录并改名为最后一段
          const parentSegments = dstRest.slice(0, -1);
          if (parentSegments.length > 0) {
            const parentResolved = await repos.nodes.resolvePathInSpace(dstSpace.id, dstSpace.slug, parentSegments);
            if (!parentResolved) {
              return sendApiError(reply, 404, "parent_not_found", `Destination parent not found`);
            }
            targetParentId = parentResolved.node.id;
          }
          targetName = normalizeNodeName(dstRest[dstRest.length - 1]);
          if (!targetName) {
            return sendApiError(reply, 400, "invalid_name", "Invalid target name");
          }
        }
      }

      const moved = await repos.nodes.updateNode(srcResolved.node.id, {
        spaceId: dstSpace.id,
        parentId: targetParentId,
        name: targetName
      });

      const allDstNodes = await repos.nodes.listNodesBySpace(dstSpace.id);
      const pathMap = buildNodePathMap(dstSpace.slug, allDstNodes);
      const newPath = moved ? (pathMap.get(moved.id) ?? `/${dstSpace.slug}/${moved.name}`) : input.dst;

      let warnings: string[] | undefined;
      if (
        moved &&
        srcSpace.id !== dstSpace.id &&
        srcSpace.visibility === "private" &&
        dstSpace.visibility === "public" &&
        repos.links
      ) {
        const childrenMap = new Map<string | null, SpaceNode[]>();
        for (const n of allDstNodes) {
          const arr = childrenMap.get(n.parentId) ?? [];
          arr.push(n);
          childrenMap.set(n.parentId, arr);
        }
        const byId = new Map(allDstNodes.map((n) => [n.id, n]));
        const docIds: string[] = [];
        const stack = [moved.id];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          const item = byId.get(cur);
          if (!item) continue;
          if (item.docId) docIds.push(item.docId);
          for (const ch of childrenMap.get(cur) ?? []) {
            stack.push(ch.id);
          }
        }
        const foundWarnings = await repos.links.findPrivateOutboundWarnings(docIds);
        if (foundWarnings.length > 0) {
          warnings = foundWarnings;
        }
      }

      return {
        node: moved,
        path: newPath,
        ...(warnings ? { warnings } : {})
      };
    });

    // DELETE /api/fs/rm?path=/...&recursive=true|false
    app.delete<{ Querystring: unknown }>("/rm", { preHandler: app.authenticate }, async (request, reply) => {
      const query = fsRmQuerySchema.parse(request.query);
      const segments = splitFsPath(query.path);
      if (segments.length < 2) {
        return sendApiError(reply, 400, "invalid_path", "Cannot remove root or space via fs/rm; use space delete");
      }

      const [spaceSlug, ...rest] = segments;
      const space = await repos.spaces.getSpaceBySlug(spaceSlug);
      if (!space) {
        return sendApiError(reply, 404, "space_not_found", `Space not found: ${spaceSlug}`);
      }
      if (!canWriteSpace(space, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to delete in this space");
      }

      const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, rest);
      if (!resolved) {
        return sendApiError(reply, 404, "not_found", `Path not found: ${query.path}`);
      }

      const result = await repos.nodes.deleteNode(resolved.node.id, { recursive: query.recursive });
      for (const key of result.deletedObjectKeys) {
        await app.storage.deleteFile(key);
      }

      return { ok: result.deleted, path: resolved.path };
    });
  };
}

export const fsRoutes = createFsRoutes();
