import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import { guessMimeType, isCompressibleRasterImage } from "./mime.js";

const execFileAsync = promisify(execFile);

export interface CompressOptions {
  compress?: boolean;
  /** 最大像素宽度（超过时按比例缩小，绝不放大；默认 1600） */
  maxWidth?: number;
  /** WebP 质量 1-100（默认 82） */
  quality?: number;
  /** 小于该字节数且宽度未超限时跳过重编码（默认 48 KB） */
  minBytesToCompress?: number;
}

export interface PreparedUploadPayload {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  sha256: string;
  originalBytes: number;
  compressed: boolean;
}

let cwebpAvailablePromise: Promise<boolean> | null = null;

async function hasCwebpBinary(): Promise<boolean> {
  if (!cwebpAvailablePromise) {
    cwebpAvailablePromise = execFileAsync("cwebp", ["-version"])
      .then(() => true)
      .catch(() => false);
  }
  return cwebpAvailablePromise;
}

function readRasterWidth(buf: Buffer): number | null {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return buf.readUInt32BE(16);
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        return buf.readUInt16BE(offset + 5);
      }
      offset += segLen;
    }
  }
  return null;
}

export function computeSha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export async function prepareUploadPayload(
  localFile: string,
  options: CompressOptions = {}
): Promise<PreparedUploadPayload> {
  const originalBuffer = await readFile(localFile);
  const originalBytes = originalBuffer.length;
  const origName = basename(localFile);
  const origMime = guessMimeType(localFile);

  if (!options.compress || !isCompressibleRasterImage(localFile)) {
    return {
      buffer: originalBuffer,
      filename: origName,
      mimeType: origMime,
      sha256: computeSha256(originalBuffer),
      originalBytes,
      compressed: false
    };
  }

  const maxWidth = Math.max(320, options.maxWidth ?? 1600);
  const quality = Math.min(100, Math.max(30, options.quality ?? 82));
  const minBytes = options.minBytesToCompress ?? 48 * 1024;
  const detectedWidth = readRasterWidth(originalBuffer);
  const needsResize = detectedWidth !== null && detectedWidth > maxWidth;

  if (originalBytes < minBytes && !needsResize) {
    return {
      buffer: originalBuffer,
      filename: origName,
      mimeType: origMime,
      sha256: computeSha256(originalBuffer),
      originalBytes,
      compressed: false
    };
  }

  if (!(await hasCwebpBinary())) {
    return {
      buffer: originalBuffer,
      filename: origName,
      mimeType: origMime,
      sha256: computeSha256(originalBuffer),
      originalBytes,
      compressed: false
    };
  }

  const tempOut = join(tmpdir(), `blogus-cli-${randomUUID()}.webp`);
  try {
    const args = ["-q", String(quality), "-m", "6"];
    if (needsResize) {
      args.push("-resize", String(maxWidth), "0");
    }
    args.push(localFile, "-o", tempOut);
    await execFileAsync("cwebp", args);

    const webpBuffer = await readFile(tempOut);
    if (webpBuffer.length > 0 && (needsResize || webpBuffer.length < originalBytes * 0.95)) {
      const baseNoExt = origName.slice(0, origName.length - extname(origName).length) || "image";
      return {
        buffer: webpBuffer,
        filename: `${baseNoExt}.webp`,
        mimeType: "image/webp",
        sha256: computeSha256(webpBuffer),
        originalBytes,
        compressed: true
      };
    }
  } catch {
    // Fallback cleanly to original file on cwebp failure
  } finally {
    await rm(tempOut, { force: true }).catch(() => undefined);
  }

  return {
    buffer: originalBuffer,
    filename: origName,
    mimeType: origMime,
    sha256: computeSha256(originalBuffer),
    originalBytes,
    compressed: false
  };
}
