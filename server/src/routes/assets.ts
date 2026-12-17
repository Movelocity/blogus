import type { SpaceAsset } from "@blogus/shared";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { sendApiError } from "../http/errors.js";
import { inferMimeType } from "../lib/asset-media.js";
import { DrizzleAssetRepository, type AssetRepository } from "../repositories/assets.js";
import {
  DrizzleSpaceNodeRepository,
  normalizeNodeName,
  type SpaceNodeRepository
} from "../repositories/space-nodes.js";
import { canReadSpace, canWriteSpace, DrizzleSpaceRepository, type SpaceRepository } from "../repositories/spaces.js";

export interface AssetRouteRepositories {
  spaces: SpaceRepository;
  assets: AssetRepository;
  nodes: SpaceNodeRepository;
}

type AssetRepoFactory = (app: FastifyInstance) => AssetRouteRepositories;

export function encodeContentDisposition(filename: string, inline: boolean) {
  // HTTP 头只允许可打印 ASCII，非 ASCII 字符（如中文）由 filename*=UTF-8'' 承载
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\\r\n]/g, "_")
      .trim() || "file";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  const mode = inline ? "inline" : "attachment";
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export async function sendAssetRawResponse(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  asset: SpaceAsset,
  isPublic: boolean,
  options?: { download?: boolean; mutableCache?: boolean }
) {
  if (asset.sha256) {
    const etag = `"${asset.sha256}"`;
    reply.header("ETag", etag);
    const ifNoneMatch = request.headers["if-none-match"];
    if (typeof ifNoneMatch === "string" && ifNoneMatch.split(",").map((s) => s.trim()).includes(etag)) {
      reply.header(
        "Cache-Control",
        isPublic
          ? options?.mutableCache
            ? "public, max-age=60, must-revalidate"
            : "public, max-age=31536000, immutable"
          : "private, no-store"
      );
      return reply.code(304).send();
    }
  }

  const file = await app.storage.getFileStream(asset.objectKey);
  if (!file) {
    return sendApiError(reply, 404, "asset_file_missing", "Asset file not found in storage");
  }

  const effectiveMime = inferMimeType(asset.filename, asset.mimeType || file.contentType);
  const inline =
    !options?.download &&
    (effectiveMime.startsWith("image/") ||
      effectiveMime === "application/pdf" ||
      effectiveMime.startsWith("text/") ||
      effectiveMime === "application/json");

  const contentType =
    (effectiveMime.startsWith("text/") || effectiveMime === "application/json") &&
    !effectiveMime.toLowerCase().includes("charset=")
      ? `${effectiveMime}; charset=utf-8`
      : effectiveMime;

  reply.header("Content-Type", contentType);
  reply.header("Content-Disposition", encodeContentDisposition(asset.filename, inline));
  reply.header(
    "Cache-Control",
    isPublic
      ? options?.mutableCache
        ? "public, max-age=60, must-revalidate"
        : "public, max-age=31536000, immutable"
      : "private, no-store"
  );
  if (file.sizeBytes !== undefined) {
    reply.header("Content-Length", String(file.sizeBytes));
  }

  return reply.send(file.stream);
}

export function createAssetRoutes(
  createRepos: AssetRepoFactory = (app) => ({
    spaces: new DrizzleSpaceRepository(app.db),
    assets: new DrizzleAssetRepository(app.db),
    nodes: new DrizzleSpaceNodeRepository(app.db)
  })
): FastifyPluginAsync {
  return async (app) => {
    const repos = createRepos(app);

    app.get<{
      Querystring: {
        spaceId?: string;
        kind?: string;
        orphans?: string;
      };
    }>("/", { preHandler: app.optionalAuthenticate }, async (request, reply) => {
      const spaceId = request.query.spaceId;
      if (!spaceId) {
        return sendApiError(reply, 400, "missing_space_id", "Query parameter spaceId is required");
      }

      const space = await repos.spaces.getSpaceById(spaceId);
      if (!space || !canReadSpace(space, request.currentUser)) {
        return sendApiError(reply, 404, "space_not_found", "Space not found");
      }

      let list =
        request.query.orphans === "true" && repos.assets.listOrphanLibraryAssets
          ? await repos.assets.listOrphanLibraryAssets(space.id)
          : await repos.assets.listAssetsBySpace(space.id);

      if (request.query.kind === "image") {
        list = list.filter((item) => inferMimeType(item.filename, item.mimeType).startsWith("image/"));
      }

      return { assets: list };
    });

    app.post<{
      Querystring: {
        spaceId?: string;
        parentId?: string;
        attachToTree?: string;
        subFolder?: string;
        name?: string;
        title?: string;
      };
    }>("/", { preHandler: app.authenticate }, async (request, reply) => {
      const spaceId = request.query.spaceId;
      if (!spaceId) {
        return sendApiError(reply, 400, "missing_space_id", "Query parameter spaceId is required");
      }

      const space = await repos.spaces.getSpaceById(spaceId);
      if (!space) {
        return sendApiError(reply, 404, "space_not_found", "Space not found");
      }
      if (!canWriteSpace(space, request.currentUser)) {
        return sendApiError(reply, 403, "forbidden", "You do not have permission to upload to this space");
      }

      const file = await request.file();
      if (!file) {
        return sendApiError(reply, 400, "missing_file", "Missing multipart file field");
      }

      const effectiveMime = inferMimeType(file.filename, file.mimetype);
      const stored = await app.storage.putFile({
        filename: file.filename,
        contentType: effectiveMime,
        stream: file.file,
        prefix: "spaces"
      });

      const attachToTree = request.query.attachToTree === "true";
      if (!attachToTree && stored.sha256 && repos.assets.findReusableLibraryAssetBySha256) {
        const reusable = await repos.assets.findReusableLibraryAssetBySha256(space.id, stored.sha256);
        if (reusable) {
          if (reusable.objectKey !== stored.key) {
            await app.storage.deleteFile(stored.key);
          }
          reply.code(201);
          return { asset: reusable, deduplicated: true };
        }
      }

      const asset = await repos.assets.createAsset({
        spaceId: space.id,
        storageDriver: stored.driver,
        bucket: stored.bucket,
        objectKey: stored.key,
        filename: file.filename,
        mimeType: effectiveMime,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        width: stored.width ?? null,
        height: stored.height ?? null,
        createdBy: request.currentUser!.id
      });

      let node = undefined;
      if (attachToTree) {
        let targetParentId = request.query.parentId || null;
        const subFolderName = request.query.subFolder ? normalizeNodeName(request.query.subFolder) : "";
        if (subFolderName) {
          const allNodes = await repos.nodes.listNodesBySpace(space.id);
          const existingFolder = allNodes.find(
            (n) =>
              (n.parentId ?? null) === targetParentId &&
              n.kind === "folder" &&
              (n.name === subFolderName || n.title === subFolderName)
          );
          if (existingFolder) {
            targetParentId = existingFolder.id;
          } else {
            const createdFolder = await repos.nodes.createNode(
              {
                spaceId: space.id,
                parentId: targetParentId,
                kind: "folder",
                name: subFolderName,
                title: subFolderName
              },
              request.currentUser!.id
            );
            targetParentId = createdFolder.id;
          }
        }

        const requestedName = request.query.name ? normalizeNodeName(request.query.name) : undefined;
        node = await repos.nodes.createNode(
          {
            spaceId: space.id,
            parentId: targetParentId,
            kind: "asset",
            name: requestedName,
            title: request.query.title?.trim() || file.filename,
            assetId: asset.id
          },
          request.currentUser!.id
        );
      }

      reply.code(201);
      return { asset, ...(node ? { node } : {}) };
    });

    app.get<{ Params: { id: string } }>(
      "/:id",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const asset = await repos.assets.getAssetById(request.params.id);
        if (!asset) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }

        if (asset.spaceId) {
          const space = await repos.spaces.getSpaceById(asset.spaceId);
          if (!space || !canReadSpace(space, request.currentUser)) {
            return sendApiError(reply, 404, "asset_not_found", "Asset not found");
          }
        }

        return { asset };
      }
    );

    app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
      "/:id/raw",
      { preHandler: app.optionalAuthenticate },
      async (request, reply) => {
        const asset = await repos.assets.getAssetById(request.params.id);
        if (!asset) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }

        let isPublic = true;
        if (asset.spaceId) {
          const space = await repos.spaces.getSpaceById(asset.spaceId);
          if (!space || !canReadSpace(space, request.currentUser)) {
            return sendApiError(reply, 404, "asset_not_found", "Asset not found");
          }
          isPublic = space.visibility === "public";
        }

        return sendAssetRawResponse(app, request, reply, asset, isPublic, {
          download: request.query.download === "1"
        });
      }
    );

    app.delete<{ Params: { id: string } }>(
      "/:id",
      { preHandler: app.authenticate },
      async (request, reply) => {
        const existing = await repos.assets.getAssetById(request.params.id);
        if (!existing) {
          return sendApiError(reply, 404, "asset_not_found", "Asset not found");
        }

        if (existing.spaceId) {
          const space = await repos.spaces.getSpaceById(existing.spaceId);
          if (!space || !canWriteSpace(space, request.currentUser)) {
            return sendApiError(reply, 403, "forbidden", "You do not have permission to delete this asset");
          }
        }

        const deleted = await repos.assets.deleteAsset(existing.id);
        if (deleted) {
          await app.storage.deleteFile(deleted.objectKey);
        }

        return { ok: true };
      }
    );
  };
}

export const assetRoutes = createAssetRoutes();
