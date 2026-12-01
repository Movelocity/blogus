import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { DrizzleDocumentRepository, type DocumentRepository } from "../repositories/documents.js";
import { listPublicDocumentsQuerySchema, publicCalendarQuerySchema } from "../schema/spaces.js";

type PublicDocRepoFactory = (app: FastifyInstance) => DocumentRepository;

export function createPublicRoutes(
  createRepo: PublicDocRepoFactory = (app) => new DrizzleDocumentRepository(app.db)
): FastifyPluginAsync {
  return async (app) => {
    const documents = createRepo(app);

    app.get<{ Querystring: unknown }>("/documents", async (request) => {
      const query = listPublicDocumentsQuerySchema.parse(request.query);
      const list = await documents.listPublicDocuments({
        spaceSlug: query.space,
        tag: query.tag,
        q: query.q,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset
      });
      return { documents: list };
    });

    app.get<{ Querystring: unknown }>("/calendar", async (request) => {
      const query = publicCalendarQuerySchema.parse(request.query);
      return documents.listPublicCalendarByMonth(query.year, query.month);
    });
  };
}

export const publicRoutes = createPublicRoutes();
