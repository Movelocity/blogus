import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { sendApiError } from "../http/errors.js";
import { DrizzleSpaceNodeRepository, type SpaceNodeRepository } from "../repositories/space-nodes.js";
import { canWriteSpace, DrizzleSpaceRepository, type SpaceRepository } from "../repositories/spaces.js";
import { createNodeSchema, updateNodeSchema } from "../schema/spaces.js";

export interface NodeRouteRepositories {
  spaces: SpaceRepository;
  nodes: SpaceNodeRepository;
}

type NodeRepoFactory = (app: FastifyInstance) => NodeRouteRepositories;

export function createNodeRoutes(
  createRepos: NodeRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    nodes: new DrizzleSpaceNodeRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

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
        if (input.spaceId && input.spaceId !== existing.spaceId) {
          const targetSpace = await repos.spaces.getSpaceById(input.spaceId);
          if (!targetSpace) {
            return sendApiError(reply, 404, "space_not_found", "Target space not found");
          }
          if (!canWriteSpace(targetSpace, request.currentUser)) {
            return sendApiError(reply, 403, "forbidden", "You do not have permission to write to target space");
          }
        }

        const node = await repos.nodes.updateNode(request.params.id, input);
        return { node };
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
