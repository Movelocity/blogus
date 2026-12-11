import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { serveClientPlugin } from "./serve-client.js";

const clientDist = resolve(import.meta.dirname, "../../../client/dist");

test("serveClientPlugin serves root, SPA routes with AI hints, and 404 JSON for unknown /api routes", async (t) => {
  if (!existsSync(clientDist)) {
    t.skip("client/dist not built");
    return;
  }

  const app = Fastify();
  await app.register(serveClientPlugin);

  const rootRes = await app.inject({ method: "GET", url: "/" });
  assert.equal(rootRes.statusCode, 200);
  assert.match(rootRes.headers["content-type"] ?? "", /text\/html/);
  assert.match(rootRes.body, /name="ai-api-endpoint"/);

  const indexRes = await app.inject({ method: "GET", url: "/index.html" });
  assert.equal(indexRes.statusCode, 200);
  assert.match(indexRes.body, /name="ai-api-endpoint"/);

  const docRes = await app.inject({ method: "GET", url: "/spaces/blog/92d4ko/85oixd" });
  assert.equal(docRes.statusCode, 200);
  assert.match(docRes.body, /\/api\/spaces\/blog\/resolve\?path=%2F92d4ko%2F85oixd/);

  const apiRes = await app.inject({ method: "GET", url: "/api/does-not-exist" });
  assert.equal(apiRes.statusCode, 404);
  assert.equal(apiRes.json().error, "not_found");

  await app.close();
});
