import { pathToFileURL } from "node:url";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config.js";
import * as schema from "../db/schema.js";
import { spaceNodes, spaces } from "../db/schema.js";
import { generateBase36Slug, isBase36Slug } from "../lib/base36-slug.js";
import { DrizzleSpaceNodeRepository } from "../repositories/space-nodes.js";

export interface MigrationCandidateNode {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: string;
  name: string;
  createdAt: Date | string;
}

export interface PlannedNodeMigration {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: string;
  oldName: string;
  newName: string;
}

function allocateUniqueBase36(used: Set<string>, slugFactory: () => string): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = slugFactory();
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  const fallback = slugFactory();
  let suffix = 2;
  while (used.has(`${fallback}-${suffix}`)) {
    suffix += 1;
  }
  return `${fallback}-${suffix}`;
}

/**
 * 为单个空间内的节点生成幂等的 6 位 base36 编码迁移计划。
 * - 已经是 6 位 base36 的节点保持不变
 * - 其余节点（含中文、拼音或旧路径名）统一分配同级唯一的 6 位 base36 编码
 */
export function planSpaceNodeBase36Migrations(
  nodes: MigrationCandidateNode[],
  slugFactory: () => string = generateBase36Slug
): PlannedNodeMigration[] {
  const siblingUsedMap = new Map<string, Set<string>>();
  const keyOf = (spaceId: string, parentId: string | null) => `${spaceId}:${parentId ?? "root"}`;

  for (const node of nodes) {
    const key = keyOf(node.spaceId, node.parentId);
    let set = siblingUsedMap.get(key);
    if (!set) {
      set = new Set<string>();
      siblingUsedMap.set(key, set);
    }
    set.add(node.name);
  }

  const ordered = [...nodes].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const plan: PlannedNodeMigration[] = [];
  for (const node of ordered) {
    if (isBase36Slug(node.name)) {
      continue;
    }

    const key = keyOf(node.spaceId, node.parentId);
    const used = siblingUsedMap.get(key)!;
    used.delete(node.name);

    const nextName = allocateUniqueBase36(used, slugFactory);
    used.add(nextName);

    plan.push({
      id: node.id,
      spaceId: node.spaceId,
      parentId: node.parentId,
      kind: node.kind,
      oldName: node.name,
      newName: nextName
    });
  }

  return plan;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const spaceArg = process.argv.find((arg) => arg.startsWith("--space="));
  const targetSpaceSlug = spaceArg ? spaceArg.slice("--space=".length).trim() : "";

  const client = postgres(config.database.url, { max: 4, onnotice: () => {} });
  const db = drizzle(client, { schema });
  const nodeRepo = new DrizzleSpaceNodeRepository(db);

  try {
    const targetSpaces = targetSpaceSlug
      ? await db.select().from(spaces).where(eq(spaces.slug, targetSpaceSlug))
      : await db.select().from(spaces).orderBy(asc(spaces.sortOrder), asc(spaces.createdAt));

    if (targetSpaces.length === 0) {
      console.log(
        targetSpaceSlug
          ? `Space "${targetSpaceSlug}" not found.`
          : "No spaces found in database."
      );
      return;
    }

    let totalPlanned = 0;
    let totalUpdated = 0;

    for (const space of targetSpaces) {
      const nodes = await db
        .select({
          id: spaceNodes.id,
          spaceId: spaceNodes.spaceId,
          parentId: spaceNodes.parentId,
          kind: spaceNodes.kind,
          name: spaceNodes.name,
          createdAt: spaceNodes.createdAt
        })
        .from(spaceNodes)
        .where(eq(spaceNodes.spaceId, space.id));

      const plan = planSpaceNodeBase36Migrations(nodes);
      totalPlanned += plan.length;

      if (plan.length === 0) {
        console.log(`[${space.slug}] no nodes need slug migration.`);
        continue;
      }

      console.log(`[${space.slug}] ${plan.length} node(s) to migrate${dryRun ? " (dry-run)" : ""}:`);
      for (const item of plan) {
        console.log(`  - (${item.kind}) ${item.oldName} -> ${item.newName}`);
        if (!dryRun) {
          await nodeRepo.updateNode(item.id, { name: item.newName });
          totalUpdated += 1;
        }
      }
    }

    console.log(
      dryRun
        ? `Dry-run complete: ${totalPlanned} node(s) would be updated.`
        : `Migration complete: ${totalUpdated}/${totalPlanned} node(s) updated.`
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error("Failed to migrate node names to base36:", err);
    process.exit(1);
  });
}
