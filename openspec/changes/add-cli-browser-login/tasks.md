# Tasks: add-cli-browser-login

范围：按 `proposal.md`「协议设计（权威）」+「扩展协议：设备码登录（跨设备，权威）」实施。顺序固定：设备码后端 → 前端双模式 → CLI 默认切换；本地回调路径（§1-3）已落地，联调与文档收尾。

**完成状态摘要**：
- §1 后端 authorize/token：已完成
- §2 前端确认页（`state+challenge` 模式）：已完成
- §3 CLI 本地回调（原无参分支）：已完成；待 §0 切换默认值后改为 `--local`
- §0 设备码（跨设备）：未开始
- §4-5 联调与文档：未完成（需覆盖设备码与默认值变更）

---

## 0. 设备码登录（跨设备）

> 对现有变更的扩展，不新建 change 目录。协议见 proposal「扩展协议：设备码登录」D0–D6。顺序：后端 device/poll/approve + 测试 → 前端双模式 → CLI 默认切换。

### 0A 后端 device / poll / approve + 测试

- [ ] 0.1 `server/src/routes/auth.ts`：进程内 device session store（`Map<device_code, …>`，单进程假设；字段见 proposal D0：`user_code`、`state`、`challenge?`、`createdAt`、`expiresAt`（10 分钟）、`status`、`userId`、`lastPolledAt`）；惰性清理 + 过期删除。
- [ ] 0.2 `POST /api/auth/cli/device`（公开）：zod 校验可选 `challenge`；生成 `device_code = randomBytes(32).base64url`、`user_code`（8 位大写字母数字，展示可带连字符）、`state = randomBytes(16).base64url`；返回 `{ device_code, user_code, verification_url, expires_in: 600, interval: 5 }`；`verification_url` origin 优先级：`BLOGUS_WEB_BASE_URL` → 请求 `Origin`/`Host` 推导 → 生产 `SERVE_CLIENT=true` 时同源 Host（见 proposal D1）；`device_code` 不进 URL/日志。
- [ ] 0.3 `POST /api/auth/cli/device/poll`（公开）：入参 `device_code` + 可选 `code_verifier`；状态机与错误码按 proposal D2：pending→`400 authorization_pending`；距上次轮询不足 `interval`→`400 slow_down` 并更新 `lastPolledAt`；过期→`400 expired_token` 并删除；已批准→校验 PKCE（若创建时带 challenge，失败 `400 invalid_pkce`）→ 复用 `createAuthenticatedSession` 签发与 `/login` 相同结构 → 删除会话；不存在→统一 `400 invalid_device_code`（不泄露细节）。
- [ ] 0.4 `POST /api/auth/cli/device/approve`（需登录，`app.authenticate`）：入参 `user_code`（规范化去连字符、转大写）；校验存在、`pending`、未过期；置 `status=approved`、`userId=当前用户`；返回 `{ ok: true }`；不存在/过期/非 pending 统一 `404 invalid_user_code`（防枚举，见 proposal D3）；不返回 `device_code`、不签发 token。
- [ ] 0.5 日志红线：请求/响应日志不出现 `device_code`、`code_verifier`、token 明文；`verification_url` 仅含 `user_code`。
- [ ] 0.6 `server/src/routes/auth.test.ts` 扩展：
  - `device` 成功返回五字段；`BLOGUS_WEB_BASE_URL` 与 Origin/Host 两种 origin 推导。
  - poll：pending → `authorization_pending`；快速连点 → `slow_down` 且 `lastPolledAt` 更新；过期 → `expired_token` 且会话删除。
  - 批准前 poll 不发 token；批准后带正确 verifier 发 token，结构与 `/login` 一致；二次 poll 失败。
  - 创建时带 challenge、错误 verifier → `invalid_pkce`。
  - approve 未登录 401；不存在/过期统一 404 `invalid_user_code`；成功后 `userId` 为当前用户。
  - `device_code` 不出现在 approve 响应。
- [ ] 0.7 `pnpm typecheck` + server 测试全绿。

### 0B 前端 `/cli-auth` 双模式

- [ ] 0.8 `client/src/lib/api.ts`：新增 `cliDeviceApprove(userCode)` → `POST /api/auth/cli/device/approve`。
- [ ] 0.9 `client/src/pages/CliAuthPage.tsx` 双模式互斥（见 proposal D4）：
  - 仅 `user_code` → 批准模式：未登录跳 `/login?redirect=…`；已登录展示「是否授权这台设备登录」+ 确认/取消；确认 → `approve` → 成功提示；**不自动授权**。
  - `state` + `challenge` + `redirect` → 保持现有确认页逻辑（0A/§2 已有，不回退）。
  - 同时出现 `user_code` 与 `state`/`challenge` → 明确错误，不发请求。
  - 参数不全 → 明确错误文案，不发请求。
- [ ] 0.10 手工验证：`/cli-auth?user_code=…` 未登录→登录→批准；混用参数报错；缺参报错；`state+challenge` 原路径回归通过。

### 0C CLI 默认切换

- [ ] 0.11 `client/cli/src/lib/` 新增设备码登录：`POST /api/auth/cli/device` → 打印 `verification_url`（及 `user_code`）→ 按响应 `interval` 轮询 `device/poll`（处理 `slow_down` / `authorization_pending` / `expired_token` / `invalid_pkce`）→ 成功 `writeConfig` + 打印 `Logged in as <email> (<role>)`；**支持 Ctrl-C** 中断退出；`device_code`/`code_verifier`/token 不打印。
- [ ] 0.12 `client/cli/src/commands/auth.ts`：`login` 无参（无 `-e/-p/-t`）**默认走设备码**；`login --local` 走现有本地回调（§3 逻辑迁入/挂到该 flag）；`-t`、`-e/-p` 行为不变；更新 command description（默认值与降级关系见 proposal §1 / D5）。
- [ ] 0.13 `pnpm typecheck` + cli build；手工：默认 `login` 跨设备拿 token；`login --local` 回归本地回调。

## 1. 后端 authorize / token 接口 + 测试

- [x] 1.1 `server/src/routes/auth.ts`：实现进程内 code store（`Map<code, { state, challenge, userId, expiresAt, used }>`），60 秒过期、惰性清理。
- [x] 1.2 `POST /api/auth/cli/authorize`：`app.authenticate` 鉴权（未登录 401）；zod 校验 `state`、`challenge`（base64url）；生成 `crypto.randomBytes(32)` → base64url 一次性 code，绑定 state/challenge/userId；返回 `{ code }`。
- [x] 1.3 `POST /api/auth/cli/token`：公开接口；入参 `code`、`code_verifier`；校验顺序：code 存在→未过期→未使用（统一 `invalid_code` 不区分细节）→ `base64url(sha256(verifier)) === challenge`（否则 `invalid_pkce`）→ 先标记 used 再兑换；通过后查用户并复用 `createAuthenticatedSession`（auth.ts:93-116），返回 `{ user, accessToken, refreshToken }`（不设 cookie）。
- [x] 1.4 日志红线：请求/响应日志中不出现 token、refresh token、code、code_verifier 明文。
- [x] 1.5 `server/src/routes/auth.test.ts` 扩展：
  - authorize 未登录 401；入参非法 400。
  - 成功路径：authorize → 立即 token 兑换成功，响应结构与 `/login` 一致（含 refreshToken）。
  - code 过期（模拟 TTL 后）兑换失败。
  - code 二次兑换失败（单次语义）。
  - 错误 verifier / 错误 state 绑定兑换失败。
- [x] 1.6 `pnpm typecheck` + server 测试全绿。

## 2. 前端 /cli-auth 页

- [x] 2.1 `client/src/lib/api.ts`：新增 `cliAuthorize(state, challenge)` → `POST /api/auth/cli/authorize`。
- [x] 2.2 新建 `client/src/pages/CliAuthPage.tsx`：
  - 解析 `state`、`challenge`、`redirect`；缺失任一 → 错误态，不发请求。
  - `redirect` 白名单校验：仅 `http://127.0.0.1:<1-65535>`；拒绝 `0.0.0.0`、其他 host/域名、https。
  - 未登录（`refreshSession()`/`whoami()` 失败）→ `navigate("/login?redirect=<完整 cli-auth URL>")`，保留原 query。
  - 已登录 → 确认页：展示当前用户邮箱 + 「将授权 blogus-cli 访问你的账号」+ 确认/取消按钮；**不自动授权**。
  - 确认 → `cliAuthorize(state, challenge)` → 成功后 `window.location` 跳转 `<redirect>?code=<code>&state=<state>`（行为等价 302）；失败展示错误。
- [x] 2.3 `client/src/main.tsx`：注册 `/cli-auth` lazy 路由（独立 chunk；不进 `BlogLayout`，页面自带最小布局）。
- [x] 2.4 手工验证：未登录直链 → 跳登录 → 登录后回确认页；`redirect=http://evil.example` 被拒；确认后跳到本地回调 URL。

## 3. CLI login 无参分支与本地回调服务

- [x] 3.1 `client/cli/src/lib/` 新增 PKCE 工具：`state = base64url(randomBytes(32))`、`code_verifier = base64url(randomBytes(64))`（86 字符，符合 43-128）、`challenge = base64url(sha256(verifier))`。
- [x] 3.2 `client/cli/src/lib/` 新增本地回调服务：`http.createServer` 监听 `127.0.0.1:0`（**硬编码 127.0.0.1，禁止 0.0.0.0**）；仅实现 `GET /callback`。
- [x] 3.3 回调处理：校验 `state`（常量时间比较，不一致 403 且不换 token）→ `POST /api/auth/cli/token { code, code_verifier }`（`config.apiBaseUrl`，兼容 `BLOGUS_API_URL`）→ 成功 `writeConfig({ ...config, token, refreshToken })` + 打印 `Logged in as <email> (<role>)`；处理完一次回调立即 `server.close()`。
- [x] 3.4 超时：启动后 120 秒未收到有效回调 → 关闭服务、打印 URL 提示、**退出码 1**；token 交换失败 → 打印错误（不含敏感值）、退出码 1。
- [x] 3.5 打开浏览器：macOS `open`、Linux `xdg-open`；失败或约 2-3 秒未拉起 → 终端打印完整 URL 让用户手动打开，流程继续等待。
- [x] 3.6 `client/cli/src/commands/auth.ts`：`login` action 增加无参分支——`-t`、`-e/-p`（或 `BLOGUS_PASSWORD` 存在）走现有逻辑；否则走浏览器登录。更新 command description。
- [x] 3.7 回调成功页返回简短 HTML「可以关闭本窗口」；全程不打印 state 之外的 code/verifier/token。

## 4. 联调

- [ ] 4.1 端到端（设备码，默认）：`blogus-cli login` → 打印 `verification_url` → 另一设备打开 `/cli-auth?user_code=…` → 登录并确认 → CLI poll 写入 `~/.blogus-cli/config.json` → `blogus-cli whoami` 显示与浏览器同一身份；Ctrl-C 可中断。
- [ ] 4.2 端到端（本地回调）：`blogus-cli login --local` → 浏览器打开 `/cli-auth` → 未登录先登录并回到确认页 → 确认 → CLI 收回调写入 config → `whoami` 同一身份。
- [ ] 4.3 兼容回归：`login -e/-p`、`login -t`、`logout`、`whoami` 行为不变；带 refresh token 的 `apiRequest` 401 自动刷新仍可用。
- [ ] 4.4 安全验收（对照 proposal §8 + D6）：`redirect=http://evil.example` 与 `0.0.0.0` 被拒；state 不匹配 403；code 重放失败；`device_code` 不进 URL/前端页面；`user_code` 单独不能换 token；轮询过快 `slow_down`；120 秒超时退出码 1（`--local`）；日志无 token/code/verifier/device_code。
- [ ] 4.5 `pnpm typecheck` + client/server/cli build + server 单测全绿。

## 5. 文档

- [ ] 5.1 `README.md` CLI 段：默认 `blogus-cli login` 设备码流程（跨设备）与 `--local` 本地回调；说明配置文件落点；`-e/-p`、`-t` 标注为备选。
- [ ] 5.2 `DEV.md`：本地联调步骤（起 server/client、`login --local` 回调端口、设备码 `BLOGUS_WEB_BASE_URL`/`SERVE_CLIENT` origin 说明）。
- [ ] 5.3 `AGENTS.md` CLI 段（如涉及）：同步默认设备码 + `--local` 说明。
- [ ] 5.4 确认三处文档与实际命令一致（按仓库约定同步更新）。

---

## Parallelization Plan

| 工作流 | 可并行 | 依赖 |
|--------|--------|------|
| §1 后端 authorize/token | ✅ 已完成 | 无 |
| §2 前端确认页 | ✅ 已完成 | API 契约：`{ state, challenge }` → `{ code }` |
| §3 CLI 本地回调 | ✅ 已完成 | token 契约：`{ code, code_verifier }` → `{ user, accessToken, refreshToken }` |
| §0A 设备码后端 | 立即 | 无（与 §1-3 已完成部分并存） |
| §0B 前端双模式 | 与 §0A 并行（approve 契约冻结后） | `{ user_code }` → `{ ok: true }`；device 响应字段 |
| §0C CLI 默认切换 | §0A+0B 后 | device/poll 契约冻结 |
| §4 联调 | §0 完成后 | 全链路就绪 |
| §5 文档 | §4 后（或与 §4 并行起草） | 行为定稿 |

**建议合入顺序**：P0(§1-3 已完成) → P1(§0A) → P2(§0B + §0C) → P3(§4-5)。
