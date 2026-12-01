import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { sendApiError } from "../http/errors.js";
import { DrizzleAssetRepository, type AssetRepository } from "../repositories/assets.js";
import { DrizzleDocumentRepository, type DocumentRepository } from "../repositories/documents.js";
import {
  buildNodeTree,
  DrizzleSpaceNodeRepository,
  splitFsPath,
  type SpaceNodeRepository
} from "../repositories/space-nodes.js";
import {
  canReadSpace,
  canWriteSpace,
  DrizzleSpaceRepository,
  type SpaceRepository
} from "../repositories/spaces.js";
import { createSpaceSchema, updateSpaceSchema } from "../schema/spaces.js";

export interface SpaceRouteRepositories {
  spaces: SpaceRepository;
  nodes: SpaceNodeRepository;
  documents: DocumentRepository;
  assets: AssetRepository;
}

type SpaceRepoFactory = (app: FastifyInstance) => SpaceRouteRepositories;

export function createSpaceRoutes(
  createRepos: SpaceRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    nodes: new DrizzleSpaceNodeRepository(app.db),
    documents: new DrizzleDocumentRepository(app.db),
    assets: new DrizzleAssetRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

    app.get("/", { preHandler: app.optionalAuthenticate }, async (request) => {
      const list = await repos.spaces.listSpaces(request.currentUser);
      return { spaces: list };
    });

    app.get<{ Params: { slug: string } }>(
      "/:slug",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const space = await repos.spaces.getSpaceBySlug(request.params.slug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "space_not_found", "Space not found");
        }
        return { space };
      }
    );

    app.get<{ Params: { slug: string } }>(
      "/:slug/tree",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const space = await repos.spaces.getSpaceBySlug(request.params.slug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "space_not_found", "Space not found");
        }

        const includeUnpublished = canWriteSpace(space, request.currentUser);
        const nodes = await repos.nodes.listNodesBySpace(space.id, { includeUnpublished });
        const tree = buildNodeTree(space.slug, nodes);

        return { space, tree };
      }
    );

    app.get<{ Params: { slug: string }; Querystring: { path?: string } }>(
      "/:slug/resolve",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const space = await repos.spaces.getSpaceBySlug(request.params.slug);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "space_not_found", "Space not found");
        }

        const segments = splitFsPath(request.query.path ?? "");
        const includeUnpublished = canWriteSpace(space, request.currentUser);

        if (segments.length === 0) {
          const nodes = await repos.nodes.listNodesBySpace(space.id, { includeUnpublished });
          return {
            space,
            node: null,
            ancestors: [],
            path: `/${space.slug}`,
            children: nodes.filter((n) => n.parentId === null)
          };
        }

        const resolved = await repos.nodes.resolvePathInSpace(space.id, space.slug, segments, {
          includeUnpublished
        });
        if (!resolved) {
          return sendApiError(reply, 404, "node_not_found", "Node not found");
        }

        const allNodes = await repos.nodes.listNodesBySpace(space.id, { includeUnpublished });
        const children = allNodes.filter((n) => n.parentId === resolved.node.id);
        const document = resolved.node.docId ? await repos.documents.getDocumentById(resolved.node.docId) : null;
        const asset = resolved.node.assetId ? await repos.assets.getAssetById(resolved.node.assetId) : null;

        return {
          space,
          node: resolved.node,
          ancestors: resolved.ancestors,
          path: resolved.path,
          children,
          ...(document ? { document } : {}),
          ...(asset ? { asset } : {})
        };
      }
    );

    app.post<{ Body: unknown }>("/", { preHandler: app.authenticate }, async (request, reply) => {
      const input = createSpaceSchema.parse(request.body);
      const space = await repos.spaces.createSpace(request.currentUser!.id, input);
      reply.code(201);
      return { space };
    });

    app.patch<{ Params: { id: string }; Body: unknown }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.spaces.getSpaceById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "space_not_found", "Space not found");
        }
        if (!canWriteSpace(existing, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to modify this space");
        }

        const input = updateSpaceSchema.parse(request.body);
        const space = await repos.spaces.updateSpace(request.params.id, input);
        return { space };
      }
    );

    app.delete<{ Params: { id: string } }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.spaces.getSpaceById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "space_not_found", "Space not found");
        }
        if (!canWriteSpace(existing, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to delete this space");
        }

        const spaceAssets = await repos.assets.listAssetsBySpace(existing.id);
        await repos.spaces.deleteSpace(existing.id);

        for (const asset of spaceAssets) {
          await app.storage.deleteFile(asset.objectKey);
        }

        return { ok: true };
      }
    );
  };
}

export const spaceRoutes = createSpaceRoutes();
