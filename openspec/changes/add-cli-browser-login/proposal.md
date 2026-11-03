# Proposal: add-cli-browser-login

## Why

`blogus-cli` 目前只有两种认证方式（`client/cli/src/commands/auth.ts:64-87`）：

- `login -e/-p`：密码以命令行参数或环境变量传递，会出现在 shell history、进程列表（`ps`）中；
- `login -t`：用户必须先用别的方式（浏览器 DevTools 等）手工拿到 access token。

两者都要求密码或 token 在终端侧暴露。本 change 引入**浏览器登录（本地回调 + PKCE）**：CLI 不接触密码，浏览器里已登录的会话承担身份认证，凭 code_verifier 换取与现有登录完全相同的 token，写入 `~/.blogus-cli/config.json`。

## What Changes

- 后端（`server/src/routes/auth.ts`，挂载于既有 `/api/auth` 前缀）新增两个接口：
  - `POST /api/auth/cli/authorize`：需当前会话鉴权；入参 `state` + `challenge`；生成一次性 code（60 秒有效、只能用一次、与 state 和 challenge 绑定）。
  - `POST /api/auth/cli/token`：公开接口；入参 `code` + `code_verifier`；校验 PKCE（`base64url(sha256(verifier)) === challenge`）与 code 未使用未过期后，复用 `createAuthenticatedSession` 签发与现有登录相同的 access/refresh token。
- 前端新增路由 `/cli-auth`（`client/src/main.tsx` 注册，React lazy 独立 chunk）：
  - 未登录 → 跳转 `/login?redirect=<原始 cli-auth URL>`；
  - 已登录 → 确认页（说明要授权 CLI 访问），确认后调用 authorize，拿到 code 后跳转到 `redirect?code=...&state=...`。
- CLI `blogus-cli login` 增加**无参分支**（不带 `-e/-p/-t`）：启动 127.0.0.1 随机端口本地 HTTP 服务 → PKCE → 打开浏览器 → 收 `/callback` → 换 token → 写配置 → 关闭。
- 文档：`README.md`、`DEV.md`、`AGENTS.md` 的 CLI 段补充 `blogus-cli login` 浏览器登录说明。

## 协议设计（权威，实现按此执行）

### 0. 总览

```text
blogus-cli login（无 -e/-p/-t）
  │ 1. 监听 127.0.0.1:<随机端口>（仅 127.0.0.1，绝不 0.0.0.0）
  │ 2. 生成 state（32 字节随机）、code_verifier（43-128 字符）
  │    challenge = base64url(sha256(code_verifier))   ← PKCE S256
  │ 3. 打开浏览器 → 前端 /cli-auth?state=...&challenge=...&redirect=http://127.0.0.1:<port>/callback
  ▼
前端 /cli-auth
  │ 4a. 未登录 → 跳 /login?redirect=<完整 cli-auth URL>（登录后原路返回）
  │ 4b. 已登录 → 确认页 → POST /api/auth/cli/authorize（会话鉴权 + state + challenge）
  │     后端生成一次性 code（60s、单次、绑定 state+challenge）返回
  │ 5. 浏览器跳转 redirect?code=...&state=...
  ▼
CLI 本地服务 /callback
  │ 6. 校验 state 与本机持有的 state 一致
  │ 7. POST /api/auth/cli/token { code, code_verifier }
  │    后端校验 PKCE + code 未使用未过期 → 签发 access/refresh token
  │ 8. 写入 ~/.blogus-cli/config.json，打印当前身份
  │ 9. 处理完一次回调立即关闭服务；总超时 120 秒，超时退出码 1
```

### 1. CLI 侧：启动与参数

- `blogus-cli login` 不带 `-e/-p/-t` 时进入浏览器登录分支；带任一参数维持现有行为（`-t` 存 token、`-e/-p` 密码登录），完全向后兼容。
- 本地服务：

```text
host = "127.0.0.1"          // 硬编码，禁止 0.0.0.0 / 监听所有网卡
port = 随机可用端口（listen(0) 后取实际端口）
redirect_uri = `http://127.0.0.1:${port}/callback`
```

- 打开浏览器用系统命令：macOS `open <url>`，Linux `xdg-open <url>`；命令失败或超时（约 2-3 秒）时，在终端打印完整 URL，提示用户手动打开，流程继续等待回调。

### 2. CLI 侧：PKCE 材料生成

- `state`：`crypto.randomBytes(32)` → base64url 字符串（43 字符）。
- `code_verifier`：`crypto.randomBytes(64)` → base64url（86 字符，落在 RFC 7636 要求的 43-128 字符区间内）。
- `challenge = base64url(sha256(code_verifier))`，即 PKCE `S256` 方法；CLI 只发 challenge，verifier 全程不出本机。
- 三者在进程内存中保存，不落盘、不打印（state 可打印用于排错，verifier 和后续 code 禁止打印）。

### 3. 浏览器入口 URL

```text
${frontendBaseUrl}/cli-auth?state=<state>&challenge=<challenge>&redirect=http://127.0.0.1:<port>/callback
```

### 4. 前端 `/cli-auth` 页面

- 解析 query：`state`、`challenge`、`redirect`；三者任一缺失 → 展示错误，不发起授权。
- **校验 `redirect`**：必须匹配 `http://127.0.0.1:<port>/<可选 path>`（协议 http、host 严格为 `127.0.0.1`、端口为 1-65535 的数字；拒绝 `0.0.0.0`、localhost 别名以外的主机名、https、以及其他 IP/域名）。不匹配 → 展示错误，不发起授权。
- 未登录（`refreshSession()` / `whoami()` 失败）→ 跳转 `/login?redirect=<编码后的完整 cli-auth URL>`，登录成功后回到本页。
- 已登录 → 确认页：展示「将授权 blogus-cli 以 <当前用户邮箱> 的身份访问你的账号」及取消按钮；**不自动授权**，必须用户点击确认。
- 确认后：`POST /api/auth/cli/authorize`，body `{ state, challenge }`，携带当前会话鉴权（与现有前端 `request()` 相同的 cookie/Bearer 机制）。后端返回 `{ code }`。
- 拿到 code 后浏览器跳转（`window.location` 导航，行为等价 302）：

```text
<redirect>?code=<code>&state=<state>
```

### 5. 后端 `POST /api/auth/cli/authorize`

- 鉴权：复用现有 `app.authenticate`（与 `/api/auth/whoami` 等同级别）；未登录 401。
- 入参（zod）：`state`（base64url，约 43 字符）、`challenge`（base64url 43 字符，即 S256 摘要）。
- 行为：生成一次性 `code`（`crypto.randomBytes(32)` → base64url），存入**进程内存 store**（`Map<code, { state, challenge, userId, expiresAt, usedAt }>`）：
  - 有效期 **60 秒**，过期即失效（惰性清理 + 定期清扫均可）；
  - **只能使用一次**，兑换成功或失败都标记 used（防重放）；
  - 与本次请求的 `state`、`challenge`、当前 `userId` 绑定。
- 返回 `{ code }`。**code 不进 URL 日志以外的任何日志**（URL 中的 code 属于回调一次性传输，见 §7）。
- 多进程部署 caveat：store 为进程内内存，要求单进程或粘性路由；当前 Blogus 为 pm2 单实例，满足条件（见 Out of Scope）。

### 6. 后端 `POST /api/auth/cli/token`

- 公开接口（CLI 此时无会话）。
- 入参：`code`、`code_verifier`。
- 校验顺序：
  1. code 存在、未过期、未使用，否则 400/401（统一返回 `invalid_code`，不区分过期/不存在，防探测）；
  2. `base64url(sha256(code_verifier)) === record.challenge`，不一致返回 `invalid_pkce`；
  3. 标记 code 已使用（无论后续成败，先占用再兑换，单次语义）。
- 通过后以 `record.userId` 查用户，**复用 `createAuthenticatedSession(app, repository, user)`**（`server/src/routes/auth.ts:93-116`）：创建 DB session + `createAuthTokens` 签发与现有登录完全相同的 access/refresh token（不设置 cookie，只在 JSON body 返回）。
- 返回 `{ user, accessToken, refreshToken }`，与 `POST /api/auth/login` 响应结构一致。
- 响应与请求**绝不写入 token/code/verifier 明文日志**。

### 7. CLI 本地服务：回调与收尾

- 仅实现 `GET /callback`：
  1. 解析 `code`、`state` 查询参数；缺失 → 返回 400 简易 HTML。
  2. `state` 必须与本机启动时生成的 state **常量时间比较**一致；不一致 → 403，且不发起 token 交换。
  3. 调 `POST /api/auth/cli/token { code, code_verifier }`。
  4. 成功：`writeConfig({ ...config, token: accessToken, refreshToken: refreshToken })`（`client/cli/src/lib/config.ts`），终端打印 `Logged in as <email> (<role>)`（对齐现有登录成功输出），回调响应返回简短成功页（「可以关闭本窗口」）。
  5. 失败：打印错误（不含 code/verifier），退出码 1。
- **处理完一次回调立即 `server.close()`**，不接受第二次请求。
- 总超时 **120 秒**：从启动本地服务计时，到时未收到有效回调 → 关闭服务、打印提示与 URL、**退出码 1**。
- 日志红线：token、refresh token、code、code_verifier 一律不打印、不写文件（token 仅写入 `~/.blogus-cli/config.json`，该文件沿用现有权限语义）。

### 8. 安全边界（验收红线）

| # | 约束 |
|---|------|
| 1 | 本地服务只监听 `127.0.0.1`，禁止 `0.0.0.0` |
| 2 | `redirect` 只允许 `http://127.0.0.1:*`；前端与后端都拒绝其他形态 |
| 3 | `state` 必须匹配（CLI 回调校验；authorize 时 code 与 state 绑定） |
| 4 | code 一次性 + 60 秒过期，兑换即作废 |
| 5 | PKCE S256：verifier 不出 CLI，challenge 不可逆 |
| 6 | token/code/verifier 不进 URL 之外的任何日志；token 不进 URL |
| 7 | 前端确认页需用户主动点击，不自动授权 |

## Capabilities

### New Capabilities

- `cli-browser-login`：浏览器授权页、本地回调服务、PKCE 换 token、安全边界与文档。

### Modified Capabilities

- `blogus-auth`（如既有 spec 存在则补 delta；否则并入 `cli-browser-login`）：`/api/auth/cli/authorize` 与 `/api/auth/cli/token` 两个新端点及其错误语义。

## Architecture Impact

```text
blogus-cli login（无参）
  ├─ 127.0.0.1:<random> 本地回调服务（120s 超时、单次回调即关）
  ├─ PKCE: state / code_verifier / challenge(S256)
  └─ 系统 open/xdg-open → 前端 /cli-auth
                              │ 未登录 → /login?redirect=…
                              │ 已登录 → 确认页
                              ▼
                    POST /api/auth/cli/authorize（会话鉴权）
                              │ 内存 code store（60s、单次、绑定 state+challenge）
                              ▼
                    浏览器 → http://127.0.0.1:<port>/callback?code&state
                              ▼
                    POST /api/auth/cli/token（公开，校验 PKCE）
                              ▼
                    createAuthenticatedSession → access/refresh token
                              ▼
                    ~/.blogus-cli/config.json
```

## Impact

| 范围 | 内容 |
|------|------|
| `server/src/routes/auth.ts` | 新增 `POST /cli/authorize`、`POST /cli/token`；进程内 code store（60s TTL、单次、绑定 state+challenge） |
| `server/src/routes/auth.test.ts` | authorize 鉴权、code 过期/重放、PKCE 失败、token 与 login 同构 |
| `server/src/schema/`（或 auth.ts 内 zod） | authorize/token 入参校验 |
| `client/src/pages/CliAuthPage.tsx` | 新建确认页（登录门禁 + redirect 白名单校验） |
| `client/src/main.tsx` | 注册 lazy 路由 `/cli-auth`（独立 chunk，不套 `BlogLayout` 或按既有全屏惯例） |
| `client/src/lib/api.ts` | `cliAuthorize(state, challenge)` 封装 |
| `client/cli/src/commands/auth.ts` | `login` 无参分支：本地服务 + PKCE + 浏览器打开 + 换 token |
| `client/cli/src/lib/`（新文件） | 本地回调服务、PKCE 生成、系统浏览器打开（macOS/Linux 分支） |
| `README.md` / `DEV.md` / `AGENTS.md` | CLI 段：浏览器登录为推荐方式，`-e/-p`、`-t` 保留 |

## Out of Scope（本 change）

- code store 的 Redis/DB 持久化与多进程/多实例粘性路由（当前 pm2 单实例，进程内内存足够）。
- Windows（`start` 命令）支持；先 macOS + Linux，Windows 检测到平台后走「打印 URL 手动打开」兜底路径即可正常工作。
- 刷新 token 的设备管理/吊销 UI。
- 修改现有 `-e/-p`、`-t` 登录方式（保持兼容，不做 deprecation）。
- 授权范围（scope/consent 分级）；v1 为全账号授权。

## 验证方向

- 后端单测（`auth.test.ts` 扩展）：authorize 未登录 401；code 过期后 token 失败；code 二次兑换失败；verifier 与 challenge 不匹配失败；成功路径返回结构与 `/login` 一致；state 不绑定/错绑定场景。
- `pnpm typecheck` + client/server/cli build。
- 手工联调：`blogus-cli login`（无参）→ 浏览器打开确认页 → 未登录先登录再回确认页 → 确认 → CLI 收到回调写入 config → `blogus-cli whoami` 显示同一身份。
- 安全手工项：`redirect=http://evil.example` 被前端拒绝；重放同一 code 失败；120 秒不操作退出码 1；`netstat` 确认仅监听 127.0.0.1；日志无 token/code/verifier。
