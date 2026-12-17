import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client,
  type PutObjectCommandInput
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import fastifyStatic from "@fastify/static";
import fp from "fastify-plugin";
import { config, getMinioEndpointUrl } from "../config.js";
import { parseImageDimensions } from "../lib/asset-media.js";

export interface PutFileInput {
  filename: string;
  contentType?: string;
  stream: Readable;
  /** 对象键前缀；空间资产使用 "spaces"，受控访问不走公开静态托管 */
  prefix?: string;
}

export interface StoredFile {
  driver: "local" | "minio";
  bucket: string;
  key: string;
  url: string;
  sizeBytes: number;
  sha256: string;
  width?: number;
  height?: number;
}

export interface GetFileResult {
  stream: Readable;
  contentType?: string;
  sizeBytes?: number;
}

function cleanFilename(filename: string) {
  return filename.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "file";
}

function createObjectKey(filename: string, prefix = "uploads") {
  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const id = createHash("sha1").update(`${randomUUID()}:${filename}`).digest("hex").slice(0, 16);
  const key = `${yyyy}/${mm}/${id}-${cleanFilename(filename)}`;
  return prefix ? `${prefix}/${key}` : key;
}

function isInsideDirectory(parent: string, child: string) {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

const MAX_HEADER_SNIFF_BYTES = 65536;

function createMeterTransform() {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const headerChunks: Buffer[] = [];
  let headerBytes = 0;

  const transform = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.length;
      hash.update(buf);
      if (headerBytes < MAX_HEADER_SNIFF_BYTES) {
        const take = Math.min(buf.length, MAX_HEADER_SNIFF_BYTES - headerBytes);
        headerChunks.push(buf.subarray(0, take));
        headerBytes += take;
      }
      callback(null, buf);
    }
  });

  return {
    transform,
    getStats() {
      const dims = headerBytes > 0 ? parseImageDimensions(Buffer.concat(headerChunks)) : null;
      return {
        sizeBytes,
        sha256: hash.digest("hex"),
        ...(dims ? { width: dims.width, height: dims.height } : {})
      };
    }
  };
}

export const storagePlugin = fp(async (app) => {
  if (config.storage.driver === "local") {
    const uploadRoot = resolve(config.storage.uploadDir);
    const publicPath = config.storage.publicPath.endsWith("/")
      ? config.storage.publicPath
      : `${config.storage.publicPath}/`;

    await mkdir(uploadRoot, { recursive: true });
    await app.register(fastifyStatic, {
      root: uploadRoot,
      prefix: publicPath,
      decorateReply: false,
      // 空间资产统一存放于 spaces/ 前缀下，禁止绕过鉴权走静态直链
      allowedPath: (pathName) => !pathName.startsWith("/spaces/") && pathName !== "/spaces"
    });

    app.decorate("storage", {
      async putFile(input: PutFileInput): Promise<StoredFile> {
        const key = createObjectKey(input.filename, input.prefix ?? "");
        const destination = resolve(uploadRoot, key);
        if (!isInsideDirectory(uploadRoot, destination)) {
          throw new Error("Invalid upload destination");
        }

        await mkdir(dirname(destination), { recursive: true });
        const meter = createMeterTransform();
        await pipeline(input.stream, meter.transform, createWriteStream(destination));
        const { sizeBytes, sha256, width, height } = meter.getStats();

        return {
          driver: "local",
          bucket: "local",
          key,
          url: `${config.storage.publicPath.replace(/\/$/, "")}/${key}`,
          sizeBytes,
          sha256,
          width,
          height
        };
      },
      async getFileStream(key: string): Promise<GetFileResult | null> {
        const target = resolve(uploadRoot, key);
        if (!isInsideDirectory(uploadRoot, target)) {
          return null;
        }
        try {
          const info = await stat(target);
          if (!info.isFile()) {
            return null;
          }
          return {
            stream: createReadStream(target),
            sizeBytes: info.size
          };
        } catch {
          return null;
        }
      },
      async deleteFile(key: string): Promise<void> {
        const target = resolve(uploadRoot, key);
        if (!isInsideDirectory(uploadRoot, target)) {
          return;
        }
        await unlink(target).catch(() => undefined);
      },
      async check() {
        return { ok: true as const, driver: "local" as const };
      }
    });
    return;
  }

  const endpoint = getMinioEndpointUrl();
  const s3 = new S3Client({
    credentials: {
      accessKeyId: config.minio.accessKey,
      secretAccessKey: config.minio.secretKey
    },
    endpoint,
    forcePathStyle: true,
    region: "us-east-1"
  });

  let ensureBucketPromise: Promise<void> | undefined;

  async function ensureBucket() {
    ensureBucketPromise ??= s3
      .send(new HeadBucketCommand({ Bucket: config.minio.bucket }))
      .then(() => undefined)
      .catch(async () => {
        await s3.send(new CreateBucketCommand({ Bucket: config.minio.bucket }));
      });
    return ensureBucketPromise;
  }

  app.decorate("storage", {
    async putFile(input: PutFileInput): Promise<StoredFile> {
      await ensureBucket();
      const key = createObjectKey(input.filename, input.prefix ?? "uploads");
      const meter = createMeterTransform();
      input.stream.pipe(meter.transform);

      const uploadInput: PutObjectCommandInput = {
        Bucket: config.minio.bucket,
        Key: key,
        Body: meter.transform,
        ContentType: input.contentType ?? "application/octet-stream"
      };

      await new Upload({
        client: s3,
        params: uploadInput,
        queueSize: 4,
        partSize: Math.max(config.upload.chunkSizeMb, 5) * 1024 * 1024
      }).done();

      const { sizeBytes, sha256, width, height } = meter.getStats();

      return {
        driver: "minio",
        bucket: config.minio.bucket,
        key,
        url: `${endpoint}/${config.minio.bucket}/${key}`,
        sizeBytes,
        sha256,
        width,
        height
      };
    },
    async getFileStream(key: string): Promise<GetFileResult | null> {
      try {
        await ensureBucket();
        const res = await s3.send(
          new GetObjectCommand({
            Bucket: config.minio.bucket,
            Key: key
          })
        );
        if (!res.Body) {
          return null;
        }
        return {
          stream: res.Body as Readable,
          contentType: res.ContentType,
          sizeBytes: res.ContentLength
        };
      } catch {
        return null;
      }
    },
    async deleteFile(key: string): Promise<void> {
      try {
        await ensureBucket();
        await s3.send(
          new DeleteObjectCommand({
            Bucket: config.minio.bucket,
            Key: key
          })
        );
      } catch {
        // Ignore missing object on delete
      }
    },
    async check() {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: config.minio.bucket }));
        return { ok: true as const, driver: "minio" as const, bucket: config.minio.bucket };
      } catch {
        return { ok: false as const, driver: "minio" as const, bucket: config.minio.bucket };
      }
    }
  });

  app.addHook("onClose", () => {
    s3.destroy();
  });
});
