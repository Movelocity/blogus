import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { sendApiError } from "../http/errors.js";
import { DrizzleDocumentRepository, type DocumentRepository } from "../repositories/documents.js";
import { canReadSpace, canWriteSpace, DrizzleSpaceRepository, type SpaceRepository } from "../repositories/spaces.js";
import { updateDocumentSchema } from "../schema/spaces.js";

export interface DocumentRouteRepositories {
  spaces: SpaceRepository;
  documents: DocumentRepository;
}

type DocumentRepoFactory = (app: FastifyInstance) => DocumentRouteRepositories;

export function createDocumentRoutes(
  createRepos: DocumentRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    documents: new DrizzleDocumentRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

    app.get<{ Params: { id: string } }>(
      "/:id",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const doc = await repos.documents.getDocumentById(request.params.id);
        if (!doc) {
          return sendApiError(reply, 404, "document_not_found", "Document not found");
        }

        const space = await repos.spaces.getSpaceById(doc.spaceId);
        if (!space || !canReadSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "document_not_found", "Document not found");
        }

        if (doc.status !== "published" && !canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 404, "document_not_found", "Document not found");
        }

        return { document: doc };
      }
    );

    app.patch<{ Params: { id: string }; Body: unknown }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.documents.getDocumentById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "document_not_found", "Document not found");
        }

        const space = await repos.spaces.getSpaceById(existing.spaceId);
        if (!space || !canWriteSpace(space, request.currentUser)) {
          return sendApiError(reply, 403, "forbidden", "You do not have permission to edit this document");
        }

        const input = updateDocumentSchema.parse(request.body);
        const document = await repos.documents.updateDocument(request.params.id, input);
        return { document };
      }
    );
  };
}

export const documentRoutes = createDocumentRoutes();
