import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config.js";
import * as schema from "../db/schema.js";
import { documentDateEvents, documents, spaceNodes, spaces, users } from "../db/schema.js";
import { ensureDatabaseSchema } from "../plugins/db.js";
import { normalizeNodeName } from "../repositories/space-nodes.js";

const dryRun = process.argv.includes("--dry-run");
const targetSlug = process.env.MIGRATE_SPACE_SLUG?.trim() || "blog";
const targetName = process.env.MIGRATE_SPACE_NAME?.trim() || "博客文档";

interface LegacyFolderRow {
  id: string;
  user_id: string;
  name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface LegacyPostRow {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string | null;
  cover_image_url: string | null;
  tags: string[] | null;
  folder_id: string | null;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
  published_at: Date | string | null;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return toDate(value);
}

async function tableExists(client: postgres.Sql, tableName: string): Promise<boolean> {
  const rows = await client<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ${tableName}
    ) AS exists
  `;
  return Boolean(rows[0]?.exists);
}

async function main() {
  const client = postgres(config.database.url, { max: 4, onnotice: () => {} });
  const db = drizzle(client, { schema });

  try {
    const hasPostsTable = await tableExists(client, "posts");
    const hasFoldersTable = await tableExists(client, "folders");
    if (!hasPostsTable && !hasFoldersTable) {
      console.log("Legacy posts/folders tables do not exist; nothing to migrate.");
      return;
    }

    const [adminUser] = await db
      .select()
      .from(users)
      .where(eq(users.role, "admin"))
      .orderBy(asc(users.createdAt))
      .limit(1);

    const owner =
      adminUser ??
      (await db.select().from(users).orderBy(asc(users.createdAt)).limit(1))[0];

    if (!owner) {
      console.log("No users found in database; nothing to migrate.");
      return;
    }

    const allFolders = hasFoldersTable
      ? await client<LegacyFolderRow[]>`SELECT id, user_id, name, created_at, updated_at FROM folders ORDER BY created_at ASC`
      : [];
    const allPosts = hasPostsTable
      ? await client<LegacyPostRow[]>`
          SELECT id, title, slug, content, excerpt, cover_image_url, tags, folder_id, status, created_at, updated_at, published_at
          FROM posts
          ORDER BY created_at ASC
        `
      : [];

    console.log(
      `Found ${allFolders.length} folder(s) and ${allPosts.length} post(s). Target space: /${targetSlug} (${targetName}), owner=${owner.email}${dryRun ? " [DRY RUN]" : ""}`
    );

    if (dryRun) {
      return;
    }

    await ensureDatabaseSchema(client);

    // 1. Ensure default public space exists
    let [space] = await db.select().from(spaces).where(eq(spaces.slug, targetSlug)).limit(1);
    if (!space) {
      [space] = await db
        .insert(spaces)
        .values({
          ownerId: owner.id,
          slug: targetSlug,
          name: targetName,
          description: "从历史博客文章迁移的默认公开文档空间",
          visibility: "public",
          sortOrder: 0
        })
        .returning();
      console.log(`Created space /${space.slug} (${space.id})`);
    } else {
      console.log(`Reusing existing space /${space.slug} (${space.id})`);
    }

    // 2. Migrate folders -> space_nodes(kind='folder') using folder.id for idempotency
    let migratedFolders = 0;
    let folderPos = 1000;
    const usedNamesByParent = new Map<string, Set<string>>();

    const existingNodes = await db.select().from(spaceNodes).where(eq(spaceNodes.spaceId, space.id));
    for (const node of existingNodes) {
      const key = node.parentId ?? "__root__";
      const set = usedNamesByParent.get(key) ?? new Set<string>();
      set.add(node.name);
      usedNamesByParent.set(key, set);
    }

    function claimUniqueName(parentId: string | null, preferred: string): string {
      const key = parentId ?? "__root__";
      const set = usedNamesByParent.get(key) ?? new Set<string>();
      const base = normalizeNodeName(preferred) || "item";
      let candidate = base;
      let suffix = 2;
      while (set.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
      }
      set.add(candidate);
      usedNamesByParent.set(key, set);
      return candidate;
    }

    const existingNodeIds = new Set(existingNodes.map((n) => n.id));
    const existingDocIds = new Set(existingNodes.map((n) => n.docId).filter((id): id is string => Boolean(id)));

    for (const folder of allFolders) {
      if (existingNodeIds.has(folder.id)) {
        continue;
      }
      const name = claimUniqueName(null, folder.name);
      await db
        .insert(spaceNodes)
        .values({
          id: folder.id,
          spaceId: space.id,
          parentId: null,
          kind: "folder",
          name,
          title: folder.name,
          position: folderPos,
          createdBy: folder.user_id,
          createdAt: toDate(folder.created_at),
          updatedAt: toDate(folder.updated_at)
        })
        .onConflictDoNothing();
      folderPos += 1000;
      migratedFolders += 1;
    }

    // 3. Migrate posts -> documents + space_nodes(kind='doc') + document_date_events
    let migratedDocs = 0;
    let docPos = folderPos + 1000;

    for (const post of allPosts) {
      if (existingDocIds.has(post.id)) {
        continue;
      }

      const parentId = post.folder_id ?? null;
      const nodeName = claimUniqueName(parentId, post.slug || post.title);
      const createdAt = toDate(post.created_at);
      const updatedAt = toDate(post.updated_at);
      const publishedAt = toNullableDate(post.published_at);

      await db.transaction(async (tx) => {
        await tx
          .insert(documents)
          .values({
            id: post.id,
            spaceId: space.id,
            authorId: owner.id,
            title: post.title,
            contentFormat: "markdown",
            content: post.content,
            excerpt: post.excerpt,
            coverImageUrl: post.cover_image_url,
            tags: post.tags,
            status: post.status,
            viewCount: 0,
            publishedAt,
            createdAt,
            updatedAt
          })
          .onConflictDoNothing();

        await tx
          .insert(spaceNodes)
          .values({
            spaceId: space.id,
            parentId,
            kind: "doc",
            name: nodeName,
            title: post.title,
            position: docPos,
            docId: post.id,
            createdBy: owner.id,
            createdAt,
            updatedAt
          })
          .onConflictDoNothing();

        if (post.status === "published") {
          const eventAt = publishedAt ?? createdAt;
          await tx
            .insert(documentDateEvents)
            .values({
              spaceId: space.id,
              documentId: post.id,
              eventDate: eventAt,
              title: post.title,
              publishedAt: eventAt
            })
            .onConflictDoNothing();
        }
      });

      docPos += 1000;
      migratedDocs += 1;
    }

    console.log(
      `Migration complete: ${migratedFolders} folder(s) and ${migratedDocs} document(s) migrated into /${space.slug}.`
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
