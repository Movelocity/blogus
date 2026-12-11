import fastifyStatic from "@fastify/static";
import fp from "fastify-plugin";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { injectAiApiHintIntoHtml } from "../lib/spa-ai-hint.js";

export const serveClientPlugin = fp(async (app) => {
  const clientDist = resolve(import.meta.dirname, "../../../client/dist");

  if (!existsSync(clientDist)) {
    app.log.warn(`client dist not found at ${clientDist}, skipping static serving`);
    return;
  }

  const indexHtml = await readFile(resolve(clientDist, "index.html"), "utf8");

  await app.register(fastifyStatic, {
    root: clientDist,
    index: false,
    decorateReply: false
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (request.url === "/api" || request.url.startsWith("/api/")) {
      return reply.code(404).send({
        error: "not_found",
        message: "API route not found"
      });
    }
    const html = injectAiApiHintIntoHtml(indexHtml, request.url);
    return reply.type("text/html; charset=utf-8").send(html);
  });
});
