import assert from "node:assert/strict";
import test from "node:test";
import { buildSpaApiHint, injectAiApiHintIntoHtml } from "./spa-ai-hint.js";

test("buildSpaApiHint builds resolve and tree endpoints for space documents", () => {
  const hint = buildSpaApiHint("/spaces/blog/92d4ko/85oixd?from=share");
  assert.equal(hint.apiEndpoint, "/api/spaces/blog/resolve?path=%2F92d4ko%2F85oixd");
  assert.equal(hint.extraEndpoint, "/api/spaces/blog/tree");
  assert.match(hint.instructions, /document\.content/);
});

test("buildSpaApiHint builds locate endpoint for /n/:nodeId", () => {
  const hint = buildSpaApiHint("/n/1c97dc0f-ad94-46df-87ac-312e4b986077");
  assert.equal(hint.apiEndpoint, "/api/nodes/1c97dc0f-ad94-46df-87ac-312e4b986077/locate");
});

test("injectAiApiHintIntoHtml injects meta/link tags and escapes untrusted URL characters", () => {
  const template = "<html><head><title>Blogus</title></head><body><div id=\"root\"></div></body></html>";
  const output = injectAiApiHintIntoHtml(template, "/spaces/blog/foo\"--><script>alert(1)</script>");

  assert.match(output, /<link rel="alternate" type="application\/json" href="\/api\/spaces\/blog\/resolve\?path=.*?" \/>/);
  assert.match(output, /<meta name="ai-api-endpoint" content="\/api\/spaces\/blog\/resolve\?path=.*?" \/>/);
  assert.match(output, /<noscript data-ai-hint="true">/);
  assert.equal(output.includes("<script>alert(1)</script>"), false);
});
