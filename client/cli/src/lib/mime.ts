import { extname } from "node:path";

export const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".json": "application/json",
  ".xml": "application/xml",
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".csv": "text/csv",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".zip": "application/zip"
};

const COMPRESSIBLE_RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".bmp"]);

export function guessMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function isCompressibleRasterImage(filePath: string): boolean {
  return COMPRESSIBLE_RASTER_EXTS.has(extname(filePath).toLowerCase());
}

export function isImageFile(filePath: string): boolean {
  return guessMimeType(filePath).startsWith("image/");
}

export function isHtmlFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ext === ".html" || ext === ".htm";
}
