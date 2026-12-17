import { extname } from "node:path";

const EXT_TO_MIME: Record<string, string> = {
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
  ".json": "application/json",
  ".xml": "application/xml",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".pdf": "application/pdf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".zip": "application/zip"
};

/**
 * 归一化上传文件的 MIME 类型：当客户端未传或仅传了通用 application/octet-stream 时，按扩展名推断准确类型。
 */
export function inferMimeType(filename: string, providedMime?: string | null): string {
  const cleaned = (providedMime ?? "").split(";")[0].trim().toLowerCase();
  if (cleaned && cleaned !== "application/octet-stream") {
    return cleaned;
  }
  const ext = extname(filename).toLowerCase();
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

export interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * 零外部依赖解析常见栅格图（PNG / GIF / WebP / JPEG）头部像素宽高；仅需文件前 64KB 字节。
 */
export function parseImageDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR at offset 16..23
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // 2. GIF: "GIF87a" or "GIF89a"
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // 3. WebP: "RIFF" .... "WEBP"
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8L" && buf[20] === 0x2f) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8X") {
      const width = 1 + buf.readUIntLE(24, 3);
      const height = 1 + buf.readUIntLE(27, 3);
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // 4. JPEG: FF D8 ... SOF markers (C0..C3, C5..C7, C9..CB, CD..CF)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;

      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLength = buf.readUInt16BE(offset);
      if (segLength < 2) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (offset + 7 <= buf.length) {
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        break;
      }
      offset += segLength;
    }
  }

  return null;
}

const ASSET_RAW_URL_REGEX =
  /\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/raw\b/gi;

/**
 * 从文档正文（Markdown）、富文本 JSON、封面图 URL 与显式传入列表中提取所有引用的空间资产 UUID。
 */
export function extractReferencedAssetIds(options: {
  content?: string;
  coverImageUrl?: string | null;
  richContent?: unknown;
  explicitAssetIds?: string[];
}): string[] {
  const found = new Set<string>();

  if (options.explicitAssetIds) {
    for (const id of options.explicitAssetIds) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        found.add(id.toLowerCase());
      }
    }
  }

  const scanString = (str?: string | null) => {
    if (!str) return;
    for (const match of str.matchAll(ASSET_RAW_URL_REGEX)) {
      found.add(match[1].toLowerCase());
    }
  };

  scanString(options.content);
  scanString(options.coverImageUrl);
  if (options.richContent !== undefined && options.richContent !== null) {
    try {
      scanString(typeof options.richContent === "string" ? options.richContent : JSON.stringify(options.richContent));
    } catch {
      // Ignore non-serializable structures
    }
  }

  return Array.from(found);
}
