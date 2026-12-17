# 文档空间与类文件系统存储架构

Blogus 采用 **「文档空间 + 树形索引 + 文档/资产分离」** 的存储模型，参考飞书知识库与 Unix 文件系统（dentry/inode）设计，同时服务于浏览器知识库阅读/编辑、跨公开空间博客聚合以及 Agent 友好的 CLI 操作。

## 1. 数据模型

| 表名 | 职责 | 关键字段与约束 |
| --- | --- | --- |
| `spaces` | 顶层文档空间与权限边界 | `slug`（唯一）、`name`、`visibility`（`public` \| `private`）、`owner_id`、`sort_order` |
| `space_nodes` | 空间内树形目录索引 | `space_id`、`parent_id`（允许指向 `folder` 或 `doc`，支持飞书式文档挂子文档）、`kind`（`folder` \| `doc` \| `asset`）、`name`（同级唯一路径段）、`title`（展示名）、`position`、`doc_id`、`asset_id` |
| `documents` | 文档内容与双视图存储 | `space_id`、`content_format`（`markdown` \| `lexical`）、`content`（Markdown 正文或派生 Markdown）、`rich_content`（Lexical JSONB）、`rich_schema_version`、预留 `view_count` / `last_viewed_at` 排序索引 |
| `assets` | 图片与文件元数据 | `space_id`、`storage_driver`、`bucket`、`object_key`、`filename`、`mime_type`、`size_bytes`、`sha256`、`width`、`height`（上传时流式提取栅格图宽高，空间图库按 `(space_id, sha256)` 去重复用） |
| `document_assets` | 文档内嵌资产引用关系 | 联合主键 `(document_id, asset_id)`（保存 Markdown / Lexical / 封面图时自动提取 `/api/assets/:id/raw` 同步，支撑跨空间迁移权限随动与孤儿资产清理） |
| `document_date_events` | 日历日期索引 | `space_id`、`document_id`、`event_date`、`title`、`published_at`（公开日历查询按 `spaces.visibility = 'public'` 实时过滤） |
| `node_links` | 站内空间链接与双向关联索引 | 联合主键 `(source_doc_id, target_path)`、`target_node_id`（外键关联 `space_nodes.id`，删除时置空保留悬空记录以便巡检） |

## 2. 权限与文件安全

- **空间边界**：文档不再区分草稿/发布/归档状态，可见性完全由所属空间决定：`private` 空间下所有节点（文档、目录、图片、附件）仅所有者/管理员鉴权可读；`public` 空间下所有文档与节点直接对外可见。
- **跨公开空间聚合**：`/posts`（归档页）与 `/timeline`（日历页）分别调用 `/api/public/documents` 与 `/api/public/calendar`，直接聚合所有 `visibility = 'public'` 空间下的文档。
- **受控资产访问**：空间资产统一存放在 `spaces/` 对象前缀下；本地存储通过 `@fastify/static` 的 `allowedPath` 禁止直链访问 `/uploads/spaces/*`，所有空间文件统一经 `GET /api/assets/:id/raw`（内容寻址强缓存）或节点级稳定直链 `GET /api/nodes/:nodeId/raw`、`GET /api/fs/raw?path=...`（`ETag` 协商缓存，`put --overwrite` 后链接不变）校验空间权限后流式返回。

## 3. Markdown 与 Lexical 富文本双视图一致性

- **富文本视图保存**：`content_format = 'lexical'`，写入 `rich_content`（Lexical `SerializedEditorState`），同时前端自动导出派生 Markdown 写入 `content`，确保 `blogus-cli cat`、搜索与阅读时长估算始终同步。
- **Markdown 视图或 CLI 保存**：`content_format = 'markdown'`，更新 `content` 并清空过期 `rich_content`，下次切换到富文本视图时由最新 Markdown 重建 Lexical 状态，避免双源不同步。

## 4. 站内链接与迁移防断链

- **双端统一写法**：Markdown 与富文本正文直接书写**相对路径**（如 `./拆解`、`../其他话题/原文`）或**与 CLI 一致的虚拟绝对路径**（如 `/topics/职场与组织管理/B站-降本与增效/拆解`，无需 `/spaces` 前缀与百分号编码）；前端渲染器自动解析相对路径并映射为 SPA 路由原地无刷新切换。
- **自动吸附与迁移随动**：文档保存时提取站内链接写入 `node_links`（目标未创建时暂存为悬空链，目标创建后自动吸附绑定 `target_node_id`）。当任意目录或文档改名、移动或跨空间迁移时，事务内自动重写所有受影响的上游入链与跨目录相对出链（同步更新 Markdown 与 Lexical JSON，且不污染文档原 `updated_at`）。
- **权限隔离与永久短链**：文档详情自动附带双向关联（`outbound` 与 `backlinks`），严格按访问者的空间可读权限过滤，不向匿名访客暴露私有空间节点；同时支持 `/n/:nodeId`（`GET /api/nodes/:id/locate`）按永久节点 ID 重定向至最新路径。

## 5. `blogus-cli` 文件系统视角与 `assets/` 归档机制

所有空间与节点统一映射为虚拟路径 `/<space-slug>/<segment1>/<segment2>`，后端提供 `/api/fs/*` 一次性完成路径解析：

- **`assets/` 子目录图片归档**：`blogus-cli put` 传图片至 `--in <dir>`、`blogus-cli publish` 打包发布以及网页端目录上传图片时，会自动把图片放入对应目录的 `assets/` 子目录（正常显示与浏览，避免图片直接平铺在正文同级目录）。

- **飞书式文档挂子文档的 CLI 语义**：`cat /space/doc` 读取文档正文，`ls /space/doc` 列出其下挂的子文档/附件，`tree /space` 默认折叠纯叶子并消除父标题复读以节省 Agent 上下文（`--full` 展开完整视图，以 `[doc+]` 标示带子节点的文档）。
- **URL 与短链直读**：CLI 自动将完整前端 URL（含 `/spaces/...` 前缀与百分号编码）及永久短链 `/n/:nodeId` 归一化为虚拟路径，无需人工手动转换。
- **常用命令**（均支持 `--json`）：`space ls/create/set/rm`、`ls`、`tree`、`search`（别名 `find`，跨可读空间搜路径/标题/标签/正文或 `--recent` 查看最近修改）、`stat`、`cat`、`mkdir`、`write`（`-f` 原生识别顶部 YAML Frontmatter）、`put`（支持 `-c` WebP 压缩与 `--overwrite` 原地替换已有资产节点）、`asset ls/put/prune`（管理不占目录树的空间图片库与孤儿清理）、`publish`（一键打包发布 Markdown + 配图 + 配套 HTML 演示页）、`get`、`mv`、`rm`、`links`（支持 `links <space-or-folder> --check` 巡检悬空断链）。

## 6. 历史数据迁移与旧表清理

- 幂等迁移脚本：[server/src/scripts/migrate-posts-to-spaces.ts](../server/src/scripts/migrate-posts-to-spaces.ts)（复用原 `posts.id` 与 `folders.id`，支持 `--dry-run`）。
- 清理旧表 SQL：[server/src/scripts/drop-legacy-post-tables.sql](../server/src/scripts/drop-legacy-post-tables.sql)（仅在确认迁移验收无误并备份后手动执行）。
