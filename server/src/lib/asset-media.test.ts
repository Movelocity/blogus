import assert from "node:assert/strict";
import test from "node:test";
import {
  extractReferencedAssetIds,
  inferMimeType,
  parseImageDimensions
} from "./asset-media.js";

test("inferMimeType resolves HTML, WebP, JS, CSS, and fonts when client sends application/octet-stream", () => {
  assert.equal(inferMimeType("galactic-coordinates.html", "application/octet-stream"), "text/html");
  assert.equal(inferMimeType("index.HTM", undefined), "text/html");
  assert.equal(inferMimeType("dust-ridge.webp", "application/octet-stream"), "image/webp");
  assert.equal(inferMimeType("scene.mjs", ""), "text/javascript");
  assert.equal(inferMimeType("GeistMono.woff2", "application/octet-stream"), "font/woff2");
  // Preserves explicit non-generic MIME types
  assert.equal(inferMimeType("custom.bin", "image/png; charset=binary"), "image/png");
});

test("parseImageDimensions extracts pixel width and height for PNG, GIF, WebP (VP8/VP8L/VP8X), and JPEG", () => {
  // 1. PNG (1440 x 810)
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(16, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(1440, 16);
  png.writeUInt32BE(810, 20);
  assert.deepEqual(parseImageDimensions(png), { width: 1440, height: 810 });

  // 2. GIF89a (640 x 480)
  const gif = Buffer.alloc(12);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(640, 6);
  gif.writeUInt16LE(480, 8);
  assert.deepEqual(parseImageDimensions(gif), { width: 640, height: 480 });

  // 3. WebP VP8 lossy (1080 x 810)
  const vp8 = Buffer.alloc(30);
  vp8.write("RIFF", 0, "ascii");
  vp8.write("WEBP", 8, "ascii");
  vp8.write("VP8 ", 12, "ascii");
  vp8[23] = 0x9d;
  vp8[24] = 0x01;
  vp8[25] = 0x2a;
  vp8.writeUInt16LE(1080, 26);
  vp8.writeUInt16LE(810, 28);
  assert.deepEqual(parseImageDimensions(vp8), { width: 1080, height: 810 });

  // 4. WebP VP8X extended (1280 x 649)
  const vp8x = Buffer.alloc(30);
  vp8x.write("RIFF", 0, "ascii");
  vp8x.write("WEBP", 8, "ascii");
  vp8x.write("VP8X", 12, "ascii");
  vp8x.writeUIntLE(1280 - 1, 24, 3);
  vp8x.writeUIntLE(649 - 1, 27, 3);
  assert.deepEqual(parseImageDimensions(vp8x), { width: 1280, height: 649 });

  // 5. JPEG SOF0 (1920 x 1080)
  const jpeg = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 dummy 4-byte segment
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0x03 // SOF0: height=1080 (0x0438), width=1920 (0x0780)
  ]);
  assert.deepEqual(parseImageDimensions(jpeg), { width: 1920, height: 1080 });

  assert.equal(parseImageDimensions(Buffer.from("<html>not an image</html>")), null);
});

test("extractReferencedAssetIds collects asset UUIDs across Markdown, full URLs, cover, and Lexical JSON", () => {
  const idA = "af74f6e2-dfc6-445c-837c-499510bdafb0";
  const idB = "abb228b2-ea35-413d-b14c-5037238480e7";
  const idC = "a26e7490-f4ee-4a25-8fb5-731a58b61965";
  const idD = "7bf37961-7387-4b26-9a56-fc07aa84c51a";

  const ids = extractReferencedAssetIds({
    content: `![dust](/api/assets/${idA}/raw)\n![vlbi](https://hollway.top/api/assets/${idB.toUpperCase()}/raw)`,
    coverImageUrl: `/api/assets/${idC}/raw`,
    richContent: { root: { children: [{ type: "image", src: `/api/assets/${idD}/raw` }] } }
  });

  assert.deepEqual(ids.sort(), [idA, idB, idC, idD].sort());
});
