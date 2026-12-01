import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  name: varchar("name", { length: 120 }),
  role: varchar("role", { length: 24 }).default("user").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
});

export const inviteCodes = pgTable(
  "invite_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: varchar("code", { length: 120 }).notNull().unique(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    usedCount: integer("used_count").default(0).notNull(),
    maxUses: integer("max_uses"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("invite_codes_created_by_idx").on(table.createdBy)]
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    refreshTokenHash: text("refresh_token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("auth_sessions_user_id_idx").on(table.userId)]
);


export const folders = pgTable(
  "folders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => folders.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [uniqueIndex("folders_user_name_idx").on(table.userId, table.name)]
);

export const posts = pgTable("posts", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: varchar("title", { length: 240 }).notNull(),
  slug: varchar("slug", { length: 260 }).notNull().unique(),
  content: text("content").default("").notNull(),
  excerpt: text("excerpt"),
  coverImageUrl: text("cover_image_url"),
  tags: text("tags").array(),
  folderId: uuid("folder_id").references(() => folders.id, { onDelete: "set null" }),
  status: varchar("status", { length: 24 }).default("draft").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true })
});

export const postDateEvents = pgTable(
  "post_date_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    eventDate: date("event_date", { mode: "date" }).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    slug: varchar("slug", { length: 260 }).notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    index("post_date_events_event_date_idx").on(table.eventDate),
    index("post_date_events_post_id_idx").on(table.postId)
  ]
);

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    content: text("content").default("").notNull(),
    isPublic: boolean("is_public").default(false).notNull(),
    isArchived: boolean("is_archived").default(false).notNull(),
    tags: text("tags").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    index("notes_user_id_idx").on(table.userId),
    index("notes_date_idx").on(table.date)
  ]
);

export const textCardWorkspaces = pgTable(
  "text_card_workspaces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("text_card_workspaces_user_id_idx").on(table.userId)]
);

export const textCardPanes = pgTable(
  "text_card_panes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => textCardWorkspaces.id, { onDelete: "cascade" }),
    title: text("title").default("").notNull(),
    content: text("content").default("").notNull(),
    x: integer("x").default(0).notNull(),
    y: integer("y").default(0).notNull(),
    width: integer("width").default(560).notNull(),
    height: integer("height").default(280).notNull(),
    zIndex: integer("z_index").default(1).notNull(),
    hlMode: text("hl_mode").default("").notNull(),
    minimized: boolean("minimized").default(false).notNull(),
    wordWrap: boolean("word_wrap").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("text_card_panes_workspace_id_idx").on(table.workspaceId)]
);

// ---------------------------------------------------------------------------
// Document Spaces
// ---------------------------------------------------------------------------

export const spaces = pgTable(
  "spaces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 120 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description").default("").notNull(),
    icon: varchar("icon", { length: 64 }),
    coverImageUrl: text("cover_image_url"),
    visibility: varchar("visibility", { length: 24 }).default("private").notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    index("spaces_owner_id_idx").on(table.ownerId),
    index("spaces_visibility_idx").on(table.visibility)
  ]
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    title: varchar("title", { length: 240 }).notNull(),
    contentFormat: varchar("content_format", { length: 24 }).default("markdown").notNull(),
    content: text("content").default("").notNull(),
    richContent: jsonb("rich_content"),
    richSchemaVersion: integer("rich_schema_version"),
    excerpt: text("excerpt"),
    coverImageUrl: text("cover_image_url"),
    tags: text("tags").array(),
    status: varchar("status", { length: 24 }).default("draft").notNull(),
    viewCount: bigint("view_count", { mode: "number" }).default(0).notNull(),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    index("documents_space_status_pub_idx").on(table.spaceId, table.status, table.publishedAt),
    index("documents_public_views_idx").on(table.status, table.viewCount, table.publishedAt)
  ]
);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    storageDriver: varchar("storage_driver", { length: 24 }).notNull(),
    bucket: varchar("bucket", { length: 120 }).notNull(),
    objectKey: text("object_key").notNull(),
    filename: varchar("filename", { length: 240 }).notNull(),
    mimeType: varchar("mime_type", { length: 160 }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).default(0).notNull(),
    sha256: varchar("sha256", { length: 64 }),
    width: integer("width"),
    height: integer("height"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("assets_space_id_idx").on(table.spaceId)]
);

export const spaceNodes = pgTable(
  "space_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => spaceNodes.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 24 }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    icon: varchar("icon", { length: 64 }),
    position: doublePrecision("position").default(0).notNull(),
    docId: uuid("doc_id")
      .unique()
      .references(() => documents.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .unique()
      .references(() => assets.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    uniqueIndex("space_nodes_root_name_uniq")
      .on(table.spaceId, table.name)
      .where(sql`${table.parentId} IS NULL`),
    uniqueIndex("space_nodes_child_name_uniq")
      .on(table.spaceId, table.parentId, table.name)
      .where(sql`${table.parentId} IS NOT NULL`),
    index("space_nodes_space_parent_pos_idx").on(table.spaceId, table.parentId, table.position)
  ]
);

export const documentAssets = pgTable(
  "document_assets",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.assetId] }),
    index("document_assets_asset_id_idx").on(table.assetId)
  ]
);

export const documentDateEvents = pgTable(
  "document_date_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .unique()
      .references(() => documents.id, { onDelete: "cascade" }),
    eventDate: date("event_date", { mode: "date" }).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [
    index("document_date_events_event_date_idx").on(table.eventDate),
    index("document_date_events_space_id_idx").on(table.spaceId)
  ]
);
