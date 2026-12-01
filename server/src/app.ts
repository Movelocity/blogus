import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { sql } from "drizzle-orm";
import Fastify from "fastify";
import { config } from "./config.js";
import { apiErrorHandler } from "./http/errors.js";
import { authPlugin } from "./plugins/auth.js";
import { dbPlugin } from "./plugins/db.js";
import { serveClientPlugin } from "./plugins/serve-client.js";
import { storagePlugin } from "./plugins/storage.js";
import { assetRoutes } from "./routes/assets.js";
import { authRoutes } from "./routes/auth.js";
import { documentRoutes } from "./routes/documents.js";
import { folderRoutes } from "./routes/folders.js";
import { fsRoutes } from "./routes/fs.js";
import { nodeRoutes } from "./routes/nodes.js";
import { noteRoutes } from "./routes/notes.js";
import { postRoutes } from "./routes/posts.js";
import { publicRoutes } from "./routes/public.js";
import { spaceRoutes } from "./routes/spaces.js";
import { textCardRoutes } from "./routes/text-cards.js";
import { uploadRoutes } from "./routes/upload.js";

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info"
    }
  });
  app.setErrorHandler(apiErrorHandler);

  await app.register(cors, {
    credentials: true,
    origin: config.nodeEnv === "development" ? true : config.server.clientOrigin
  });
  await app.register(multipart, {
    limits: {
      fileSize: config.upload.maxSizeMb * 1024 * 1024
    }
  });

  await app.register(dbPlugin);
  await app.register(storagePlugin);
  await app.register(authPlugin);

  app.get("/api/health", async (_request, reply) => {
    const dbOk = await app.db
      .execute(sql`SELECT 1`)
      .then(() => true)
      .catch(() => false);

    const storage = await app.storage.check();

    const ok = dbOk && storage.ok;
    const body = {
      ok,
      service: "blogus-api",
      db: dbOk ? "connected" : "disconnected",
      storage
    };

    return reply.status(ok ? 200 : 503).send(body);
  });

  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(spaceRoutes, { prefix: "/api/spaces" });
  await app.register(nodeRoutes, { prefix: "/api/nodes" });
  await app.register(documentRoutes, { prefix: "/api/documents" });
  await app.register(assetRoutes, { prefix: "/api/assets" });
  await app.register(fsRoutes, { prefix: "/api/fs" });
  await app.register(publicRoutes, { prefix: "/api/public" });
  await app.register(folderRoutes, { prefix: "/api/folders" });
  await app.register(noteRoutes, { prefix: "/api/notes" });
  await app.register(textCardRoutes, { prefix: "/api/text-cards" });
  await app.register(postRoutes, { prefix: "/api/posts" });
  await app.register(uploadRoutes, { prefix: "/api/upload" });

  if (config.server.serveClient) {
    await app.register(serveClientPlugin);
  }

  return app;
}
