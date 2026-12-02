import type { CreateSpaceInput, CurrentUser, Space, SpaceVisibility, UpdateSpaceInput } from "@blogus/shared";
import { asc, eq, or } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { spaces } from "../db/schema.js";
import { syncLinksAfterSubtreeMove } from "./node-links.js";
import { buildNodePathMap, DrizzleSpaceNodeRepository } from "./space-nodes.js";

export type SpacesDatabase = PostgresJsDatabase<typeof schema>;
type SpaceRow = typeof spaces.$inferSelect;

export interface SpaceRepository {
  listSpaces(user?: CurrentUser): Promise<Space[]>;
  getSpaceById(id: string): Promise<Space | null>;
  getSpaceBySlug(slug: string): Promise<Space | null>;
  createSpace(ownerId: string, input: CreateSpaceInput): Promise<Space>;
  updateSpace(id: string, input: UpdateSpaceInput): Promise<Space | null>;
  deleteSpace(id: string): Promise<boolean>;
}

export function canReadSpace(space: Pick<Space, "visibility" | "ownerId">, user?: CurrentUser): boolean {
  if (space.visibility === "public") {
    return true;
  }
  if (!user) {
    return false;
  }
  return user.role === "admin" || user.id === space.ownerId;
}

export function canWriteSpace(space: Pick<Space, "ownerId">, user?: CurrentUser): boolean {
  if (!user) {
    return false;
  }
  return user.role === "admin" || user.id === space.ownerId;
}

export function normalizeSpaceSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toSpace(row: SpaceRow): Space {
  return {
    id: row.id,
    ownerId: row.ownerId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    icon: row.icon ?? undefined,
    coverImageUrl: row.coverImageUrl ?? undefined,
    visibility: row.visibility as SpaceVisibility,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

export class DrizzleSpaceRepository implements SpaceRepository {
  constructor(private readonly db: SpacesDatabase) {}

  async listSpaces(user?: CurrentUser): Promise<Space[]> {
    const query = this.db.select().from(spaces);

    let rows: SpaceRow[];
    if (!user) {
      rows = await query
        .where(eq(spaces.visibility, "public"))
        .orderBy(asc(spaces.sortOrder), asc(spaces.createdAt));
    } else if (user.role === "admin") {
      rows = await query.orderBy(asc(spaces.sortOrder), asc(spaces.createdAt));
    } else {
      rows = await query
        .where(or(eq(spaces.visibility, "public"), eq(spaces.ownerId, user.id)))
        .orderBy(asc(spaces.sortOrder), asc(spaces.createdAt));
    }

    return rows.map(toSpace);
  }

  async getSpaceById(id: string): Promise<Space | null> {
    const [row] = await this.db.select().from(spaces).where(eq(spaces.id, id)).limit(1);
    return row ? toSpace(row) : null;
  }

  async getSpaceBySlug(slug: string): Promise<Space | null> {
    const [row] = await this.db.select().from(spaces).where(eq(spaces.slug, slug)).limit(1);
    return row ? toSpace(row) : null;
  }

  async createSpace(ownerId: string, input: CreateSpaceInput): Promise<Space> {
    const slug = normalizeSpaceSlug(input.slug);
    if (!slug) {
      throw Object.assign(new Error("Invalid space slug"), { statusCode: 400 });
    }

    const existing = await this.getSpaceBySlug(slug);
    if (existing) {
      throw Object.assign(new Error(`Space slug already exists: ${slug}`), { statusCode: 409 });
    }

    const [created] = await this.db
      .insert(spaces)
      .values({
        ownerId,
        slug,
        name: input.name.trim(),
        description: input.description?.trim() ?? "",
        icon: input.icon ?? null,
        coverImageUrl: input.coverImageUrl ?? null,
        visibility: input.visibility ?? "private",
        sortOrder: input.sortOrder ?? 0
      })
      .returning();

    return toSpace(created);
  }

  async updateSpace(id: string, input: UpdateSpaceInput): Promise<Space | null> {
    const existing = await this.getSpaceById(id);
    if (!existing) {
      return null;
    }

    let nextSlug = existing.slug;
    if (input.slug !== undefined) {
      const normalized = normalizeSpaceSlug(input.slug);
      if (!normalized) {
        throw Object.assign(new Error("Invalid space slug"), { statusCode: 400 });
      }
      if (normalized !== existing.slug) {
        const conflict = await this.getSpaceBySlug(normalized);
        if (conflict) {
          throw Object.assign(new Error(`Space slug already exists: ${normalized}`), { statusCode: 409 });
        }
        nextSlug = normalized;
      }
    }

    const slugChanging = nextSlug !== existing.slug;
    const oldNodePathMap = new Map<string, string>();
    const oldDocPathMap = new Map<string, string>();
    let spaceNodeIds: string[] = [];
    let spaceDocIds: string[] = [];

    if (slugChanging) {
      const nodeRepo = new DrizzleSpaceNodeRepository(this.db);
      const oldNodes = await nodeRepo.listNodesBySpace(id);
      const pMap = buildNodePathMap(existing.slug, oldNodes);
      spaceNodeIds = oldNodes.map((n) => n.id);
      for (const n of oldNodes) {
        const vp = pMap.get(n.id);
        if (vp) {
          oldNodePathMap.set(n.id, vp);
          if (n.docId) {
            spaceDocIds.push(n.docId);
            oldDocPathMap.set(n.docId, vp);
          }
        }
      }
    }

    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(spaces)
        .set({
          slug: nextSlug,
          name: input.name !== undefined ? input.name.trim() : existing.name,
          description: input.description !== undefined ? input.description.trim() : existing.description,
          icon: input.icon === undefined ? existing.icon ?? null : input.icon,
          coverImageUrl: input.coverImageUrl === undefined ? existing.coverImageUrl ?? null : input.coverImageUrl,
          visibility: input.visibility ?? existing.visibility,
          sortOrder: input.sortOrder ?? existing.sortOrder,
          updatedAt: new Date()
        })
        .where(eq(spaces.id, id))
        .returning();

      if (row && slugChanging && spaceNodeIds.length > 0) {
        await syncLinksAfterSubtreeMove(tx, spaceNodeIds, spaceDocIds, oldNodePathMap, oldDocPathMap);
      }
      return row;
    });

    return updated ? toSpace(updated) : null;
  }

  async deleteSpace(id: string): Promise<boolean> {
    const [deleted] = await this.db
      .delete(spaces)
      .where(eq(spaces.id, id))
      .returning({ id: spaces.id });
    return Boolean(deleted);
  }
}
