import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { sendApiError } from "../http/errors.js";
import { DrizzleAssetRepository, type AssetRepository } from "../repositories/assets.js";
import { DrizzleNodeLinkRepository, type NodeLinkRepository } from "../repositories/node-links.js";
import { buildNodePathMap, DrizzleSpaceNodeRepository, type SpaceNodeRepository } from "../repositories/space-nodes.js";
import { canReadSpace, canWriteSpace, DrizzleSpaceRepository, type SpaceRepository } from "../repositories/spaces.js";
import { createNodeSchema, updateNodeSchema } from "../schema/spaces.js";
import { sendAssetRawResponse } from "./assets.js";

export interface NodeRouteRepositories {
  spaces: SpaceRepository;
  nodes: SpaceNodeRepository;
  assets?: AssetRepository;
  links?: NodeLinkRepository;
}

type NodeRepoFactory = (app: FastifyInstance) => NodeRouteRepositories;

function collectMovedDocIds(allNodes: Array<{ id: string; parentId: string | null; docId?: string }>, rootId: string): string[] {
  const childrenMap = new Map<string | null, Array<{ id: string; docId?: string }>>();
  for (const n of allNodes) {
    const arr = childrenMap.get(n.parentId) ?? [];
    arr.push(n);
    childrenMap.set(n.parentId, arr);
  }
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  const docIds: string[] = [];
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const item = byId.get(cur);
    if (!item) continue;
    if (item.docId) docIds.push(item.docId);
    for (const ch of childrenMap.get(cur) ?? []) {
      stack.push(ch.id);
    }
  }
  return docIds;
}

export function createNodeRoutes(
  createRepos: NodeRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    nodes: new DrizzleSpaceNodeRepository(app.db),
    assets: new DrizzleAssetRepository(app.db),
    links: new DrizzleNodeLinkRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

    app.get<{ Params: { id: string } }>(
      "/:id/locate",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const node = await repos.nodes.getNodeById(request.params.id);
        if (!node) {
          return sendApiError(reply, 404, "node_not_found", "Node not found");
        }
        const space = await repos.spaces.getSpaceById(node.spaceId);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "node_not_found", "Node not found");
        }
        const allNodes = await repos.nodes.listNodesBySpace(space.id);
        const pathMap = buildNodePathMap(space.slug, allNodes);
        const path = pathMap.get(node.id) ?? `/${space.slug}/${node.name}`;
        return {
          node,
          spaceSlug: space.slug,
          path
        };
      }
    );

    app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
      "/:id/raw",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        if (!repos.assets) {
          return sendApiError(reply, 404, "asset_not_found", "Asset repository unavailable");
        }
        const node = await repos.nodes.getNodeById(request.params.id);
        if (!node || node.kind !== "asset" || !node.assetId) {
          return sendApiError(reply, 404, "asset_not_found", "Asset node not found");
        }
        const space = await repos.spaces.getSpaceById(node.spaceId);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "asset_not_found", "Asset node not found");
        }
        const asset = await repos.assets.getAssetById(node.assetId);
        if (!asset) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }
        return sendAssetRawResponse(app, request, reply, asset, space.visibility === "public", {
          download: request.query.download === "1",
          mutableCache: true
        });
      }
    );

    app.post<{ Body: unknown }>("/", { preHandler: app.authenticate }, async (request, reply) => {
      const input = createNodeSchema.parse(request.body);
      const space = await repos.spaces.getSpaceById(input.spaceId);
      if (!space) {
        return sendApiError(reply, 404, "space_not_found", "Space not found");
      }
      if (!canWriteSpace(space, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to write to this space");
      }

      const node = await repos.nodes.createNode(input, request.currentUser!.id);
      reply.code(201);
      return { node };
    });

    app.patch<{ Params: { id: string }; Body: unknown }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.nodes.getNodeById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "node_not_found", "Node not found");
        }

        const sourceSpace = await repos.spaces.getSpaceById(existing.spaceId);
        if (!sourceSpace || !canWriteSpace(sourceSpace, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to modify this node");
        }

        const input = updateNodeSchema.parse(request.body);
        let movingPrivateToPublic = false;
        if (input.spaceId && input.spaceId !== existing.spaceId) {
          const targetSpace = await repos.spaces.getSpaceById(input.spaceId);
          if (!targetSpace) {
            return sendApiError(reply, 404, "space_not_found", "Target space not found");
          }
          if (!canWriteSpace(targetSpace, request.currentUser)) {
            return sendApiError(reply, 403, "forbidden", "You do not have permission to write to target space");
          }
          movingPrivateToPublic =
            sourceSpace.visibility === "private" && targetSpace.visibility === "public";
        }

        const node = await repos.nodes.updateNode(request.params.id, input);
        let warnings: string[] | undefined;
        if (movingPrivateToPublic && node && repos.links) {
          const dstNodes = await repos.nodes.listNodesBySpace(node.spaceId);
          const docIds = collectMovedDocIds(dstNodes, node.id);
          const foundWarnings = await repos.links.findPrivateOutboundWarnings(docIds);
          if (foundWarnings.length > 0) {
            warnings = foundWarnings;
          }
        }
        return { node, ...(warnings ? { warnings } : {}) };
      }
    );

    app.delete<{ Params: { id: string }; Querystring: { recursive?: string } }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.nodes.getNodeById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "node_not_found", "Node not found");
        }

        const space = await repos.spaces.getSpaceById(existing.spaceId);
        if (!space || !canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to delete this node");
        }

        const recursive = request.query.recursive === "true";
        const result = await repos.nodes.deleteNode(request.params.id, { recursive });

        for (const key of result.deletedObjectKeys) {
          await app.storage.deleteFile(key);
        }

        return { ok: result.deleted };
      }
    );
  };
}

export const nodeRoutes = createNodeRoutes();
