import type { SpaceAsset } from "@blogus/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { assets, documentAssets, documents, spaceNodes, spaces } from "../db/schema.js";
import { extractReferencedAssetIds } from "../lib/asset-media.js";

export type AssetsDatabase = PostgresJsDatabase<typeof schema>;
type AssetRow = typeof assets.$inferSelect;

export interface CreateAssetRecordInput {
  spaceId?: string | null;
  storageDriver: "local" | "minio";
  bucket: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string | null;
  width?: number | null;
  height?: number | null;
  createdBy?: string | null;
}

export interface AssetRepository {
  createAsset(input: CreateAssetRecordInput): Promise<SpaceAsset>;
  getAssetById(id: string): Promise<SpaceAsset | null>;
  findReusableLibraryAssetBySha256?(spaceId: string, sha256: string): Promise<SpaceAsset | null>;
  listAssetsBySpace(spaceId: string): Promise<SpaceAsset[]>;
  listOrphanLibraryAssets?(spaceId: string): Promise<SpaceAsset[]>;
  listAssetsByDocument(documentId: string): Promise<SpaceAsset[]>;
  deleteAsset(id: string): Promise<SpaceAsset | null>;
}

export function buildAssetRawUrl(id: string): string {
  return `/api/assets/${id}/raw`;
}

export function toSpaceAsset(row: AssetRow): SpaceAsset {
  return {
    id: row.id,
    spaceId: row.spaceId ?? undefined,
    storageDriver: row.storageDriver as "local" | "minio",
    bucket: row.bucket,
    objectKey: row.objectKey,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: Number(row.sizeBytes),
    sha256: row.sha256 ?? undefined,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    url: buildAssetRawUrl(row.id),
    createdBy: row.createdBy ?? undefined,
    createdAt: row.createdAt.toISOString()
  };
}

export class DrizzleAssetRepository implements AssetRepository {
  constructor(private readonly db: AssetsDatabase) {}

  async createAsset(input: CreateAssetRecordInput): Promise<SpaceAsset> {
    const [created] = await this.db
      .insert(assets)
      .values({
        spaceId: input.spaceId ?? null,
        storageDriver: input.storageDriver,
        bucket: input.bucket,
        objectKey: input.objectKey,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256 ?? null,
        width: input.width ?? null,
        height: input.height ?? null,
        createdBy: input.createdBy ?? null
      })
      .returning();

    return toSpaceAsset(created);
  }

  async getAssetById(id: string): Promise<SpaceAsset | null> {
    const [row] = await this.db.select().from(assets).where(eq(assets.id, id)).limit(1);
    return row ? toSpaceAsset(row) : null;
  }

  async findReusableLibraryAssetBySha256(spaceId: string, sha256: string): Promise<SpaceAsset | null> {
    if (!sha256) return null;
    const rows = await this.db
      .select({ asset: assets })
      .from(assets)
      .leftJoin(spaceNodes, eq(spaceNodes.assetId, assets.id))
      .where(and(eq(assets.spaceId, spaceId), eq(assets.sha256, sha256), isNull(spaceNodes.id)))
      .orderBy(desc(assets.createdAt))
      .limit(1);

    return rows[0] ? toSpaceAsset(rows[0].asset) : null;
  }

  async listAssetsBySpace(spaceId: string): Promise<SpaceAsset[]> {
    const rows = await this.db
      .select()
      .from(assets)
      .where(eq(assets.spaceId, spaceId))
      .orderBy(desc(assets.createdAt));
    return rows.map(toSpaceAsset);
  }

  async listOrphanLibraryAssets(spaceId: string): Promise<SpaceAsset[]> {
    const candidateRows = await this.db
      .select({
        asset: assets,
        nodeId: spaceNodes.id,
        docRefId: documentAssets.documentId
      })
      .from(assets)
      .leftJoin(spaceNodes, eq(spaceNodes.assetId, assets.id))
      .leftJoin(documentAssets, eq(documentAssets.assetId, assets.id))
      .where(and(eq(assets.spaceId, spaceId), isNull(spaceNodes.id), isNull(documentAssets.documentId)))
      .orderBy(desc(assets.createdAt));

    if (candidateRows.length === 0) {
      return [];
    }

    // Also protect assets referenced directly in space cover or document cover/content strings
    const [sp] = await this.db
      .select({ coverImageUrl: spaces.coverImageUrl })
      .from(spaces)
      .where(eq(spaces.id, spaceId))
      .limit(1);

    const spaceDocs = await this.db
      .select({ content: documents.content, coverImageUrl: documents.coverImageUrl })
      .from(documents)
      .where(eq(documents.spaceId, spaceId));

    const protectedIds = new Set<string>(
      extractReferencedAssetIds({ coverImageUrl: sp?.coverImageUrl })
    );
    for (const d of spaceDocs) {
      for (const id of extractReferencedAssetIds({ content: d.content, coverImageUrl: d.coverImageUrl })) {
        protectedIds.add(id);
      }
    }

    const seen = new Set<string>();
    const orphans: SpaceAsset[] = [];
    for (const r of candidateRows) {
      const id = r.asset.id.toLowerCase();
      if (!seen.has(id) && !protectedIds.has(id)) {
        seen.add(id);
        orphans.push(toSpaceAsset(r.asset));
      }
    }
    return orphans;
  }

  async listAssetsByDocument(documentId: string): Promise<SpaceAsset[]> {
    const rows = await this.db
      .select({ asset: assets })
      .from(documentAssets)
      .innerJoin(assets, eq(documentAssets.assetId, assets.id))
      .where(eq(documentAssets.documentId, documentId))
      .orderBy(desc(assets.createdAt));

    return rows.map((r) => toSpaceAsset(r.asset));
  }

  async deleteAsset(id: string): Promise<SpaceAsset | null> {
    const [deleted] = await this.db.delete(assets).where(eq(assets.id, id)).returning();
    return deleted ? toSpaceAsset(deleted) : null;
  }
}
