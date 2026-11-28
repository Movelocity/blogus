# Blogus

Blogus 是一个自托管 Node.js 博客系统，基于 React、Vite、Fastify、PostgreSQL、Drizzle ORM，并提供面向 Agent/开发者的命令行接口。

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
scripts/      部署相关脚本
```

## 功能清单

### Web

| 页面 | 说明 |
| --- | --- |
| `/` | 已发布文章列表，包含摘要、封面和标签 |
| `/posts` | 全部文章归档，含发布时间和阅读时长 |
| `/timeline` | 按日期浏览公开文章 |
| `/posts/:slug` | 文章详情，可通过 slug 直接访问，支持一键复制 Markdown 原文 |
| `/notes` | 按日锚定的轻量笔记：公开页 + 登录管理（编辑器/归档/标签/日历筛选/搜索） |
| `/admin` | 登录后管理文章：创建、编辑、预览、发布、撤回、删除 |
| `/login` | 邮箱密码登录 |
| `/tools/image-editor` | 浏览器本地图片编辑器；图片不会上传服务器 |
| `/tools/rich-editor` | Lexical 富文本编辑器 POC；无需登录，草稿存浏览器 localStorage，登录后可上传图片/附件 |
| `/tools/text-cards` | 登录专属卡片笔记（无限画布）；数据存 PostgreSQL，支持多工作区、语法高亮与 v1 JSON 备份 |

### CLI

| 命令 | 说明 |
| --- | --- |
| `blogus-cli login` | 无参时走浏览器登录（推荐）；`-e/-p` 密码登录、`-t` 保存已有 token 为备选 |
| `blogus-cli register` | 注册用户；首个用户成为管理员，后续需邀请码 |
| `blogus-cli logout` | 吊销会话并清理本地 token |
| `blogus-cli whoami` | 查看当前登录用户 |
| `blogus-cli invite list/create/disable` | 管理邀请码 |
| `blogus-cli post list/create/edit/publish` | 管理文章 |
| `blogus-cli upload <path>` | 上传文件并打印 URL |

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
| `GET /api/posts` | 文章列表；`visibility=all` 需登录；`fields=summary` 不返回正文（管理端列表与首页使用） |
| `GET /api/posts/:slug` | 文章详情 |
| `POST /api/posts` | 创建文章 |
| `PATCH /api/posts/:id` | 更新文章 |
| `DELETE /api/posts/:id` | 删除文章 |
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
