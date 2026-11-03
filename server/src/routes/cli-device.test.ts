import { createHash, randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import type { CurrentUser, InviteCode } from "@blogus/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { hashPassword } from "../auth/password.js";
import { config } from "../config.js";
import { apiErrorHandler, sendApiError } from "../http/errors.js";
import type {
  AuthRepository,
  AuthSession,
  CreateInviteInput,
  RegisterUserInput,
  UserRecord,
  UserRole
} from "../repositories/auth.js";
import { AuthRepositoryError, toCurrentUser } from "../repositories/auth.js";
import { createAuthRoutes } from "./auth.js";

class InMemoryAuthRepository implements AuthRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly sessions = new Map<string, AuthSession>();
  private readonly invites = new Map<string, InviteCode>();

  private findInviteByCode(code: string) {
    return Array.from(this.invites.values()).find((invite) => invite.code === code);
  }

  async findUserByEmail(email: string) {
    return Array.from(this.users.values()).find((user) => user.email === email.toLowerCase()) ?? null;
  }

  async findUserById(id: string) {
    return this.users.get(id) ?? null;
  }

  async countUsers() {
    return this.users.size;
  }

  async registerUser(input: RegisterUserInput) {
    const email = input.email.toLowerCase();
    if (await this.findUserByEmail(email)) {
      throw new AuthRepositoryError(409, "email_exists", "Email is already registered");
    }

    const isFirstUser = this.users.size === 0;
    if (!isFirstUser) {
      const invite = input.inviteCode ? this.findInviteByCode(input.inviteCode) : undefined;
      if (!invite) {
        throw new AuthRepositoryError(400, "invalid_invite_code", "Invalid invite code");
      }
      if (invite.disabledAt) {
        throw new AuthRepositoryError(400, "disabled_invite_code", "Invite code is disabled");
      }
      this.invites.set(invite.id, { ...invite, usedCount: invite.usedCount + 1 });
    }

    const user: UserRecord = {
      id: randomUUID(),
      email,
      name: input.name ?? null,
      role: isFirstUser ? "admin" : "user",
      passwordHash: await hashPassword(input.password)
    };
    this.users.set(user.id, user);
    return user;
  }

  async upsertDevUser(input: { email: string; name?: string }) {
    const existing = await this.findUserByEmail(input.email);
    const role: UserRole = existing?.role ?? (this.users.size === 0 ? "admin" : "user");
    const user: UserRecord = {
      id: existing?.id ?? randomUUID(),
      email: input.email.toLowerCase(),
      name: input.name ?? null,
      role,
      passwordHash: await hashPassword(randomUUID())
    };
    this.users.set(user.id, user);
    return user;
  }

  async createSession(input: { userId: string; refreshTokenHash: string; expiresAt: Date }) {
    const session: AuthSession = {
      id: randomUUID(),
      userId: input.userId,
      refreshTokenHash: input.refreshTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null
    };
    this.sessions.set(session.id, session);
    return session;
  }

  async findActiveSession(id: string) {
    const session = this.sessions.get(id);
    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      return null;
    }
    return session;
  }

  async rotateSession(id: string, input: { refreshTokenHash: string; expiresAt: Date }) {
    const session = await this.findActiveSession(id);
    if (!session) {
      return null;
    }
    const updated = { ...session, refreshTokenHash: input.refreshTokenHash, expiresAt: input.expiresAt };
    this.sessions.set(id, updated);
    return updated;
  }

  async revokeSession(id: string) {
    const session = this.sessions.get(id);
    if (!session) {
      return false;
    }
    this.sessions.set(id, { ...session, revokedAt: new Date() });
    return true;
  }

  async listInviteCodes() {
    return Array.from(this.invites.values());
  }

  async createInviteCode(input: CreateInviteInput) {
    const code = input.code ?? randomUUID().replaceAll("-", "");
    if (this.findInviteByCode(code)) {
      throw new AuthRepositoryError(409, "invite_code_exists", "Invite code already exists");
    }
    const invite: InviteCode = {
      id: randomUUID(),
      code,
      createdBy: input.createdBy,
      usedCount: 0,
      maxUses: input.maxUses,
      expiresAt: input.expiresAt?.toISOString(),
      createdAt: new Date().toISOString()
    };
    this.invites.set(invite.id, invite);
    return invite;
  }

  async disableInviteCode(id: string) {
    const invite = this.invites.get(id);
    if (!invite) {
      return null;
    }
    const disabled = { ...invite, disabledAt: new Date().toISOString() };
    this.invites.set(disabled.id, disabled);
    return disabled;
  }
}

async function buildTestApp() {
  const repository = new InMemoryAuthRepository();
  const app = Fastify({ logger: false });
  app.setErrorHandler(apiErrorHandler);
  await app.register(cookie);
  await app.register(jwt, {
    cookie: {
      cookieName: "blogus_access_token",
      signed: false
    },
    secret: config.jwt.secret
  });
  app.decorate("authenticate", async (request, reply) => {
    try {
      const payload = await request.jwtVerify<{ sub: string; sid?: string; tokenUse?: string }>();
      if (payload.tokenUse && payload.tokenUse !== "access") {
        return sendApiError(reply, 401, "invalid_token_type", "Invalid token type");
      }
      if (!payload.sid) {
        return sendApiError(reply, 401, "missing_session", "Missing session");
      }
      const session = await repository.findActiveSession(payload.sid);
      const user = await repository.findUserById(payload.sub);
      if (!session || !user) {
        return sendApiError(reply, 401, "unauthorized", "Unauthorized");
      }
      request.currentUser = toCurrentUser(user);
      request.authSessionId = session.id;
    } catch {
      return sendApiError(reply, 401, "unauthorized", "Unauthorized");
    }
  });
  await app.register(createAuthRoutes(() => repository), { prefix: "/api/auth" });

  return { app, repository };
}

function authHeader(token: string) {
  return { authorization: `Bearer ${token}` };
}

function createPkceMaterials() {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(64).toString("base64url");
  const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { state, codeVerifier, challenge };
}

async function registerCliUser(app: FastifyInstance, email = "admin@example.com") {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email, password: "password-1" }
  });
  assert.equal(response.statusCode, 201);
  return response.json<{ user: CurrentUser; accessToken: string; refreshToken: string }>();
}

interface DeviceCreateResponse {
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

async function createDevice(
  app: FastifyInstance,
  payload: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) {
  return app.inject({ method: "POST", url: "/api/auth/cli/device", payload, headers });
}

async function pollDevice(app: FastifyInstance, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/auth/cli/device/poll", payload });
}

async function approveDevice(app: FastifyInstance, accessToken: string, userCode: string) {
  return app.inject({
    method: "POST",
    url: "/api/auth/cli/device/approve",
    headers: authHeader(accessToken),
    payload: { user_code: userCode }
  });
}

test("cli device create returns standard fields and verification_url from env or host", async (t) => {
  const { app } = await buildTestApp();
  const originalBaseUrl = process.env.BLOGUS_WEB_BASE_URL;
  t.after(async () => {
    if (originalBaseUrl === undefined) {
      delete process.env.BLOGUS_WEB_BASE_URL;
    } else {
      process.env.BLOGUS_WEB_BASE_URL = originalBaseUrl;
    }
    await app.close();
  });

  process.env.BLOGUS_WEB_BASE_URL = "https://web.example.test/";
  const withEnv = await createDevice(app);
  assert.equal(withEnv.statusCode, 200);
  const envBody = withEnv.json<DeviceCreateResponse>();
  assert.ok(envBody.device_code.length > 0);
  // 字母表含数字且排除 0/1/I/O/L，形状为 4 位 + "-" + 4 位
  assert.match(envBody.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(envBody.expires_in, 600);
  assert.equal(envBody.interval, 5);
  assert.equal(
    envBody.verification_url,
    `https://web.example.test/cli-auth?user_code=${envBody.user_code}`
  );

  delete process.env.BLOGUS_WEB_BASE_URL;
  const withHost = await createDevice(app, {}, { host: "cli.example.test:3009" });
  assert.equal(withHost.statusCode, 200);
  const hostBody = withHost.json<DeviceCreateResponse>();
  assert.match(hostBody.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(
    hostBody.verification_url,
    `http://cli.example.test:3009/cli-auth?user_code=${hostBody.user_code}`
  );
});

test("cli device poll returns slow_down then authorization_pending for a pending session", async (t) => {
  const { app } = await buildTestApp();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.after(async () => {
    t.mock.timers.reset();
    await app.close();
  });

  const created = await createDevice(app);
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  // 创建时 lastPolledAt=now，立即轮询必然触发 slow_down
  const tooFast = await pollDevice(app, { device_code: device.device_code });
  assert.equal(tooFast.statusCode, 400);
  assert.equal(tooFast.json<ApiErrorBody>().error.code, "slow_down");

  t.mock.timers.tick(device.interval * 1000);
  const afterInterval = await pollDevice(app, { device_code: device.device_code });
  assert.equal(afterInterval.statusCode, 400);
  assert.equal(afterInterval.json<ApiErrorBody>().error.code, "authorization_pending");
});

test("cli device poll returns expired_token after the session ttl passes", async (t) => {
  const { app } = await buildTestApp();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.after(async () => {
    t.mock.timers.reset();
    await app.close();
  });

  const created = await createDevice(app);
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  // TTL 600 秒，推进 601 秒越过 expiresAt
  t.mock.timers.tick(601_000);
  const expired = await pollDevice(app, { device_code: device.device_code });
  assert.equal(expired.statusCode, 400);
  assert.equal(expired.json<ApiErrorBody>().error.code, "expired_token");
});

test("cli device approve requires an authenticated user", async (t) => {
  const { app } = await buildTestApp();
  t.after(() => app.close());

  const created = await createDevice(app);
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  const anonymous = await app.inject({
    method: "POST",
    url: "/api/auth/cli/device/approve",
    payload: { user_code: device.user_code }
  });
  assert.equal(anonymous.statusCode, 401);
});

test("cli device approve reports a wrong user_code as a uniform 404", async (t) => {
  const { app } = await buildTestApp();
  t.after(() => app.close());
  const user = await registerCliUser(app);

  const created = await createDevice(app);
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  // 格式合法但与真实 code 不符
  const wrong = await approveDevice(app, user.accessToken, "XXXX-XXXX");
  assert.equal(wrong.statusCode, 404);
  const wrongBody = wrong.json<ApiErrorBody>();
  assert.equal(wrongBody.error.code, "invalid_user_code");

  // 与从未存在过的 code 响应完全一致，不透露是否存在
  const absent = await approveDevice(app, user.accessToken, "YYYY-YYYY");
  assert.equal(absent.statusCode, 404);
  assert.deepEqual(absent.json<ApiErrorBody>(), wrongBody);
  assert.deepEqual(wrongBody, {
    error: { code: "invalid_user_code", message: "Invalid user code" }
  });

  // 错误尝试不消耗真实会话：正确 code 仍可批准
  const approved = await approveDevice(app, user.accessToken, device.user_code);
  assert.equal(approved.statusCode, 200);
  assert.deepEqual(approved.json(), { ok: true });
});

test("cli device full approval flow issues an access token usable with whoami", async (t) => {
  const { app } = await buildTestApp();
  t.after(() => app.close());
  const registered = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const created = await createDevice(app, { challenge: pkce.challenge });
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  const approved = await approveDevice(app, registered.accessToken, device.user_code);
  assert.equal(approved.statusCode, 200);
  assert.deepEqual(approved.json(), { ok: true });

  const polled = await pollDevice(app, {
    device_code: device.device_code,
    code_verifier: pkce.codeVerifier
  });
  assert.equal(polled.statusCode, 200);
  const tokens = polled.json<{ accessToken: string; refreshToken: string; user: CurrentUser }>();
  assert.equal(typeof tokens.accessToken, "string");

  const whoami = await app.inject({
    method: "GET",
    url: "/api/auth/whoami",
    headers: authHeader(tokens.accessToken)
  });
  assert.equal(whoami.statusCode, 200);
  assert.equal(whoami.json<{ user: CurrentUser }>().user.email, registered.user.email);

  // device_code 单次语义：兑换后再次轮询统一 invalid_grant
  const replay = await pollDevice(app, {
    device_code: device.device_code,
    code_verifier: pkce.codeVerifier
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json<ApiErrorBody>().error.code, "invalid_grant");
});

test("cli device poll keeps the session on PKCE failure so a correct verifier can retry", async (t) => {
  const { app } = await buildTestApp();
  t.after(() => app.close());
  const registered = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const created = await createDevice(app, { challenge: pkce.challenge });
  assert.equal(created.statusCode, 200);
  const device = created.json<DeviceCreateResponse>();

  const approved = await approveDevice(app, registered.accessToken, device.user_code);
  assert.equal(approved.statusCode, 200);

  const wrongVerifier = await pollDevice(app, {
    device_code: device.device_code,
    code_verifier: randomBytes(64).toString("base64url")
  });
  assert.equal(wrongVerifier.statusCode, 400);
  assert.equal(wrongVerifier.json<ApiErrorBody>().error.code, "invalid_pkce");

  // 失败不销毁会话：换正确 verifier 仍可兑换
  const correct = await pollDevice(app, {
    device_code: device.device_code,
    code_verifier: pkce.codeVerifier
  });
  assert.equal(correct.statusCode, 200);
  assert.equal(typeof correct.json<{ accessToken: string }>().accessToken, "string");
});
