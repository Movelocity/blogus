import { randomUUID } from "node:crypto";
import type {
  BlogPost,
  BlogPostSummary,
  CreatePostInput,
  PostStatus,
  PostVisibility,
  UpdatePostInput
} from "@blogus/shared";
import { and, desc, eq, getTableColumns, ne, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { posts } from "../db/schema.js";
import { PostDateEventsRepository } from "./post-date-events.js";

export type PostsDatabase = PostgresJsDatabase<typeof schema>;

export interface PostRepository {
  listPosts(options?: { visibility?: PostVisibility }): Promise<BlogPost[]>;
  listPostSummaries(options?: { visibility?: PostVisibility }): Promise<BlogPostSummary[]>;
  getPostBySlug(slug: string, options?: { visibility?: PostVisibility }): Promise<BlogPost | null>;
  createPost(input: CreatePostInput): Promise<BlogPost>;
  updatePost(id: string, input: UpdatePostInput): Promise<BlogPost | null>;
  deletePost(id: string): Promise<boolean>;
}

type PostRow = typeof posts.$inferSelect;

/** 列表查询不读取 content 列，避免把所有正文从数据库搬到应用层 */
const { content: _content, ...postSummaryColumns } = getTableColumns(posts);

export function slugify(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-|-$/g, "");
}

function toBlogPostSummary(row: Omit<PostRow, "content">): BlogPostSummary {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt ?? undefined,
    coverImageUrl: row.coverImageUrl ?? undefined,
    tags: row.tags ?? [],
    folderId: row.folderId ?? undefined,
    status: row.status as PostStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString()
  };
}

function toBlogPost(row: PostRow): BlogPost {
  return { ...toBlogPostSummary(row), content: row.content };
}

function visibilityCondition(visibility: PostVisibility): SQL | undefined {
  return visibility === "all" ? undefined : eq(posts.status, visibility);
}

function isUniqueViolation(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

export class DrizzlePostRepository implements PostRepository {
  private readonly dateEvents: PostDateEventsRepository;

  constructor(private readonly db: PostsDatabase) {
    this.dateEvents = new PostDateEventsRepository(db);
  }

  async listPosts(options: { visibility?: PostVisibility } = {}) {
    const visibility = options.visibility ?? "published";
    const rows = await this.db
      .select()
      .from(posts)
      .where(visibilityCondition(visibility))
      .orderBy(desc(posts.createdAt));
    return rows.map(toBlogPost);
  }

  async listPostSummaries(options: { visibility?: PostVisibility } = {}) {
    const visibility = options.visibility ?? "published";
    const rows = await this.db
      .select(postSummaryColumns)
      .from(posts)
      .where(visibilityCondition(visibility))
      .orderBy(desc(posts.createdAt));
    return rows.map(toBlogPostSummary);
  }

  async getPostBySlug(slug: string, options: { visibility?: PostVisibility } = {}) {
    const visibility = options.visibility ?? "published";
    const filters =
      visibility === "published"
        ? and(eq(posts.slug, slug), eq(posts.status, "published"))
        : eq(posts.slug, slug);
    const [row] = await this.db.select().from(posts).where(filters).limit(1);

    return row ? toBlogPost(row) : null;
  }

  async createPost(input: CreatePostInput) {
    const now = new Date();
    const status = input.status ?? "draft";

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = randomUUID();
      const slug = await this.createUniqueSlug(input.title);

      try {
        const [row] = await this.db
          .insert(posts)
          .values({
            id,
            title: input.title,
            slug,
            content: input.content ?? "",
            excerpt: input.excerpt?.trim() || null,
            coverImageUrl: input.coverImageUrl?.trim() || null,
            tags: input.tags ?? [],
            folderId: input.folderId ?? null,
            status,
            createdAt: now,
            updatedAt: now,
            publishedAt: status === "published" ? now : null
          })
          .returning();

        const post = toBlogPost(row);
        await this.dateEvents.syncPostDateEvent(post);
        return post;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }
    }

    throw new Error("Unable to generate a unique slug");
  }

  async updatePost(id: string, input: UpdatePostInput) {
    const existing = await this.findPost(id);
    if (!existing) {
      return null;
    }

    const now = new Date();
    const nextStatus = input.status ?? existing.status;
    const slug =
      input.title && input.title !== existing.title
        ? await this.createUniqueSlug(input.title, id)
        : existing.slug;
    const publishedAt =
      nextStatus === "published"
        ? existing.publishedAt
          ? new Date(existing.publishedAt)
          : now
        : existing.publishedAt
          ? new Date(existing.publishedAt)
          : null;

    const [row] = await this.db
      .update(posts)
      .set({
        ...(input.title === undefined ? {} : { title: input.title, slug }),
        ...(input.content === undefined ? {} : { content: input.content }),
        ...(input.excerpt === undefined ? {} : { excerpt: input.excerpt.trim() || null }),
        ...(input.coverImageUrl === undefined
          ? {}
          : { coverImageUrl: input.coverImageUrl.trim() || null }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
        ...(input.status === undefined ? {} : { status: input.status }),
        updatedAt: now,
        publishedAt
      })
      .where(eq(posts.id, id))
      .returning();

    const post = row ? toBlogPost(row) : null;
    if (post) {
      await this.dateEvents.syncPostDateEvent(post);
    }

    return post;
  }

  async deletePost(id: string) {
    const deletedRows = await this.db.delete(posts).where(eq(posts.id, id)).returning({ id: posts.id });
    return deletedRows.length > 0;
  }

  private async findPost(id: string) {
    const [row] = await this.db.select().from(posts).where(eq(posts.id, id)).limit(1);
    return row ? toBlogPost(row) : null;
  }

  private async createUniqueSlug(title: string, excludeId?: string) {
    const baseSlug = slugify(title) || "post";

    for (let suffix = 0; suffix < 100; suffix += 1) {
      const candidate = suffix === 0 ? baseSlug : `${baseSlug}-${suffix + 1}`;
      const filters = excludeId
        ? and(eq(posts.slug, candidate), ne(posts.id, excludeId))
        : eq(posts.slug, candidate);
      const existing = await this.db.select({ id: posts.id }).from(posts).where(filters).limit(1);

      if (existing.length === 0) {
        return candidate;
      }
    }

    return `${baseSlug}-${randomUUID().slice(0, 8)}`;
  }
}
