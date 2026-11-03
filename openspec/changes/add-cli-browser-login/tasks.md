# Tasks: add-cli-browser-login

范围：按 `proposal.md`「协议设计（权威）」实施。顺序固定：后端 → 前端 → CLI → 联调 → 文档。

---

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

- [ ] 2.1 `client/src/lib/api.ts`：新增 `cliAuthorize(state, challenge)` → `POST /api/auth/cli/authorize`。
- [ ] 2.2 新建 `client/src/pages/CliAuthPage.tsx`：
  - 解析 `state`、`challenge`、`redirect`；缺失任一 → 错误态，不发请求。
  - `redirect` 白名单校验：仅 `http://127.0.0.1:<1-65535>`；拒绝 `0.0.0.0`、其他 host/域名、https。
  - 未登录（`refreshSession()`/`whoami()` 失败）→ `navigate("/login?redirect=<完整 cli-auth URL>")`，保留原 query。
  - 已登录 → 确认页：展示当前用户邮箱 + 「将授权 blogus-cli 访问你的账号」+ 确认/取消按钮；**不自动授权**。
  - 确认 → `cliAuthorize(state, challenge)` → 成功后 `window.location` 跳转 `<redirect>?code=<code>&state=<state>`（行为等价 302）；失败展示错误。
- [ ] 2.3 `client/src/main.tsx`：注册 `/cli-auth` lazy 路由（独立 chunk；不进 `BlogLayout`，页面自带最小布局）。
- [ ] 2.4 手工验证：未登录直链 → 跳登录 → 登录后回确认页；`redirect=http://evil.example` 被拒；确认后跳到本地回调 URL。

## 3. CLI login 无参分支与本地回调服务

- [ ] 3.1 `client/cli/src/lib/` 新增 PKCE 工具：`state = base64url(randomBytes(32))`、`code_verifier = base64url(randomBytes(64))`（86 字符，符合 43-128）、`challenge = base64url(sha256(verifier))`。
- [ ] 3.2 `client/cli/src/lib/` 新增本地回调服务：`http.createServer` 监听 `127.0.0.1:0`（**硬编码 127.0.0.1，禁止 0.0.0.0**）；仅实现 `GET /callback`。
- [ ] 3.3 回调处理：校验 `state`（常量时间比较，不一致 403 且不换 token）→ `POST /api/auth/cli/token { code, code_verifier }`（`config.apiBaseUrl`，兼容 `BLOGUS_API_URL`）→ 成功 `writeConfig({ ...config, token, refreshToken })` + 打印 `Logged in as <email> (<role>)`；处理完一次回调立即 `server.close()`。
- [ ] 3.4 超时：启动后 120 秒未收到有效回调 → 关闭服务、打印 URL 提示、**退出码 1**；token 交换失败 → 打印错误（不含敏感值）、退出码 1。
- [ ] 3.5 打开浏览器：macOS `open`、Linux `xdg-open`；失败或约 2-3 秒未拉起 → 终端打印完整 URL 让用户手动打开，流程继续等待。
- [ ] 3.6 `client/cli/src/commands/auth.ts`：`login` action 增加无参分支——`-t`、`-e/-p`（或 `BLOGUS_PASSWORD` 存在）走现有逻辑；否则走浏览器登录。更新 command description。
- [ ] 3.7 回调成功页返回简短 HTML「可以关闭本窗口」；全程不打印 state 之外的 code/verifier/token。

## 4. 联调

- [ ] 4.1 端到端：`blogus-cli login`（无参）→ 浏览器打开 `/cli-auth` → 未登录先登录并回到确认页 → 确认 → CLI 收回调写入 `~/.blogus-cli/config.json` → `blogus-cli whoami` 显示与浏览器同一身份。
- [ ] 4.2 兼容回归：`login -e/-p`、`login -t`、`logout`、`whoami` 行为不变；带 refresh token 的 `apiRequest` 401 自动刷新仍可用。
- [ ] 4.3 安全验收（对照 proposal §8）：`redirect=http://evil.example` 与 `0.0.0.0` 被拒；state 不匹配 403；code 重放失败；120 秒超时退出码 1；监听地址仅 127.0.0.1；日志无 token/code/verifier。
- [ ] 4.4 `pnpm typecheck` + client/server/cli build + server 单测全绿。

## 5. 文档

- [ ] 5.1 `README.md` CLI 段：浏览器登录（`blogus-cli login`）为推荐方式，说明流程与配置文件落点；`-e/-p`、`-t` 标注为备选。
- [ ] 5.2 `DEV.md`：本地联调步骤（起 server/client、跑 `blogus-cli login`、回调端口说明）。
- [ ] 5.3 `AGENTS.md` CLI 段（如涉及）：同步登录方式说明。
- [ ] 5.4 确认三处文档与实际命令一致（按仓库约定同步更新）。

---

## Parallelization Plan

| 工作流 | 可并行 | 依赖 |
|--------|--------|------|
| §1 后端 | ✅ 立即 | 无 |
| §2 前端 | 与 §1 并行（authorize 契约冻结后） | API 契约：`{ state, challenge }` → `{ code }` |
| §3 CLI | 与 §1-2 并行开发，本地联调前完成 | token 契约：`{ code, code_verifier }` → `{ user, accessToken, refreshToken }` |
| §4 联调 | §1-3 完成后 | 全链路就绪 |
| §5 文档 | §4 后（或与 §4 并行起草） | 行为定稿 |

**建议合入顺序**：P1(§1) → P2(§2 + §3) → P3(§4-5)。
