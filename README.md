# Blogus

Blogus 是一个自托管 Node.js 博客与知识库系统，基于 React、Vite、Fastify、PostgreSQL、Drizzle ORM，按文档空间组织结构化内容与资产，并提供类文件系统视角的命令行接口（`blogus-cli`）方便开发者与 Agent 协作。架构设计见 [docs/document-spaces.md](docs/document-spaces.md)。

## 快速上手

前置要求：Node.js 22+、pnpm 9.15.4、Docker / Docker Compose（用于 PostgreSQL）。

```bash
pnpm install
cp .env.example .env
make services-up   # 启动 PostgreSQL
pnpm dev           # 同时启动前端和后端
```

前端运行在 `http://127.0.0.1:5177`（终端也会显示局域网 `Network` 地址），API 服务在 `http://127.0.0.1:3009`。

首次注册的用户自动成为管理员，后续注册需要邀请码。

## 生产部署

```bash
cp .env.example .env
# 编辑 .env，至少设置 NODE_ENV=production、JWT_SECRET=<随机密钥>、DATABASE_URL

make build        # 构建前端 + 后端
make start        # 启动生产服务
```

`SERVE_CLIENT=true` 时后端直接托管 `client/dist/`，无需 nginx 反代。访问 `http://<host>:3009` 即可使用完整博客。

更多部署选项（PM2、systemd、反向代理）见 [docs/deployment.md](docs/deployment.md)。

忘记密码时在服务器仓库执行 `make reset-password`：交互式选择账号、设置新密码，并自动注销该账号已有登录会话。

## 自动发版（CI/CD）

Push `main` 不触发部署。打 tag 后自动部署到生产：

```bash
make release-patch              # 自动递增 patch 并发布
make release VERSION=v1.0.0     # 或指定版本
```

GitHub webhook → 服务器验证签名 → checkout tag → build → pm2 restart。

服务器端脚本在 `scripts/`：

| 文件 | 说明 |
| --- | --- |
| `webhook-server.py` | 监听 GitHub push 事件，匹配 `v*.*.*` tag 后触发部署 |
| `deploy.sh` | 拉取指定 tag、构建、重启 pm2 |

webhook 由 pm2 管理（`blogus-webhook`），部署日志写入 `deploy.log`。

## 项目结构

```text
client/       React + Vite 单页应用
client/cli/   blogus-cli 命令行工具
server/       Fastify API 服务
shared/       前后端共享 TypeScript 类型
skills/       Agent 协作技能唯一真源（`make install-cli` 自动软链至 `~/.agents/skills/blogus`）
scripts/      部署相关脚本
```

## 功能清单

### Web

| 页面 | 说明 |
| --- | --- |
| `/` | 首页展示页 |
| `/spaces/:spaceSlug/*` | 飞书式文档空间工作台：左侧树形目录（文档可挂子文档/图片/文件）、Markdown 与 Lexical 富文本双视图编辑、站内双向关联面板 |
| `/n/:nodeId` | 空间节点永久短链：无论节点如何重命名、移动或跨空间迁移，自动重定向至最新路径 |
| `/posts` | 跨公开空间的全部文章归档与检索索引 |
| `/timeline` | 跨公开空间的按日期浏览日历视图 |
| `/notes` | 按日锚定的轻量笔记：公开页 + 登录管理（编辑器/归档/标签/日历筛选/搜索） |
| `/admin` | 登录后进入知识库管理中心（从页脚进入）：卡片式浏览/新建空间、切换公开/私有权限并进入工作台 |
| `/login` | 邮箱密码登录 |
| `/tools/image-editor` | 浏览器本地图片编辑器；图片不会上传服务器 |
| `/tools/rich-editor` | Lexical 富文本编辑器 POC；无需登录，草稿存浏览器 localStorage，登录后可上传图片/附件 |
| `/tools/text-cards` | 登录专属卡片笔记（无限画布）；数据存 PostgreSQL，支持多工作区、语法高亮与 v1 JSON 备份 |

Markdown 正文支持 ` ```svg ... ``` ` 代码块直接内联渲染为矢量插图并居中显示：合法 SVG 会跟随博客深浅主题（可用 `--foreground`、`--muted-foreground`、`--border`、`--card`、`--viz-series-1/6` 变量），普通图片同样居中；脚本、事件属性与外部引用会被清除以防 XSS。非法 SVG 仍按普通代码块展示。

### CLI

| 命令 | 说明 |
| --- | --- |
| `blogus-cli remote [ls/use/set/rm]` | 查看或切换远端环境（如 `local` / `prod`），各环境独立保存登录 token；也支持单次 `-R <remote>` 临时指定 |
| `blogus-cli login` | 无参时走设备码/浏览器登录；`-e/-p` 密码登录、`-t` 保存已有 token 为备选 |
| `blogus-cli register` | 注册用户；首个用户成为管理员，后续需邀请码 |
| `blogus-cli logout` | 吊销会话并清理本地 token |
| `blogus-cli whoami` | 查看当前登录用户 |
| `blogus-cli invite list/create/disable` | 管理邀请码 |
| `blogus-cli space ls/create/set/rm` | 管理文档空间及公开/私有权限 |
| `blogus-cli put / get / mv / rm` | 上传/覆盖/下载图片与文件（`put -c` 支持上传前自动转 WebP 压缩，传入 `--in` 的图片自动归入对应目录 `assets/` 子文件夹，可加 `--direct` 直传、`--overwrite` 原地替换资产）、移动/重命名/跨空间迁移（自动同步站内引用与内嵌图片空间归属）、递归删除 |
| `blogus-cli ls / tree / stat` | 以文件系统视角浏览空间、目录、文档与资产（`tree` 默认去重折叠叶子，传 `--full` 展开；全部路径参数支持直接传网页 URL 或 `/n/:id` 短链） |
| `blogus-cli search [query...]` | 跨可读空间检索文档标题、路径、标签、摘要与正文片段（支持 `-p /space`、`--tag`、无参/`--recent` 查看最近修改） |
| `blogus-cli publish <mdFile>` | 一键打包发布 Markdown 文章、本地相对配图（自动转 WebP 传入对应目录 `assets/` 子目录）及配套独立 HTML 演示页（自动重写页面内图床地址与 `?fullscreen=1` 链接，并通过 `.blogus-publish.json` 支持幂等增量更新） |
| `blogus-cli links <path>` | 查看文档正向引用与反向链接，或加 `--check` 巡检空间/目录下的悬空断链 |
| `blogus-cli upload <path>` | 上传文件并打印 URL（支持 `-s /<space>` 存入受控空间资产库与 `-c` WebP 压缩） |

无参 `blogus-cli login` 会打开浏览器到前端 `/cli-auth` 授权页，在 `127.0.0.1` 随机端口接收回调并把 token 写入 `~/.blogus-cli/config.json`：

```bash
blogus-cli login
```

前端地址取配置里的 `webBaseUrl`，未配置时按 `apiBaseUrl` 推导（开发默认 3009 → 5177）；备选方式：`blogus-cli login -e you@example.com -p ...` 或 `blogus-cli login -t <token>`。

### API

| 路由 | 说明 |
| --- | --- |
| `GET /api/health` | 存活检测 |
| `POST /api/auth/login` | 登录，签发 access/refresh token |
| `POST /api/auth/register` | 注册，首个用户成为管理员 |
| `GET /api/auth/whoami` | 当前用户信息 |
| `POST /api/auth/refresh` | 刷新 token |
| `POST /api/auth/logout` | 登出 |
| `GET/POST /api/auth/invites` | 邀请码管理 |
| `GET/POST/PATCH/DELETE /api/spaces` | 文档空间管理、`/:slug/tree` 目录树与 `/:slug/resolve` 路径解析 |
| `POST/PATCH/DELETE /api/nodes` | 空间节点增删改、拖拽重排、迁移自动修链、`/:id/locate` 节点路径定位与 `/:id/raw` 节点级稳定资产直链 |
| `GET/PATCH /api/documents/:id` | 文档读写、Markdown / Lexical 富文本双视图、双向链接关联与资产引用自动同步 |
| `POST/GET/DELETE /api/assets` | 空间图片/文件上传（同空间库资产 SHA-256 去重与宽高提取）与 `/:id/raw` 权限受控读取 |
| `GET/POST/PUT/DELETE /api/fs/*` | 类文件系统路径接口（`ls/tree/search/stat/read/raw/assets/links/mkdir/write/put/move/rm`） |
| `GET /api/public/documents` | 跨公开空间聚合公开文档索引 |
| `GET /api/public/calendar` | 跨公开空间聚合日历索引 |
| `POST /api/upload` | 上传文件 |
| `GET /api/notes` | 笔记列表；`visibility=all|archived` 需登录，支持 `date`/`tag`/`isPublic` 过滤与分页 |
| `GET /api/notes/:id` | 笔记详情（公开或本人） |
| `POST /api/notes` | 创建笔记 |
| `PATCH /api/notes/:id` | 更新笔记（本人） |
| `PUT /api/notes/:id/archive` | 归档 / 取消归档（本人） |
| `DELETE /api/notes/:id` | 删除笔记（本人） |
| `GET /api/notes/calendar` | 按年月返回每天笔记密度（登录含本人私有，匿名仅公开） |
| `GET /api/notes/search` | 搜索笔记内容与标签（登录含本人私有/归档，匿名仅公开未归档） |

## 开发文档

本地开发、配置说明、CLI 开发工作流等详见 [DEV.md](DEV.md)。
