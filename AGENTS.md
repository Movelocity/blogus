# AGENTS.md

本文件记录在 Blogus 仓库中协作时须遵守的约束，避免 Agent 做出不符合维护习惯或用户预期的操作。

## 语言与沟通

- 默认使用中文回复。
- 长期主义，不做短期有效但有损项目长期开发的事。
- 发现隐患，或不得已使用过度方案时，请告知用户。
- 执行有副作用的操作前，先说明将要做什么。
- 遇到用户明确表达“不接受这种写法/流程”时，可以先提供复数个方案供选择，选好再继续，避免做无用功。

## 状态检查与执行前置

- 执行构建镜像、启动容器、停止容器、重启容器、拉取镜像等非纯代码任务前，先检查当前状态，避免重复启动、端口冲突或打断用户已有服务。

## 账号密码重置

- 没有找回密码页面，也不要为了临时救急新增匿名重置接口；标准方式是服务器本机执行 `make reset-password`。
- 实现位于 `server/src/scripts/reset-password.ts`：列账号、按序号/邮箱选择、输入新密码两次（显示 * 不显示明文）、写 `password_hash`，并删除该账号 `auth_sessions` 以注销所有登录。
- 支持 `RESET_EMAIL=... make reset-password` 预选账号，密码仍必须交互输入；禁止通过命令行参数或环境变量传递明文密码。
- 数据库地址取 `.env` 的 `DATABASE_URL`；脚本只改库，不需要重启服务。

## 文档维护

- 开发阶段的脚本命令可以看 [DEV.md](./DEV.md)
- 修改脚本或推荐命令后，同步更新 `README.md`(给人看)、`AGENTS.md`(给Coding Agent看)、`docs/*` 系列文档以及 `skills/blogus/`（Agent 全局技能唯一真源，`make install-cli` / `make install-skill` 通过软链同步至 `~/.agents/skills/blogus`）。

## CLI 登录

- `blogus-cli login`（无参）走设备码/浏览器登录，token 写入 `~/.blogus-cli/config.json`；支持 `blogus-cli remote [ls|use|set|rm]` 在 `prod` 与 `local` 等多环境间切换（各自独立保存 token，顶层字段保持同步兼容），或通过全局 `-R, --remote <name|url>` 单次临时指定远端。`-e/-p` 密码登录与 `-t` 存 token 为备选，行为不变。
- 授权页地址取 config.json 的 `webBaseUrl`，未配置时按 `apiBaseUrl` 推导（开发默认 3009 → 5177）；联调需先 `make dev` 起 server/client。

## 前端工具页

- 图片编辑器路由为 `/tools/image-editor`，必须保持 React lazy 独立加载，不得引入博客正文布局或后端图片接口。
- 卡片笔记路由为 `/tools/text-cards`，同样 lazy 独立 chunk、全屏画布工具页、不套 `BlogLayout`；数据经 `/api/text-cards` 持久化，需登录。
- 富文本编辑器路由为 `/tools/rich-editor`，Lexical POC：lazy 独立 chunk（`RichEditorPage-*.js`）、全屏、不套 `BlogLayout`；页脚入口始终可见、无需登录；草稿存 `localStorage`（`blogus:rich-editor:draft`）；上传复用 `uploadFile()`，未登录时 toast 提示。
- 工具入口只放在共享页脚，不加入 `Navigation.tsx`；图片内容仅在浏览器内存中处理；「卡片笔记」仅登录后在页脚显示；「富文本编辑器」始终显示。

## 文档空间与存储模型

- 文章存储已重构为「文档空间 + 树形索引 + 文档/资产分离」：`spaces`、`space_nodes`、`documents`、`assets`、`document_assets`、`document_date_events`、`node_links`；旧表 `posts`、`folders`、`post_date_events` 已废弃。
- 权限以 `spaces.visibility`（`public` | `private`）为统一边界，文档不再区分草稿/发布/归档状态；空间资产统一存放于 `spaces/` 对象前缀下，本地模式禁用静态直链，必须经 `/api/assets/:id/raw` 鉴权读取。
- `space_nodes` 支持飞书式层级：`folder` 与 `doc` 均可挂载子节点；`documents` 支持 `markdown` 与 `lexical` 富文本双视图（富文本保存时同步生成派生 Markdown 写入 `content`，Markdown/CLI 保存时清空过期 `rich_content`），并预留 `view_count` / `last_viewed_at` 排序字段。
- 站内链接统一使用相对路径（如 `./拆解`）或与 CLI 一致的虚拟路径（如 `/topics/分类/话题/原文`，不写 `/spaces` 前缀或百分号编码）；后端通过 `node_links` 维护节点级双向关联，并在 `mv`/重命名/跨空间迁移时自动重写受影响的入链与跨目录相对出链（不修改上游文档 `updated_at`）。
- `assets/` 子目录归档约定：`blogus-cli put <imgFile> --in <dir>`、`blogus-cli publish` 与网页端目录上传图片时均会自动将图片归入对应目录的 `assets/` 子目录下（正常显示可浏览，避免图片直接平铺在正文同级目录）。
- 历史数据幂等迁移：`pnpm --filter @blogus/server migrate-spaces`（支持 `-- --dry-run`）；确认迁移无误后可用 `server/src/scripts/drop-legacy-post-tables.sql` 清理旧表。
- `blogus-cli` 提供面向 Agent 的类文件系统命令集：`space ls/create/set/rm`、`ls`、`tree`（默认去重折叠叶子省上下文，`--full` 展开）、`search`（别名 `find`，跨可读空间搜路径/标题/标签/正文或列出最近修改）、`stat`、`cat`、`mkdir`、`write`（`-f` 自动识别顶部 YAML Frontmatter）、`put`（支持 `-c/--compress` WebP 压缩与 `--overwrite` 原地替换已有资产文件并保留节点路径与 ID）、`asset ls/put/prune`（管理不占目录树的空间图片库、SHA-256 去重与孤儿图片清理）、`publish`（一键拓扑打包发布本地 Markdown + 配图 + 配套 HTML 演示页并维护 `.blogus-publish.json` 增量更新）、`get`、`mv`、`rm`、`links`（支持 `--check` 断链巡检，全部命令均支持 `--json`，只读路径参数支持直接传入完整网页 URL 或 `/n/:nodeId` 短链）。
- 导航与入口约束：顶栏 `Navigation.tsx` 仅保留访客导航（文章 `/posts`、时间线 `/timeline`、笔记 `/notes`），不放「知识库」与「管理」；「管理」入口放页脚 `Footer.tsx` 指向 `/admin`，登录后直接展示知识库名录视图，不向访客暴露公开知识库总览页（`/spaces` 重定向至 `/admin`）。架构细节见 [docs/document-spaces.md](./docs/document-spaces.md)。

## Commit Message Convention

- 所有新 commit message 用中文书写，body 至少五行：说明改了什么、为什么改、如何验证。
- 标题行使用 `type(scope): summary` 格式（例如 `fix(super-agent): ...`）。
- 只允许改写尚未推送到远端的 commit。
- 禁止 force-push，禁止改写远端已存在的 commit；新的本地工作必须在其之上叠加。
- 判断"未推送"必须以远端真实 tip 为准（例如 `git ls-remote`），不能依赖可能过期的 `origin/<branch>` 引用。

## 发版流程

- push `main` 不触发部署，只有打 `v*.*.*` tag 才自动部署
- 推荐发版：`make release-patch`（自动递增 patch 并推送 tag）；或 `make release VERSION=v0.3.12` 指定版本
- `make release-next` 可预览下一 patch 版本号，不执行发布
- 底层等价于：`git push origin main && git tag v<版本号> && git push origin v<版本号>`
- 服务器 webhook 在 9000 端口，由 pm2 管理（`blogus-webhook`）
- 部署日志在服务器 `~/projects/blogus/deploy.log`
- webhook 部署失败时，SSH 到服务器补跑：`make deploy TAG=v<版本号>`（等价于 `bash scripts/deploy.sh`）
- 日常发版优先用 tag 触发 webhook，仅在自动部署失败时手动补跑
