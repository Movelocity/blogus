import { z } from "zod";

export const spaceVisibilitySchema = z.enum(["public", "private"]);
export const spaceNodeKindSchema = z.enum(["folder", "doc", "asset"]);
export const documentContentFormatSchema = z.enum(["markdown", "lexical"]);

export const createSpaceSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).optional(),
  icon: z.string().max(64).nullable().optional(),
  coverImageUrl: z.string().max(2000).nullable().optional(),
  visibility: spaceVisibilitySchema.optional(),
  sortOrder: z.number().int().min(0).max(1_000_000).optional()
});

export const updateSpaceSchema = z.object({
  slug: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(1000).optional(),
  icon: z.string().max(64).nullable().optional(),
  coverImageUrl: z.string().max(2000).nullable().optional(),
  visibility: spaceVisibilitySchema.optional(),
  sortOrder: z.number().int().min(0).max(1_000_000).optional()
});

export const createNodeSchema = z.object({
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable().optional(),
  kind: spaceNodeKindSchema,
  name: z.string().trim().min(1).max(180).optional(),
  title: z.string().trim().min(1).max(240),
  icon: z.string().max(64).nullable().optional(),
  position: z.number().finite().optional(),
  content: z.string().optional(),
  contentFormat: documentContentFormatSchema.optional(),
  richContent: z.unknown().optional(),
  richSchemaVersion: z.number().int().min(1).max(100).nullable().optional(),
  excerpt: z.string().max(2000).nullable().optional(),
  coverImageUrl: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  assetId: z.string().uuid().optional()
});

export const updateNodeSchema = z.object({
  spaceId: z.string().uuid().optional(),
  parentId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(180).optional(),
  title: z.string().trim().min(1).max(240).optional(),
  icon: z.string().max(64).nullable().optional(),
  position: z.number().finite().optional()
});

export const updateDocumentSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  contentFormat: documentContentFormatSchema.optional(),
  content: z.string().optional(),
  richContent: z.unknown().optional(),
  richSchemaVersion: z.number().int().min(1).max(100).nullable().optional(),
  excerpt: z.string().max(2000).nullable().optional(),
  coverImageUrl: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  assetIds: z.array(z.string().uuid()).max(200).optional()
});

export const listPublicDocumentsQuerySchema = z.object({
  space: z.string().trim().min(1).max(120).optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  sort: z.enum(["published_at", "view_count"]).default("published_at"),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

export const publicCalendarQuerySchema = z.object({
  year: z.coerce.number().int().min(1970).max(2100),
  month: z.coerce.number().int().min(1).max(12)
});

export const fsPathQuerySchema = z.object({
  path: z.string().default("/"),
  depth: z.coerce.number().int().min(1).max(20).optional()
});

export const fsMkdirBodySchema = z
  .object({
    path: z.string().min(1).optional(),
    parentPath: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(240).optional(),
    parents: z.boolean().optional()
  })
  .refine((v) => Boolean(v.path || v.parentPath), {
    message: "Either path or parentPath is required"
  });

export const fsWriteBodySchema = z
  .object({
    path: z.string().min(1).optional(),
    parentPath: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(240).optional(),
    content: z.string().default(""),
    contentFormat: documentContentFormatSchema.optional(),
    richContent: z.unknown().optional(),
    richSchemaVersion: z.number().int().min(1).max(100).nullable().optional(),
    excerpt: z.string().max(2000).nullable().optional(),
    coverImageUrl: z.string().max(2000).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    parents: z.boolean().optional()
  })
  .refine((v) => Boolean(v.path || v.parentPath), {
    message: "Either path or parentPath is required"
  });

export const fsMoveBodySchema = z.object({
  src: z.string().min(1),
  dst: z.string().min(1)
});

export const fsRmQuerySchema = z.object({
  path: z.string().min(1),
  recursive: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .default(false)
});

export const fsLinksQuerySchema = z.object({
  path: z.string().min(1),
  check: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .default(false)
});

export const fsSearchQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  path: z.string().default("/"),
  tag: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});
