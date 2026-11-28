import { z } from "zod";

export const createPostSchema = z.object({
  title: z.string().min(1).max(240),
  content: z.string().optional().default(""),
  excerpt: z.string().max(1000).optional(),
  coverImageUrl: z.string().max(2048).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  folderId: z.string().uuid().nullable().optional(),
  status: z.enum(["draft", "published", "archived"]).optional().default("draft")
});

export const updatePostSchema = z.object({
  title: z.string().min(1).max(240).optional(),
  content: z.string().optional(),
  excerpt: z.string().max(1000).optional(),
  coverImageUrl: z.string().max(2048).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  folderId: z.string().uuid().nullable().optional(),
  status: z.enum(["draft", "published", "archived"]).optional()
});

export const listPostsQuerySchema = z.object({
  visibility: z.enum(["published", "archived", "draft", "all"]).optional().default("published"),
  /** summary：不返回正文 content，仅用于列表；默认 full 保持原有行为 */
  fields: z.enum(["full", "summary"]).optional().default("full")
});

export const calendarQuerySchema = z.object({
  year: z.coerce.number().int().min(1970).max(2100),
  month: z.coerce.number().int().min(1).max(12)
});
