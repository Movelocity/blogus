import type {
  CurrentUser,
  DocumentCalendarMonthIndex,
  DocumentCalendarSummary,
  DocumentContentFormat,
  FsSearchHit,
  PublicDocumentSummary,
  SpaceDocument,
  SpaceVisibility,
  UpdateDocumentInput
} from "@blogus/shared";
import { and, asc, desc, eq, gte, ilike, inArray, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { assets, documentAssets, documentDateEvents, documents, spaceNodes, spaces } from "../db/schema.js";
import {
  rankSearchCandidates,
  tokenizeSearchQuery,
  type SearchDocumentsInSpacesOptions
} from "../lib/doc-search.js";
import { extractReferencedAssetIds } from "../lib/asset-media.js";
import { toSpaceAsset } from "./assets.js";
import { getDocumentLinksSummary, syncDocumentNodeLinks } from "./node-links.js";
import { buildNodePathMap, DrizzleSpaceNodeRepository } from "./space-nodes.js";

export type DocumentsDatabase = PostgresJsDatabase<typeof schema>;

export interface ListPublicDocumentsOptions {
  spaceSlug?: string;
  tag?: string;
  q?: string;
  sort?: "published_at" | "view_count";
  limit?: number;
  offset?: number;
}

export interface DocumentRepository {
  getDocumentById(id: string, viewer?: CurrentUser): Promise<SpaceDocument | null>;
  updateDocument(id: string, input: UpdateDocumentInput, viewer?: CurrentUser): Promise<SpaceDocument | null>;
  listPublicDocuments(options?: ListPublicDocumentsOptions): Promise<PublicDocumentSummary[]>;
  listPublicCalendarByMonth(year: number, month: number): Promise<DocumentCalendarMonthIndex>;
  searchDocuments(options: SearchDocumentsInSpacesOptions): Promise<FsSearchHit[]>;
}

function formatDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export class DrizzleDocumentRepository implements DocumentRepository {
  private readonly nodeRepo: DrizzleSpaceNodeRepository;

  constructor(private readonly db: DocumentsDatabase) {
    this.nodeRepo = new DrizzleSpaceNodeRepository(db);
  }

  async getDocumentById(id: string, viewer?: CurrentUser): Promise<SpaceDocument | null> {
    const [row] = await this.db
      .select({
        doc: documents,
        spaceSlug: spaces.slug,
        spaceName: spaces.name,
        spaceVisibility: spaces.visibility,
        nodeId: spaceNodes.id
      })
      .from(documents)
      .innerJoin(spaces, eq(documents.spaceId, spaces.id))
      .leftJoin(spaceNodes, eq(spaceNodes.docId, documents.id))
      .where(eq(documents.id, id))
      .limit(1);

    if (!row) {
      return null;
    }

    let path: string | undefined;
    if (row.nodeId) {
      const nodes = await this.nodeRepo.listNodesBySpace(row.doc.spaceId);
      const pathMap = buildNodePathMap(row.spaceSlug, nodes);
      path = pathMap.get(row.nodeId);
    }

    const assetRows = await this.db
      .select({ asset: assets })
      .from(documentAssets)
      .innerJoin(assets, eq(documentAssets.assetId, assets.id))
      .where(eq(documentAssets.documentId, id))
      .orderBy(desc(assets.createdAt));

    const links = await getDocumentLinksSummary(
      this.db,
      id,
      row.nodeId ?? undefined,
      viewer
    );

    return {
      id: row.doc.id,
      spaceId: row.doc.spaceId,
      spaceSlug: row.spaceSlug,
      spaceName: row.spaceName,
      spaceVisibility: row.spaceVisibility as SpaceVisibility,
      nodeId: row.nodeId ?? undefined,
      path,
      authorId: row.doc.authorId ?? undefined,
      title: row.doc.title,
      contentFormat: row.doc.contentFormat as DocumentContentFormat,
      content: row.doc.content,
      richContent: row.doc.richContent ?? undefined,
      richSchemaVersion: row.doc.richSchemaVersion ?? undefined,
      excerpt: row.doc.excerpt ?? undefined,
      coverImageUrl: row.doc.coverImageUrl ?? undefined,
      tags: row.doc.tags ?? [],
      viewCount: Number(row.doc.viewCount),
      lastViewedAt: row.doc.lastViewedAt?.toISOString(),
      publishedAt: row.doc.publishedAt?.toISOString(),
      createdAt: row.doc.createdAt.toISOString(),
      updatedAt: row.doc.updatedAt.toISOString(),
      assets: assetRows.map((a) => toSpaceAsset(a.asset)),
      links
    };
  }

  async updateDocument(
    id: string,
    input: UpdateDocumentInput,
    viewer?: CurrentUser
  ): Promise<SpaceDocument | null> {
    const existing = await this.getDocumentById(id, viewer);
    if (!existing) {
      return null;
    }

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    const nextPublishedAt = existing.publishedAt ? new Date(existing.publishedAt) : new Date();

    // 双视图一致性：切回 markdown 或通过 Markdown 保存时清空过期 richContent
    let nextFormat: DocumentContentFormat = input.contentFormat ?? existing.contentFormat;
    let nextRichContent: unknown =
      input.richContent === undefined ? (existing.richContent ?? null) : input.richContent;
    let nextRichVersion: number | null =
      input.richSchemaVersion === undefined ? (existing.richSchemaVersion ?? null) : input.richSchemaVersion;

    if (input.contentFormat === "markdown" || (input.content !== undefined && input.contentFormat === undefined && input.richContent === undefined && existing.contentFormat === "markdown")) {
      nextFormat = "markdown";
      nextRichContent = null;
      nextRichVersion = null;
    } else if (nextFormat === "lexical") {
      nextRichVersion = nextRichVersion ?? 1;
    }

    await this.db.transaction(async (tx) => {
      await tx
        .update(documents)
        .set({
          title: nextTitle,
          contentFormat: nextFormat,
          content: input.content !== undefined ? input.content : existing.content,
          richContent: nextRichContent,
          richSchemaVersion: nextRichVersion,
          excerpt: input.excerpt === undefined ? existing.excerpt ?? null : input.excerpt,
          coverImageUrl: input.coverImageUrl === undefined ? existing.coverImageUrl ?? null : input.coverImageUrl,
          tags: input.tags === undefined ? (existing.tags.length ? existing.tags : null) : input.tags.length ? input.tags : null,
          publishedAt: nextPublishedAt,
          updatedAt: new Date()
        })
        .where(eq(documents.id, id));

      // 同步标题到绑定节点
      if (input.title !== undefined && nextTitle !== existing.title) {
        await tx
          .update(spaceNodes)
          .set({ title: nextTitle, updatedAt: new Date() })
          .where(eq(spaceNodes.docId, id));
      }

      // 同步文档内嵌资产引用（支持显式 assetIds，并自动扫描 Markdown/富文本/封面图中的 /api/assets/:id/raw 引用）
      if (
        input.assetIds !== undefined ||
        input.content !== undefined ||
        input.richContent !== undefined ||
        input.coverImageUrl !== undefined
      ) {
        const nextContent = input.content !== undefined ? input.content : existing.content;
        const nextCover =
          input.coverImageUrl === undefined ? (existing.coverImageUrl ?? null) : input.coverImageUrl;
        const extractedIds = extractReferencedAssetIds({
          content: nextContent,
          coverImageUrl: nextCover,
          richContent: nextFormat === "lexical" ? nextRichContent : undefined,
          explicitAssetIds: input.assetIds
        });

        await tx.delete(documentAssets).where(eq(documentAssets.documentId, id));
        if (extractedIds.length > 0) {
          const validAssets = await tx
            .select({ id: assets.id })
            .from(assets)
            .where(inArray(assets.id, extractedIds));
          if (validAssets.length > 0) {
            await tx.insert(documentAssets).values(
              validAssets.map((a) => ({
                documentId: id,
                assetId: a.id
              }))
            );
          }
        }
      }

      // 同步日历事件索引
      const [existingEvent] = await tx
        .select({ id: documentDateEvents.id })
        .from(documentDateEvents)
        .where(eq(documentDateEvents.documentId, id))
        .limit(1);

      if (existingEvent) {
        await tx
          .update(documentDateEvents)
          .set({
            spaceId: existing.spaceId,
            eventDate: nextPublishedAt,
            title: nextTitle,
            publishedAt: nextPublishedAt
          })
          .where(eq(documentDateEvents.documentId, id));
      } else {
        await tx.insert(documentDateEvents).values({
          spaceId: existing.spaceId,
          documentId: id,
          eventDate: nextPublishedAt,
          title: nextTitle,
          publishedAt: nextPublishedAt
        });
      }

      // 同步站内链接关系表
      if (input.content !== undefined || input.richContent !== undefined || input.contentFormat !== undefined) {
        const nextContent = input.content !== undefined ? input.content : existing.content;
        await syncDocumentNodeLinks(
          tx,
          id,
          existing.path,
          nextContent,
          nextFormat === "lexical" ? nextRichContent : undefined
        );
      }
    });

    return this.getDocumentById(id, viewer);
  }

  async listPublicDocuments(options: ListPublicDocumentsOptions = {}): Promise<PublicDocumentSummary[]> {
    const conditions = [eq(spaces.visibility, "public")];

    if (options.spaceSlug) {
      conditions.push(eq(spaces.slug, options.spaceSlug));
    }
    if (options.tag) {
      conditions.push(sql`${options.tag} = ANY(${documents.tags})`);
    }
    if (options.q) {
      const pattern = `%${options.q}%`;
      conditions.push(or(ilike(documents.title, pattern), ilike(documents.excerpt, pattern), ilike(documents.content, pattern))!);
    }

    const orderByClauses =
      options.sort === "view_count"
        ? [desc(documents.viewCount), desc(documents.publishedAt), desc(documents.createdAt)]
        : [desc(documents.publishedAt), desc(documents.createdAt)];

    const query = this.db
      .select({
        id: documents.id,
        spaceId: documents.spaceId,
        spaceSlug: spaces.slug,
        spaceName: spaces.name,
        spaceVisibility: spaces.visibility,
        nodeId: spaceNodes.id,
        authorId: documents.authorId,
        title: documents.title,
        contentFormat: documents.contentFormat,
        excerpt: documents.excerpt,
        coverImageUrl: documents.coverImageUrl,
        tags: documents.tags,
        viewCount: documents.viewCount,
        lastViewedAt: documents.lastViewedAt,
        publishedAt: documents.publishedAt,
        createdAt: documents.createdAt,
        updatedAt: documents.updatedAt
      })
      .from(documents)
      .innerJoin(spaces, eq(documents.spaceId, spaces.id))
      .leftJoin(spaceNodes, eq(spaceNodes.docId, documents.id))
      .where(and(...conditions))
      .orderBy(...orderByClauses);

    const rows = await (options.limit !== undefined
      ? query.limit(options.limit).offset(options.offset ?? 0)
      : query);

    // 批量构建涉及空间的路径映射
    const spaceMetaMap = new Map<string, string>();
    for (const r of rows) {
      spaceMetaMap.set(r.spaceId, r.spaceSlug);
    }
    const pathMaps = new Map<string, Map<string, string>>();
    for (const [spaceId, spaceSlug] of spaceMetaMap.entries()) {
      const nodes = await this.nodeRepo.listNodesBySpace(spaceId);
      pathMaps.set(spaceId, buildNodePathMap(spaceSlug, nodes));
    }

    return rows.map((row) => ({
      id: row.id,
      spaceId: row.spaceId,
      spaceSlug: row.spaceSlug,
      spaceName: row.spaceName,
      spaceVisibility: row.spaceVisibility as SpaceVisibility,
      nodeId: row.nodeId ?? undefined,
      path: row.nodeId ? pathMaps.get(row.spaceId)?.get(row.nodeId) : undefined,
      authorId: row.authorId ?? undefined,
      title: row.title,
      contentFormat: row.contentFormat as DocumentContentFormat,
      excerpt: row.excerpt ?? undefined,
      coverImageUrl: row.coverImageUrl ?? undefined,
      tags: row.tags ?? [],
      viewCount: Number(row.viewCount),
      lastViewedAt: row.lastViewedAt?.toISOString(),
      publishedAt: row.publishedAt?.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    }));
  }

  async listPublicCalendarByMonth(year: number, month: number): Promise<DocumentCalendarMonthIndex> {
    const start = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const end = new Date(year, month, 1, 0, 0, 0, 0);

    const rows = await this.db
      .select({
        documentId: documentDateEvents.documentId,
        spaceId: documentDateEvents.spaceId,
        spaceSlug: spaces.slug,
        spaceName: spaces.name,
        nodeId: spaceNodes.id,
        title: documentDateEvents.title,
        publishedAt: documentDateEvents.publishedAt,
        eventDate: documentDateEvents.eventDate
      })
      .from(documentDateEvents)
      .innerJoin(spaces, eq(documentDateEvents.spaceId, spaces.id))
      .leftJoin(spaceNodes, eq(spaceNodes.docId, documentDateEvents.documentId))
      .where(
        and(
          eq(spaces.visibility, "public"),
          gte(documentDateEvents.eventDate, start),
          lt(documentDateEvents.eventDate, end)
        )
      )
      .orderBy(asc(documentDateEvents.eventDate), desc(documentDateEvents.publishedAt));

    const spaceMetaMap = new Map<string, string>();
    for (const r of rows) {
      spaceMetaMap.set(r.spaceId, r.spaceSlug);
    }
    const pathMaps = new Map<string, Map<string, string>>();
    for (const [spaceId, spaceSlug] of spaceMetaMap.entries()) {
      const nodes = await this.nodeRepo.listNodesBySpace(spaceId);
      pathMaps.set(spaceId, buildNodePathMap(spaceSlug, nodes));
    }

    const index: Record<string, DocumentCalendarSummary[]> = {};
    for (const row of rows) {
      const key = formatDateKey(row.eventDate);
      const item: DocumentCalendarSummary = {
        id: row.documentId,
        spaceId: row.spaceId,
        spaceSlug: row.spaceSlug,
        spaceName: row.spaceName,
        nodePath: row.nodeId ? pathMaps.get(row.spaceId)?.get(row.nodeId) : undefined,
        title: row.title,
        publishedAt: row.publishedAt.toISOString()
      };
      index[key] = [...(index[key] ?? []), item];
    }

    return { index };
  }

  async searchDocuments(options: SearchDocumentsInSpacesOptions): Promise<FsSearchHit[]> {
    const limit = options.limit ?? 20;
    const activeScopes = options.scopes.filter((s) => s.nodeMetaByDocId.size > 0);
    if (activeScopes.length === 0) {
      return [];
    }

    const spaceIds = activeScopes.map((s) => s.space.id);
    const allAllowedDocIds: string[] = [];
    for (const s of activeScopes) {
      for (const docId of s.nodeMetaByDocId.keys()) {
        allAllowedDocIds.push(docId);
      }
    }

    const tokens = tokenizeSearchQuery(options.q);
    const conditions = [inArray(documents.spaceId, spaceIds)];
    if (allAllowedDocIds.length <= 500) {
      conditions.push(inArray(documents.id, allAllowedDocIds));
    }
    if (options.tag) {
      conditions.push(sql`${options.tag} = ANY(${documents.tags})`);
    }

    for (const token of tokens) {
      const escaped = token.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const pattern = `%${escaped}%`;
      const pathMatchedIds: string[] = [];
      for (const s of activeScopes) {
        for (const [docId, meta] of s.nodeMetaByDocId.entries()) {
          if (
            meta.path.toLowerCase().includes(token) ||
            meta.ancestorTitles.toLowerCase().includes(token)
          ) {
            pathMatchedIds.push(docId);
          }
        }
      }

      conditions.push(
        or(
          ilike(documents.title, pattern),
          ilike(documents.excerpt, pattern),
          sql`array_to_string(${documents.tags}, ' ') ILIKE ${pattern}`,
          ilike(documents.content, pattern),
          ...(pathMatchedIds.length > 0 ? [inArray(documents.id, pathMatchedIds)] : [])
        )!
      );
    }

    if (tokens.length === 0) {
      const rows = await this.db
        .select({
          id: documents.id,
          spaceId: documents.spaceId,
          title: documents.title,
          excerpt: documents.excerpt,
          tags: documents.tags,
          updatedAt: documents.updatedAt
        })
        .from(documents)
        .where(and(...conditions))
        .orderBy(desc(documents.updatedAt))
        .limit(Math.max(limit * 2, limit));

      return rankSearchCandidates(
        rows.map((r) => ({
          id: r.id,
          spaceId: r.spaceId,
          title: r.title,
          excerpt: r.excerpt ?? undefined,
          content: "",
          tags: r.tags ?? [],
          updatedAt: r.updatedAt.toISOString()
        })),
        activeScopes,
        [],
        undefined,
        limit
      );
    }

    const rows = await this.db
      .select({
        id: documents.id,
        spaceId: documents.spaceId,
        title: documents.title,
        excerpt: documents.excerpt,
        content: documents.content,
        tags: documents.tags,
        updatedAt: documents.updatedAt
      })
      .from(documents)
      .where(and(...conditions))
      .orderBy(desc(documents.updatedAt))
      .limit(Math.max(limit * 5, 100));

    return rankSearchCandidates(
      rows.map((r) => ({
        id: r.id,
        spaceId: r.spaceId,
        title: r.title,
        excerpt: r.excerpt ?? undefined,
        content: r.content,
        tags: r.tags ?? [],
        updatedAt: r.updatedAt.toISOString()
      })),
      activeScopes,
      tokens,
      options.q,
      limit
    );
  }
}
