import type { SpaceAsset } from "@blogus/shared";
import { desc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { assets, documentAssets } from "../db/schema.js";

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
  listAssetsBySpace(spaceId: string): Promise<SpaceAsset[]>;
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

  async listAssetsBySpace(spaceId: string): Promise<SpaceAsset[]> {
    const rows = await this.db
      .select()
      .from(assets)
      .where(eq(assets.spaceId, spaceId))
      .orderBy(desc(assets.createdAt));
    return rows.map(toSpaceAsset);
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
