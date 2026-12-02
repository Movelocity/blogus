import fp from "fastify-plugin";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config.js";
import * as schema from "../db/schema.js";
import { rebuildAllNodeLinks } from "../repositories/node-links.js";

export async function ensureDatabaseSchema(client: postgres.Sql) {
  await client`CREATE EXTENSION IF NOT EXISTS pgcrypto`;
  await client`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email varchar(320) NOT NULL UNIQUE,
      name varchar(120),
      role varchar(24) NOT NULL DEFAULT 'user',
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS role varchar(24) NOT NULL DEFAULT 'user'
  `;
  await client`
    UPDATE users
    SET role = 'admin'
    WHERE id = (
      SELECT id FROM users ORDER BY created_at ASC LIMIT 1
    )
    AND NOT EXISTS (
      SELECT 1 FROM users WHERE role = 'admin'
    )
  `;
  await client`
    CREATE TABLE IF NOT EXISTS invite_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code varchar(120) NOT NULL UNIQUE,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      used_count integer NOT NULL DEFAULT 0,
      max_uses integer,
      expires_at timestamptz,
      disabled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS invite_codes_created_by_idx ON invite_codes(created_by)
  `;
  await client`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      refresh_token_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions(user_id)
  `;
  await client`
    CREATE TABLE IF NOT EXISTS notes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date date NOT NULL,
      content text NOT NULL DEFAULT '',
      is_public boolean NOT NULL DEFAULT false,
      is_archived boolean NOT NULL DEFAULT false,
      tags text[],
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS notes_user_id_idx ON notes(user_id)
  `;
  await client`
    CREATE INDEX IF NOT EXISTS notes_date_idx ON notes(date)
  `;
  await client`
    CREATE TABLE IF NOT EXISTS text_card_workspaces (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS text_card_workspaces_user_id_idx ON text_card_workspaces(user_id)
  `;
  await client`
    CREATE TABLE IF NOT EXISTS text_card_panes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL REFERENCES text_card_workspaces(id) ON DELETE CASCADE,
      title text NOT NULL DEFAULT '',
      content text NOT NULL DEFAULT '',
      x integer NOT NULL DEFAULT 0,
      y integer NOT NULL DEFAULT 0,
      width integer NOT NULL DEFAULT 560,
      height integer NOT NULL DEFAULT 280,
      z_index integer NOT NULL DEFAULT 1,
      hl_mode text NOT NULL DEFAULT '',
      minimized boolean NOT NULL DEFAULT false,
      word_wrap boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS text_card_panes_workspace_id_idx ON text_card_panes(workspace_id)
  `;

  // Document Spaces schema
  await client`
    CREATE TABLE IF NOT EXISTS spaces (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug varchar(120) NOT NULL UNIQUE,
      name varchar(160) NOT NULL,
      description text NOT NULL DEFAULT '',
      icon varchar(64),
      cover_image_url text,
      visibility varchar(24) NOT NULL DEFAULT 'private',
      sort_order integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS spaces_owner_id_idx ON spaces(owner_id)
  `;
  await client`
    CREATE INDEX IF NOT EXISTS spaces_visibility_idx ON spaces(visibility)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      author_id uuid REFERENCES users(id) ON DELETE SET NULL,
      title varchar(240) NOT NULL,
      content_format varchar(24) NOT NULL DEFAULT 'markdown',
      content text NOT NULL DEFAULT '',
      rich_content jsonb,
      rich_schema_version integer,
      excerpt text,
      cover_image_url text,
      tags text[],
      view_count bigint NOT NULL DEFAULT 0,
      last_viewed_at timestamptz,
      published_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS documents_space_pub_idx ON documents(space_id, published_at DESC)
  `;
  await client`
    CREATE INDEX IF NOT EXISTS documents_views_pub_idx ON documents(view_count DESC, published_at DESC)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS assets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id uuid REFERENCES spaces(id) ON DELETE CASCADE,
      storage_driver varchar(24) NOT NULL,
      bucket varchar(120) NOT NULL,
      object_key text NOT NULL,
      filename varchar(240) NOT NULL,
      mime_type varchar(160) NOT NULL,
      size_bytes bigint NOT NULL DEFAULT 0,
      sha256 varchar(64),
      width integer,
      height integer,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS assets_space_id_idx ON assets(space_id)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS space_nodes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      parent_id uuid REFERENCES space_nodes(id) ON DELETE CASCADE,
      kind varchar(24) NOT NULL,
      name varchar(180) NOT NULL,
      title varchar(240) NOT NULL,
      icon varchar(64),
      position double precision NOT NULL DEFAULT 0,
      doc_id uuid UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
      asset_id uuid UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE UNIQUE INDEX IF NOT EXISTS space_nodes_root_name_uniq
      ON space_nodes(space_id, name) WHERE parent_id IS NULL
  `;
  await client`
    CREATE UNIQUE INDEX IF NOT EXISTS space_nodes_child_name_uniq
      ON space_nodes(space_id, parent_id, name) WHERE parent_id IS NOT NULL
  `;
  await client`
    CREATE INDEX IF NOT EXISTS space_nodes_space_parent_pos_idx
      ON space_nodes(space_id, parent_id, position)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS document_assets (
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (document_id, asset_id)
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS document_assets_asset_id_idx ON document_assets(asset_id)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS document_date_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      document_id uuid NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
      event_date date NOT NULL,
      title varchar(240) NOT NULL,
      published_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS document_date_events_event_date_idx ON document_date_events(event_date)
  `;
  await client`
    CREATE INDEX IF NOT EXISTS document_date_events_space_id_idx ON document_date_events(space_id)
  `;

  await client`
    CREATE TABLE IF NOT EXISTS node_links (
      source_doc_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      target_node_id uuid REFERENCES space_nodes(id) ON DELETE SET NULL,
      target_path text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (source_doc_id, target_path)
    )
  `;
  await client`
    CREATE INDEX IF NOT EXISTS node_links_target_node_id_idx ON node_links(target_node_id)
  `;
  await client`
    CREATE INDEX IF NOT EXISTS node_links_target_path_idx ON node_links(target_path)
  `;

  // 文档不再区分草稿/发布状态，由所属空间可见性统一控制；幂等回填历史缺失发布时间与日历事件
  await client`
    UPDATE documents
    SET published_at = created_at
    WHERE published_at IS NULL
  `;
  await client`
    INSERT INTO document_date_events (space_id, document_id, event_date, title, published_at)
    SELECT
      d.space_id,
      d.id,
      (COALESCE(d.published_at, d.created_at) AT TIME ZONE 'UTC')::date,
      d.title,
      COALESCE(d.published_at, d.created_at)
    FROM documents d
    WHERE NOT EXISTS (
      SELECT 1 FROM document_date_events e WHERE e.document_id = d.id
    )
  `;
}

async function seedDefaultInviteCode(client: postgres.Sql) {
  if (!config.auth.defaultInviteCode) {
    return;
  }

  await client`
    INSERT INTO invite_codes (code)
    VALUES (${config.auth.defaultInviteCode})
    ON CONFLICT (code) DO NOTHING
  `;
}

export const dbPlugin = fp(async (app) => {
  const client = postgres(config.database.url, {
    max: 10,
    idle_timeout: 20,
    onnotice: () => {}
  });

  await ensureDatabaseSchema(client);
  await seedDefaultInviteCode(client);

  const db = drizzle(client, { schema });
  app.decorate("db", db);

  // 首次升级后若存在存量文档且 node_links 尚未回填，自动构建初始站内链接关系索引
  const [{ linkCount }] = await client<Array<{ linkCount: number }>>`
    SELECT count(*)::int AS "linkCount" FROM node_links
  `;
  if (linkCount === 0) {
    const [{ docCount }] = await client<Array<{ docCount: number }>>`
      SELECT count(*)::int AS "docCount" FROM documents
    `;
    if (docCount > 0) {
      await rebuildAllNodeLinks(db);
    }
  }
  app.addHook("onClose", async () => {
    await client.end();
  });
});
