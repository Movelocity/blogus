# 开发指南

## Make 命令

```bash
make help            # 查看所有可用命令
make install         # 安装依赖
make dev             # 启动前端 + 后端
make dev-client      # 仅启动 Vite
make dev-server      # 仅启动 Fastify
make build           # 构建所有包
make start           # 启动生产服务（需先 build）
make typecheck       # 类型检查
make install-cli     # 构建并全局安装 blogus-cli，同时挂载 ~/.agents/skills/blogus 软链
make install-skill   # 仅挂载/刷新 skills/blogus 到全局 Agent 技能目录
make reset-password  # 交互式重置账号密码（列账号 → 选账号 → 输入新密码）
make services-up     # 启动 PostgreSQL、MinIO
make services-down   # 停止容器
make services-logs   # 查看容器日志
```

## 账号密码重置

没有找回密码页面，也不提供远程重置接口；管理员在**服务器本机**（能连到 `DATABASE_URL` 的环境）执行：

```bash
make reset-password
```

流程：列出数据库里的全部账号（序号、邮箱、角色）→ 输入账号序号或完整邮箱 → 输入新密码两次（显示为 *，不显示明文，按回车确认）→ 写库并注销该账号所有登录会话。无需重启服务。

- 指定账号可加 `RESET_EMAIL`，密码仍需交互输入：`RESET_EMAIL=admin@example.com make reset-password`
- 只改库，不发邮件；密码长度 8-256，与服务端注册规则一致
- 数据库地址取自 `.env` 的 `DATABASE_URL`（脚本用 `tsx --env-file` 加载），连接远程库时同样适用

## CLI 开发工作流

构建并安装 `blogus-cli` 到全局，之后直接使用（面向开发者与 Coding Agent 的类文件系统命令集，所有查询与写操作均支持 `--json`）：

```bash
make install-cli

blogus-cli remote                                                    # 查看当前及已保存的远端环境（默认含 local）
blogus-cli remote use local                                          # 切换到本地 127.0.0.1:3009（各环境登录态独立保存，随时 use prod 切回线上）
blogus-cli -R local space ls                                         # 或不改默认环境，单条命令用 -R / --remote 临时访问指定环境
blogus-cli login                                                     # 无参：浏览器/设备码登录
blogus-cli space ls                                                  # 列出可访问的文档空间
blogus-cli space create eng -n "研发文档" -v private                 # 创建私有空间
blogus-cli space set eng -v public                                   # 切换空间公开/私有权限

blogus-cli ls /                                                      # 根目录列出空间
blogus-cli tree /blog                                                # 紧凑树形查看空间目录（自动折叠纯叶子、去重父标题；--full 展开）
blogus-cli search 部署 -p /blog                                      # 跨可读空间按关键词/标签检索文档（无关键词时列出最近更新）
blogus-cli stat /blog/hello                                          # 查看节点元信息（所有只读命令均支持直接传网页 URL 或 /n/:id 短链）
blogus-cli mkdir -p /eng/backend/api                                 # 创建目录节点
blogus-cli write /eng/backend/api/auth.md -f ./auth.md -t "鉴权设计" -p
blogus-cli cat /eng/backend/api/auth.md --frontmatter                # 读取文档 Markdown 原文（含 YAML Frontmatter，可直接喂回 write -f）
blogus-cli put ./arch.png /eng/backend/api/arch.png -p -c            # 上传文件并挂载到空间目录（-c 自动转 WebP 压缩；--overwrite 原地覆盖）
blogus-cli asset put ./a.jpg ./b.png -s /blog                        # 批量压缩上传至空间图片库（不占左侧目录树，同空间 SHA-256 去重）
blogus-cli asset prune /blog --dry-run                               # 巡检（去掉 --dry-run 则清理）无文档引用的孤儿库图片
blogus-cli publish ./post.md --in /blog/1qcba5                       # 一键打包发布文章 + 本地配图 + 配套独立 HTML 演示页（后续重跑自动增量覆盖）
blogus-cli get /eng/backend/api/arch.png ./downloaded.png            # 下载文档或受控资产到本地
blogus-cli mv /eng/backend/api/auth.md /blog/auth.md                 # 重命名、调层级或跨空间移动
blogus-cli rm /eng/backend -r                                        # 递归删除节点及其子树

blogus-cli register -e admin@example.com -p blogus-dev-password
blogus-cli invite create -c team-code
blogus-cli register -e writer@example.com -p blogus-dev-password -i team-code
```

## 文档空间数据迁移

若从早期 `posts` / `folders` 表升级，可执行幂等迁移脚本将历史数据迁入默认公开空间 `/blog`：

```bash
pnpm --filter @blogus/server migrate-spaces -- --dry-run   # 仅预览待迁移数量，不写库
pnpm --filter @blogus/server migrate-spaces                # 幂等建新表并迁移
```

确认线上数据验收无误并做好数据库备份（`pg_dump`）后，可手动执行 `server/src/scripts/drop-legacy-post-tables.sql` 清理废弃旧表。详情见 [docs/document-spaces.md](docs/document-spaces.md)。

修改 CLI 源码后重新执行 `make install-cli` 即可更新。

浏览器登录联调：先 `make dev` 起 server/client，再跑 `blogus-cli login`（无参）。本地回调服务只监听 `127.0.0.1` 的随机端口（`redirect=http://127.0.0.1:<port>/callback`）；授权页的前端地址取 `~/.blogus-cli/config.json` 的 `webBaseUrl`，未配置时由 `apiBaseUrl` 推导（开发默认 API `3009` → Vite `5177`），端口对不上时在 config.json 里显式加 `"webBaseUrl": "http://127.0.0.1:5177"`。备选方式：`blogus-cli login -e/-p`、`blogus-cli login -t <token>`。

## 局域网访问

`make dev` 启动后，Vite 会监听 `0.0.0.0:5177`，终端里除 `Local` 外还会显示 `Network` 地址（如 `http://192.168.x.x:5177`）。同一局域网内的手机或其它设备可直接用该地址访问；API 请求仍经 Vite 代理到本机后端，无需额外暴露 `3009` 端口。

开发模式下 CORS 会回显实际请求来源，因此无论用 `127.0.0.1` 还是局域网 IP 打开前端都能正常登录。

## 端口和依赖服务

| 项目 | 默认值 | 说明 |
| --- | --- | --- |
| Web 开发服务 | `http://127.0.0.1:5177` | Vite dev server；`/api` 代理到 API 服务；启动时会同时输出局域网地址（`Network`） |
| API 服务 | `http://127.0.0.1:3009` | Fastify；由 `HOST`、`PORT` 配置；开发模式下仅本机访问即可（浏览器经 Vite 代理） |
| PostgreSQL | `localhost:5633` | Docker Compose 暴露；`DATABASE_URL` 默认连接这里 |
| MinIO API | `localhost:9010` | 可选；仅 `STORAGE_DRIVER=minio` 且启用 `minio` profile 时使用 |
| MinIO Console | `localhost:9011` | 可选管理控制台 |

## 环境变量

关键环境变量记录在 `.env.example`：

- `HOST`、`PORT`、`CLIENT_ORIGIN`：API 监听地址和 CORS 来源。
- `SERVE_CLIENT`：设为 `true` 时后端托管 `client/dist/`，生产单进程部署用。
- `DATABASE_URL`：后端数据库连接地址。
- `JWT_SECRET`、`JWT_EXPIRY`、`JWT_REFRESH_EXPIRY`：JWT 和 cookie 会话配置。
- `BLOGUS_DEFAULT_INVITE_CODE`：默认测试邀请码；非生产环境不配置时默认使用 `blogus-dev-invite`，生产环境仅显式配置时生效。
- `BLOGUS_ENABLE_DEV_LOGIN`：开发便捷登录开关；生产环境强制关闭。
- `STORAGE_DRIVER`：上传存储后端，支持 `local` 和 `minio`。
- `UPLOAD_DIR`、`UPLOAD_PUBLIC_PATH`：本地上传目录和公开访问路径。
- `MINIO_*`：MinIO/S3 兼容存储配置，仅 MinIO 模式使用。
- `UPLOAD_MAX_SIZE_MB`、`UPLOAD_CHUNK_SIZE_MB`：上传大小和分片配置。
- `BLOGUS_DATA_DIR`：Docker Compose 服务数据目录。

## 配置说明

- API 服务通过 `DATABASE_URL` 连接 PostgreSQL。
- 开发默认使用 `localhost:5633` 上的 PostgreSQL，以及 `UPLOAD_DIR` 指向的本地磁盘上传目录。
- MinIO 是可选存储后端。需要 S3 兼容存储时，设置 `STORAGE_DRIVER=minio`，并启动 Docker Compose 的 `minio` profile，例如 `docker-compose --profile minio up -d`。
- Docker Compose 使用 `pull_policy: never` 复用本地镜像；只有在明确拉取过镜像后，才建议修改镜像标签。
- 服务数据默认保存在 `BLOGUS_DATA_DIR` 指向的目录，默认值为 `./.data`。可以在 `.env` 中改到其它位置，例如 `BLOGUS_DATA_DIR=/Volumes/dev/blogus-data`。
- 上传文件默认保存在本地目录；空间资产统一存放于 `spaces/` 对象前缀下，本地模式禁止绕过鉴权走静态直链，统一通过 `/api/assets/:id/raw` 校验空间权限后流式读取。也可以切换到 MinIO 的 `vault-files` bucket，通过 S3 兼容 API 存储。
- 管理端/浏览器鉴权使用 access token cookie 和 refresh token cookie；`/api/auth/refresh` 会验证并轮换 refresh token。
- API 启动时会确保 `users`、`invite_codes`、`auth_sessions`、`spaces`、`space_nodes`、`documents`、`assets`、`document_assets`、`document_date_events`、`notes`、`text_card_workspaces`、`text_card_panes` 表存在。首个注册用户会成为管理员；后续用户需要使用有效邀请码注册。管理员可以创建和停用可多次使用的邀请码。
- CLI token 默认保存在 `~/.blogus-cli/config.json`。
- 生产环境必须显式设置安全的 `JWT_SECRET`；默认 `dev-secret` 会导致服务启动失败。

## 自动发版

打 tag 自动部署到生产，push main 不触发：

```bash
make release-patch              # v0.3.11 -> v0.3.12，推送 main + tag
make release VERSION=v1.0.0     # 指定版本
make release-next               # 仅预览下一 patch 版本号
```

流程：GitHub webhook → 服务器验签 → `deploy.sh v1.0.0` → checkout tag → build → pm2 restart。

服务器端：
- `scripts/webhook-server.py`：由 pm2 管理（`blogus-webhook`），监听 9000 端口
- `scripts/deploy.sh`：带 flock 防并发，日志写入 `deploy.log`；install 失败自动重试一次，禁用 pnpm 升级提示（防无 TTY 下 update-notifier 致退出码异常）
- GitHub Webhook Secret 存在服务器 wrapper 脚本中，不入库

webhook 自动部署失败时，SSH 到服务器补跑：

```bash
cd ~/projects/blogus
make deploy TAG=v0.3.12
```

## 质量门禁---

每个阶段完成前必须至少通过：

```bash
pnpm typecheck
```

阶段 5 起发布准备还要求：

```bash
pnpm build
```

服务端核心路由（鉴权、空间/节点/文档/受控资产/FS、笔记、卡片笔记）有 `pnpm --filter @blogus/server test` 覆盖。

图片编辑器开发时直接访问 `http://127.0.0.1:5177/tools/image-editor`。该页面为独立懒加载 chunk，构建后应检查 `client/dist/assets/ImageEditorPage-*.js` 未合并进首屏入口包。

富文本编辑器开发时访问 `http://127.0.0.1:5177/tools/rich-editor`（无需登录）。构建后应有独立 `RichEditorPage-*.js` chunk。POC 边界：localStorage 草稿、JSON 导入导出、登录后上传；无服务端文档 API。

卡片笔记开发时访问 `http://127.0.0.1:5177/tools/text-cards`（需先登录；访客会重定向到 `/login?redirect=/tools/text-cards`）。构建后应有独立 `TextCardsPage-*.js` chunk。画布支持拖拽、resize、最小化/最大化、语法高亮预览与 v1 JSON 备份。

## 生产部署

最简部署只需后端进程，无需 nginx：

```bash
cp .env.example .env
# 编辑 .env，至少设置 NODE_ENV=production、JWT_SECRET=<随机密钥>、DATABASE_URL

make build        # 构建前端 + 后端
make start        # 启动生产服务

# 或一步到位
make serve
```

`SERVE_CLIENT=true` 时 Fastify 同时提供 API 和前端静态文件（含 SPA fallback），单端口 `:3009` 搞定。

必须替换的生产配置：
- `JWT_SECRET`：随机密钥，禁止使用 `dev-secret`（生产环境启动会失败）。
- `NODE_ENV=production`：关闭 dev-login 等开发功能。
- `BLOGUS_ENABLE_DEV_LOGIN`：生产环境不设置时自动关闭。
- `CLIENT_ORIGIN`：如使用外部反代且前后端不同源，需设置为前端实际域名。

可选进程管理：PM2 (`ecosystem.config.cjs`) 或 systemd (`blogus.service`)，详见 [docs/deployment.md](docs/deployment.md)。

## 非生产能力

以下能力只适合开发或脚手架阶段，不能直接用于生产：

- `POST /api/auth/dev-login` 允许任意邮箱生成 token。
- `JWT_SECRET=dev-secret`、非生产默认测试邀请码、MinIO 默认账号密码等默认值必须替换。
- Markdown 由前端 React 组件安全渲染，不直接执行文章中的 HTML；当前覆盖常见标题、段落、列表、引用、代码、链接和图片语法。
- 上传接口已有鉴权和大小限制，但文件类型策略仍需在后续阶段继续加固。
- Docker Compose 配置 `pull_policy: never`，依赖本机已有镜像；镜像拉取和构建需人工确认。

## 开发规划

开发阶段和验收检查点记录在 [docs/development-checkpoints.md](docs/development-checkpoints.md)。
