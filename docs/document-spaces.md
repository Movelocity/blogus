# 文档空间与类文件系统存储架构

Blogus 采用 **「文档空间 + 树形索引 + 文档/资产分离」** 的存储模型，参考飞书知识库与 Unix 文件系统（dentry/inode）设计，同时服务于浏览器知识库阅读/编辑、跨公开空间博客聚合以及 Agent 友好的 CLI 操作。

## 1. 数据模型

| 表名 | 职责 | 关键字段与约束 |
| --- | --- | --- |
| `spaces` | 顶层文档空间与权限边界 | `slug`（唯一）、`name`、`visibility`（`public` \| `private`）、`owner_id`、`sort_order` |
| `space_nodes` | 空间内树形目录索引 | `space_id`、`parent_id`（允许指向 `folder` 或 `doc`，支持飞书式文档挂子文档）、`kind`（`folder` \| `doc` \| `asset`）、`name`（同级唯一路径段）、`title`（展示名）、`position`、`doc_id`、`asset_id` |
| `documents` | 文档内容与双视图存储 | `space_id`、`content_format`（`markdown` \| `lexical`）、`content`（Markdown 正文或派生 Markdown）、`rich_content`（Lexical JSONB）、`rich_schema_version`、预留 `view_count` / `last_viewed_at` 排序索引 |
| `assets` | 图片与文件元数据 | `space_id`、`storage_driver`、`bucket`、`object_key`、`filename`、`mime_type`、`size_bytes`、`sha256` |
| `document_assets` | 文档内嵌资产引用关系 | 联合主键 `(document_id, asset_id)` |
| `document_date_events` | 日历日期索引 | `space_id`、`document_id`、`event_date`、`title`、`published_at`（公开日历查询按 `spaces.visibility = 'public'` 实时过滤） |

## 2. 权限与文件安全

- **空间边界**：文档不再区分草稿/发布/归档状态，可见性完全由所属空间决定：`private` 空间下所有节点（文档、目录、图片、附件）仅所有者/管理员鉴权可读；`public` 空间下所有文档与节点直接对外可见。
- **跨公开空间聚合**：`/posts`（归档页）与 `/timeline`（日历页）分别调用 `/api/public/documents` 与 `/api/public/calendar`，直接聚合所有 `visibility = 'public'` 空间下的文档。
- **受控资产访问**：空间资产统一存放在 `spaces/` 对象前缀下；本地存储通过 `@fastify/static` 的 `allowedPath` 禁止直链访问 `/uploads/spaces/*`，所有空间文件统一经 `GET /api/assets/:id/raw` 校验空间权限后流式返回（公开空间返回强缓存头，私有空间返回 `Cache-Control: private, no-store`）。

## 3. Markdown 与 Lexical 富文本双视图一致性

- **富文本视图保存**：`content_format = 'lexical'`，写入 `rich_content`（Lexical `SerializedEditorState`），同时前端自动导出派生 Markdown 写入 `content`，确保 `blogus-cli cat`、搜索与阅读时长估算始终同步。
- **Markdown 视图或 CLI 保存**：`content_format = 'markdown'`，更新 `content` 并清空过期 `rich_content`，下次切换到富文本视图时由最新 Markdown 重建 Lexical 状态，避免双源不同步。

## 4. `blogus-cli` 文件系统视角

所有空间与节点统一映射为虚拟路径 `/<space-slug>/<segment1>/<segment2>`，后端提供 `/api/fs/*` 一次性完成路径解析：

- **飞书式文档挂子文档的 CLI 语义**：`cat /space/doc` 读取文档正文，`ls /space/doc` 列出其下挂的子文档/附件，`tree /space` 以 `[doc+]` 标示带子节点的文档。
- **常用命令**（均支持 `--json`）：`space ls/create/set/rm`、`ls`、`tree`、`stat`、`cat`、`mkdir`、`write`、`put`、`get`、`mv`、`rm`。

## 5. 历史数据迁移与旧表清理

- 幂等迁移脚本：[server/src/scripts/migrate-posts-to-spaces.ts](../server/src/scripts/migrate-posts-to-spaces.ts)（复用原 `posts.id` 与 `folders.id`，支持 `--dry-run`）。
- 清理旧表 SQL：[server/src/scripts/drop-legacy-post-tables.sql](../server/src/scripts/drop-legacy-post-tables.sql)（仅在确认迁移验收无误并备份后手动执行）。
