# Proposal: add-cli-browser-login

## Why

`blogus-cli` 目前只有两种认证方式（`client/cli/src/commands/auth.ts:64-87`）：

- `login -e/-p`：密码以命令行参数或环境变量传递，会出现在 shell history、进程列表（`ps`）中；
- `login -t`：用户必须先用别的方式（浏览器 DevTools 等）手工拿到 access token。

两者都要求密码或 token 在终端侧暴露。本 change 引入**浏览器登录**，覆盖两类场景：

- **本地回调 + PKCE**（CLI 与浏览器同机）：CLI 不接触密码，浏览器里已登录的会话承担身份认证，凭 code_verifier 换取与现有登录完全相同的 token，写入 `~/.blogus-cli/config.json`。
- **设备码登录（跨设备）**：CLI 可能跑在远端服务器上，本机没有浏览器，用户也不在同一台机器。CLI 生成链接与 `user_code`，用户在自己的设备上打开授权，CLI 轮询拿 token。

## What Changes

- 后端（`server/src/routes/auth.ts`，挂载于既有 `/api/auth` 前缀）新增两个接口：
  - `POST /api/auth/cli/authorize`：需当前会话鉴权；入参 `state` + `challenge`；生成一次性 code（60 秒有效、只能用一次、与 state 和 challenge 绑定）。
  - `POST /api/auth/cli/token`：公开接口；入参 `code` + `code_verifier`；校验 PKCE（`base64url(sha256(verifier)) === challenge`）与 code 未使用未过期后，复用 `createAuthenticatedSession` 签发与现有登录相同的 access/refresh token。
- 后端新增**设备码**三个接口（同一进程内 session store，单进程假设）：
  - `POST /api/auth/cli/device`（公开）：创建 pending 设备会话，返回 `device_code`、`user_code`、`verification_url`、`expires_in`、`interval`。
  - `POST /api/auth/cli/device/poll`（公开）：CLI 按 `device_code` 轮询；pending / slow_down / expired_token / 签发 token / invalid_pkce。
  - `POST /api/auth/cli/device/approve`（需登录）：用户用 `user_code` 批准该会话。
- 前端新增路由 `/cli-auth`（`client/src/main.tsx` 注册，React lazy 独立 chunk），**双模式互斥**：
  - 带 `state` + `challenge`（+ `redirect`）→ 现有本地回调确认页逻辑；
  - 带 `user_code` → 「是否授权这台设备登录」确认页，确认后调 approve；
  - 参数不全或两套参数混用 → 明确错误，不发起授权。
- CLI `blogus-cli login`：
  - **无参默认走设备码流程**（打印 `verification_url` 后按 `interval` 轮询，支持 Ctrl-C）；
  - `login --local` 走现有本地回调流程（127.0.0.1 本地服务 + PKCE）；
  - `-e/-p`、`-t` 行为不变。
- 文档：`README.md`、`DEV.md`、`AGENTS.md` 的 CLI 段补充 `blogus-cli login` 浏览器登录说明（默认设备码、`--local` 降级）。

## 协议设计（权威，实现按此执行）

### 0. 总览

`blogus-cli login` 有两条浏览器授权路径（默认设备码，`--local` 本地回调）：

```text
【默认】blogus-cli login（无参，设备码 / 跨设备）
  │ 1. 可选 PKCE：生成 code_verifier → challenge = base64url(sha256(verifier))
  │ 2. POST /api/auth/cli/device { challenge? }
  │    ← { device_code, user_code, verification_url, expires_in: 600, interval: 5 }
  │ 3. 终端打印 verification_url 与 user_code，提示用户在自己设备上打开
  │ 4. 按 interval 轮询 POST /api/auth/cli/device/poll { device_code, code_verifier? }
  │    authorization_pending / slow_down / expired_token / invalid_pkce → 对应处理
  │    成功 → 写 config、打印身份；Ctrl-C 可随时退出
  ▼
用户设备浏览器 → <前端 origin>/cli-auth?user_code=<user_code>
  │ 未登录 → 跳 /login?redirect=<本页 URL>（登录后原路返回）
  │ 已登录 → 「是否授权这台设备登录」→ POST /api/auth/cli/device/approve { user_code }
  ▼
CLI poll 已批准 → 校验 PKCE（若创建时带 challenge）→ createAuthenticatedSession → token

【降级】blogus-cli login --local（本地回调，CLI 与浏览器同机）
  │ 1. 监听 127.0.0.1:<随机端口>（仅 127.0.0.1，绝不 0.0.0.0）
  │ 2. 生成 state（32 字节随机）、code_verifier（43-128 字符）
  │    challenge = base64url(sha256(code_verifier))   ← PKCE S256
  │ 3. 打开浏览器 → 前端 /cli-auth?state=...&challenge=...&redirect=http://127.0.0.1:<port>/callback
  ▼
前端 /cli-auth（state+challenge 模式）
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

- **默认值与降级关系**：
  - `blogus-cli login` 无参（且不带 `-e/-p/-t`）→ **默认设备码流程**（跨设备，不要求本机有浏览器）；
  - `blogus-cli login --local` → **本地回调流程**（原无参行为，适用于 CLI 与浏览器同机、能监听 127.0.0.1 的场景）；
  - 带 `-t` / `-e/-p`（或 `BLOGUS_PASSWORD`）→ 维持现有行为，完全向后兼容。
  - 设备码是默认：远端服务器、无本机浏览器时开箱可用；本机联调可用 `--local` 获得更短路径（不经用户手输 `user_code`）。
- **`--local` 本地服务**（仅 `--local` 分支）：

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

---

## 扩展协议：设备码登录（跨设备，权威）

> 背景：CLI 可能跑在远端服务器上，本机没有浏览器，用户也不在同一台机器。需要 CLI 生成链接、用户在自己的设备上打开授权、CLI 轮询拿 token。本节是对上述本地回调协议的扩展，不新建 change 目录。

### D0. 服务端会话模型（进程内 Map，单进程假设）

与 code store 相同：进程内 `Map`，要求单进程或粘性路由；当前 Blogus 为 pm2 单实例，满足条件。多进程持久化与本地回调 store 一并 Out of Scope。

创建 pending session 时写入：

| 字段 | 生成/取值 | 说明 |
|------|-----------|------|
| `device_code` | `randomBytes(32)` → base64url | **保密**，只回给 CLI，只出现在 CLI↔服务端请求体 |
| `user_code` | 8 位大写字母数字（如展示为 `ABCD-EFGH`） | 人读/手输用，无法单独换 token |
| `state` | `randomBytes(16)` → base64url | 会话标识（服务端内部绑定用） |
| `challenge` | 可选；CLI 生成 verifier 时带上（PKCE S256） | 创建时可无；有则 poll 必须过 PKCE |
| `createdAt` / `expiresAt` | 创建时刻 / +10 分钟 | `expires_in = 600` |
| `status` | `pending` → `approved` → 签发后删除 | 批准前置 `approved` |
| `userId` | 创建时 `null`；approve 时写入当前用户 | |
| `lastPolledAt` | 创建时为创建时刻；每次 poll 更新 | 轮询限速按**会话维度** |

### D1. `POST /api/auth/cli/device`（公开）

- 入参（zod）：`challenge`（可选，base64url，PKCE S256 摘要；CLI 生成 `code_verifier` 时传入）。
- 行为：创建上述 pending session，返回：

```json
{
  "device_code": "…",
  "user_code": "ABCDEFGH",
  "verification_url": "<前端 origin>/cli-auth?user_code=<user_code>",
  "expires_in": 600,
  "interval": 5
}
```

- `verification_url` 的 **origin 取值规则（按优先级）**：
  1. **环境变量 `BLOGUS_WEB_BASE_URL`**：若设置，去掉尾部 `/` 后作为前端 origin（开发/部署可显式指定，例如 `http://127.0.0.1:5177` 或 `https://blog.example.com`）。
  2. **否则由本次请求推导**：优先取 `Origin` 头；无 `Origin` 时用 `Host` 头构造（有反代 TLS 终结时结合 `X-Forwarded-Proto`/`Forwarded` 取 scheme，否则 `http`）。
  3. **生产 `SERVE_CLIENT=true`**：API 与前端同源单端口托管（见 `DEV.md`/`README.md`），请求的 `Host` 即前端 origin——例如请求打到 `https://blog.example.com/api/auth/cli/device`，则 origin 为 `https://blog.example.com`，`verification_url = https://blog.example.com/cli-auth?user_code=…`。此时通常**不必**再配 `BLOGUS_WEB_BASE_URL`；若已配置仍以环境变量优先。
- `device_code` 不进 URL、不进前端页面、不写访问日志。

### D2. `POST /api/auth/cli/device/poll`（公开）

- 入参：`device_code`（必填）、`code_verifier`（可选；创建时带了 `challenge` 则必须提供且校验）。
- 按会话状态与节流（**距上次轮询不足 `interval`（5 秒）**）分支，HTTP 均为 **400**（除成功 200）：

| 条件 | 响应 |
|------|------|
| 会话 pending 且未到可轮询时刻 | `400` + `slow_down`；**更新 `lastPolledAt`** |
| 会话 pending、可轮询、尚未批准 | `400` + `authorization_pending`；更新 `lastPolledAt` |
| 已过期（`now > expiresAt`） | `400` + `expired_token`；**删除会话** |
| 已批准（`status=approved`）且创建时带 `challenge` | 校验 `base64url(sha256(code_verifier)) === challenge`；失败 → `400` + `invalid_pkce`（会话保留，允许 CLI 修正后重试；**不**在此删除） |
| 已批准、PKCE 通过（或创建时无 challenge） | **复用 `createAuthenticatedSession`** 签发 token；标记/删除会话（单次语义，删除即可）；返回与 `POST /api/auth/login` **相同结构** `{ user, accessToken, refreshToken }`（不设 cookie） |
| `device_code` 不存在 | `400` + 统一错误码（如 `invalid_device_code`），不区分「从未存在」与「已删除」细节 |

- 成功签发后会话必须删除，防止同一 `device_code` 二次换 token。
- 响应与请求**绝不写入 token / device_code / code_verifier 明文日志**。

### D3. `POST /api/auth/cli/device/approve`（需登录）

- 鉴权：复用 `app.authenticate`（与 `/api/auth/whoami` 同级）；未登录 401。
- 入参：`user_code`（规范化：允许用户输入带连字符的 `ABCD-EFGH`，服务端去掉非字母数字并转大写后匹配）。
- 校验顺序：存在 → `status === pending` → 未过期；通过则：
  - 置 `status = approved`、`userId = 当前登录用户`；
  - 返回 `{ ok: true }`。
- **错误与防枚举**：`user_code` 不存在、已过期、非 pending（已批准/已使用）**统一 `404` + `invalid_user_code`**。  
  **为什么**：若区分「不存在 / 过期 / 已用」，攻击者可对穷举空间探测哪些 `user_code` 仍有效；统一 404 使响应只暴露「这个码现在不能用来批准」，不泄露会话是否存在或处于哪一生命周期（在通过校验前，失败路径不提供额外信息）。
- **只能批准自己**：`userId` 一律写入当前会话用户，不能替他人 `userId` 批准；批准接口本身不返回 `device_code`、不签发 token。
- `user_code` 无法换取 token，只用于批准；持 `user_code` 而不知 `device_code` 的攻击者无法完成 poll。

### D4. 前端 `/cli-auth` 双模式（互斥）

| 模式 | 入口参数 | 行为 |
|------|----------|------|
| 设备码批准 | 仅 `user_code`（可缺省其他） | 未登录 → `/login?redirect=<本页>`；已登录 → 展示「是否授权这台设备登录」（含 `user_code` 展示）→ 确认调 `approve` → 成功页「可在 CLI 查看结果」；取消不调接口 |
| 本地回调确认 | `state` + `challenge` + `redirect` | 保持现有确认页逻辑（redirect 白名单、authorize、跳转 callback） |

- **两种模式互斥**：同时出现 `user_code` 与 `state`/`challenge` → 明确错误，不发起任何授权请求。
- **参数不全**：`user_code` 模式缺 `user_code`，或本地模式缺 `state`/`challenge`/`redirect`（或 redirect 非法）→ 明确错误文案，不发请求。
- 登录门禁、不自动授权：与现有确认页一致，必须用户点击确认。

### D5. CLI：默认设备码与 `--local` 降级

- `blogus-cli login`（无 `-e/-p/-t`、无 `--local`）→ **默认设备码**：
  1. 生成 `code_verifier`（及可选 challenge）；
  2. `POST /api/auth/cli/device`；
  3. 终端打印 `verification_url`（及 `user_code`、有效期提示）；
  4. 按 `interval`（响应给定，默认 5s）轮询 `device_code` + `code_verifier`；收到 `slow_down` 则按新间隔等待；`authorization_pending` 继续；`expired_token` 退出码 1；`invalid_pkce` 打印错误退出码 1；
  5. 成功 → `writeConfig` + 打印 `Logged in as <email> (<role>)`；
  6. **支持 Ctrl-C**：中断时退出（不写半截 config）。
- `blogus-cli login --local` → 现有本地回调流程（§1–§7 不变）。
- `device_code` / `code_verifier` / token 不打印、不进 URL（`verification_url` 仅含 `user_code`）。

### D6. 设备码安全边界（验收红线，叠加 §8）

| # | 约束 |
|---|------|
| D-1 | `device_code` 只出现在 CLI↔服务端请求体；不进 URL、不进前端页面、不进日志 |
| D-2 | `user_code` 无法换取 token，只用于批准 |
| D-3 | 轮询限速按会话维度（`lastPolledAt` + `interval`） |
| D-4 | 批准接口需登录，且 `userId` 只能是当前用户 |
| D-5 | 所有失败路径不泄露「会话是否存在」之外的信息；approve 失败统一 404 `invalid_user_code` |
| D-6 | 批准后 poll 成功签发即删除会话；过期删除；单次语义 |
| D-7 | PKCE：创建时带 `challenge` 则 poll 必过；verifier 不出 CLI |

## Capabilities

### New Capabilities

- `cli-browser-login`：浏览器授权页（本地回调 + 设备码双模式）、本地回调服务、设备码 device/poll/approve、PKCE 换 token、安全边界与文档。

### Modified Capabilities

- `blogus-auth`（如既有 spec 存在则补 delta；否则并入 `cli-browser-login`）：`/api/auth/cli/authorize`、`/api/auth/cli/token`、`/api/auth/cli/device`、`/api/auth/cli/device/poll`、`/api/auth/cli/device/approve` 及其错误语义。

## Architecture Impact

```text
blogus-cli login（默认，设备码 / 跨设备）
  ├─ POST /api/auth/cli/device { challenge? } → device_code + user_code + verification_url
  ├─ 打印 URL，按 interval 轮询 device/poll
  └─ 用户在自己设备打开 /cli-auth?user_code=…
                │ 未登录 → /login?redirect=…
                │ 已登录 → 确认页 → POST device/approve { user_code }
                ▼
      poll：approved + PKCE → createAuthenticatedSession → ~/.blogus-cli/config.json

blogus-cli login --local（本地回调，同机）
  ├─ 127.0.0.1:<random> 本地回调服务（120s 超时、单次回调即关）
  ├─ PKCE: state / code_verifier / challenge(S256)
  └─ 系统 open/xdg-open → 前端 /cli-auth?state&challenge&redirect
                              │ 已登录 → 确认页 → POST authorize
                              ▼
                    浏览器 → 127.0.0.1:<port>/callback?code&state
                              ▼
                    POST token → createAuthenticatedSession → config.json
```

## Impact

| 范围 | 内容 |
|------|------|
| `server/src/routes/auth.ts` | `POST /cli/authorize`、`POST /cli/token`；`POST /cli/device`、`/cli/device/poll`、`/cli/device/approve`；进程内 code store + device session store |
| `server/src/routes/auth.test.ts` | authorize/token 用例；device 创建/poll 状态机/slow_down/过期/PKCE/approve 防枚举 |
| `server/src/schema/`（或 auth.ts 内 zod） | authorize/token/device 入参校验；`BLOGUS_WEB_BASE_URL` / Origin / Host 推导 `verification_url` |
| `client/src/pages/CliAuthPage.tsx` | 双模式：`user_code` 批准页 + 既有 `state+challenge` 确认页；互斥与缺参错误 |
| `client/src/main.tsx` | 注册 lazy 路由 `/cli-auth`（独立 chunk，不套 `BlogLayout` 或按既有全屏惯例） |
| `client/src/lib/api.ts` | `cliAuthorize(state, challenge)`、`cliDeviceApprove(userCode)` 封装 |
| `client/cli/src/commands/auth.ts` | `login` 默认设备码；`--local` 走本地回调；`-e/-p`、`-t` 不变 |
| `client/cli/src/lib/`（新文件） | 设备码：创建 + 轮询 + Ctrl-C；本地回调服务、PKCE、系统浏览器打开（macOS/Linux 分支） |
| `README.md` / `DEV.md` / `AGENTS.md` | CLI 段：默认设备码、`--local` 本地回调、`-e/-p`、`-t` 保留 |

## Out of Scope（本 change）

- code store / device session store 的 Redis/DB 持久化与多进程/多实例粘性路由（当前 pm2 单实例，进程内内存足够）。
- Windows（`start` 命令）支持；先 macOS + Linux，Windows 检测到平台后走「打印 URL 手动打开」兜底路径即可正常工作（设备码路径本就不要求本机浏览器）。
- 刷新 token 的设备管理/吊销 UI。
- 修改现有 `-e/-p`、`-t` 登录方式（保持兼容，不做 deprecation）。
- 授权范围（scope/consent 分级）；v1 为全账号授权。
- `user_code` 自定义长度/字符集、二维码生成、邮件/短信推送 `verification_url`（v1 仅终端打印链接）。

## 验证方向

- 后端单测（`auth.test.ts` 扩展）：
  - 本地回调：authorize 未登录 401；code 过期后 token 失败；code 二次兑换失败；verifier 与 challenge 不匹配失败；成功路径返回结构与 `/login` 一致；state 不绑定/错绑定场景。
  - 设备码：`device` 返回字段与 `verification_url` origin 优先级（`BLOGUS_WEB_BASE_URL` > Origin/Host；`SERVE_CLIENT=true` 同源 Host）；poll `authorization_pending` / `slow_down`（更新 `lastPolledAt`）/ `expired_token`（删除）/ 批准后成功签发且结构同 `/login` / 二次 poll 失败；带 challenge 时错误 verifier → `invalid_pkce`；approve 未登录 401；approve 不存在/过期统一 404 `invalid_user_code`；approve 成功后 `userId` 为当前用户。
- `pnpm typecheck` + client/server/cli build。
- 手工联调（设备码）：远端/无浏览器假设下 `blogus-cli login` → 打印 URL → 另一设备打开 `/cli-auth?user_code=…` → 登录并确认 → CLI poll 写入 config → `whoami` 同一身份；Ctrl-C 中断。
- 手工联调（本地）：`blogus-cli login --local` → 确认页 → 回调写入 config → `whoami`。
- 安全手工项：`device_code` 不出现在浏览器 URL/页面；`user_code` 单独无法换 token；轮询过快得 `slow_down`；`redirect=http://evil.example` 被拒；重放同一 code/`device_code` 失败；日志无 token/code/verifier/device_code。
