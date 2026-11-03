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

async function authorizeCli(
  app: FastifyInstance,
  accessToken: string,
  pkce: { state: string; challenge: string }
) {
  return app.inject({
    method: "POST",
    url: "/api/auth/cli/authorize",
    headers: authHeader(accessToken),
    payload: { state: pkce.state, challenge: pkce.challenge }
  });
}

async function exchangeCliCode(app: FastifyInstance, code: string, codeVerifier: string) {
  return app.inject({
    method: "POST",
    url: "/api/auth/cli/token",
    payload: { code, code_verifier: codeVerifier }
  });
}

test("first registered user becomes admin and can create reusable invites", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());

  const first = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "admin@example.com", password: "password-1" }
  });
  assert.equal(first.statusCode, 201);
  const admin = first.json<{ user: CurrentUser; accessToken: string }>();
  assert.equal(admin.user.role, "admin");

  const inviteResponse = await app.inject({
    method: "POST",
    url: "/api/auth/invites",
    headers: authHeader(admin.accessToken),
    payload: { code: "team-code" }
  });
  assert.equal(inviteResponse.statusCode, 201);

  const second = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "writer@example.com", password: "password-2", inviteCode: "team-code" }
  });
  assert.equal(second.statusCode, 201);
  assert.equal(second.json<{ user: CurrentUser }>().user.role, "user");

  const invites = await app.inject({
    method: "GET",
    url: "/api/auth/invites",
    headers: authHeader(admin.accessToken)
  });
  assert.equal(invites.statusCode, 200);
  assert.equal(invites.json<{ invites: InviteCode[] }>().invites[0].usedCount, 1);
});

test("subsequent registration requires an active invite", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());

  await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "admin@example.com", password: "password-1" }
  });

  const missingInvite = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "writer@example.com", password: "password-2" }
  });
  assert.equal(missingInvite.statusCode, 400);
});

test("non-admin users cannot manage invite codes", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());

  const adminResponse = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "admin@example.com", password: "password-1" }
  });
  const admin = adminResponse.json<{ accessToken: string }>();
  await app.inject({
    method: "POST",
    url: "/api/auth/invites",
    headers: authHeader(admin.accessToken),
    payload: { code: "team-code" }
  });
  const userResponse = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "writer@example.com", password: "password-2", inviteCode: "team-code" }
  });
  const user = userResponse.json<{ accessToken: string }>();

  const denied = await app.inject({
    method: "POST",
    url: "/api/auth/invites",
    headers: authHeader(user.accessToken),
    payload: { code: "another-code" }
  });
  assert.equal(denied.statusCode, 403);
});

test("cli authorize requires an authenticated session", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const pkce = createPkceMaterials();

  const response = await app.inject({
    method: "POST",
    url: "/api/auth/cli/authorize",
    payload: { state: pkce.state, challenge: pkce.challenge }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json<{ error: { code: string } }>().error.code, "unauthorized");
});

test("cli authorize rejects malformed state or challenge", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const badState = await authorizeCli(app, user.accessToken, {
    state: "not a base64url state value!",
    challenge: pkce.challenge
  });
  assert.equal(badState.statusCode, 400);
  assert.equal(badState.json<{ error: { code: string } }>().error.code, "validation_failed");

  const badChallenge = await authorizeCli(app, user.accessToken, {
    state: pkce.state,
    challenge: "not-base64url-and-wrong-length"
  });
  assert.equal(badChallenge.statusCode, 400);
  assert.equal(badChallenge.json<{ error: { code: string } }>().error.code, "validation_failed");
});

test("cli authorize issues a code that exchanges for tokens shaped like login", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const authorize = await authorizeCli(app, user.accessToken, pkce);
  assert.equal(authorize.statusCode, 200);
  const { code } = authorize.json<{ code: string }>();
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);

  const token = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(token.statusCode, 200);
  const exchanged = token.json<{ user: CurrentUser; accessToken: string; refreshToken: string }>();
  assert.equal(exchanged.user.email, user.user.email);
  assert.ok(exchanged.accessToken);
  assert.ok(exchanged.refreshToken);
  // 不设置 cookie，只在 body 返回
  assert.equal(token.cookies.length, 0);

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: "admin@example.com", password: "password-1" }
  });
  assert.equal(login.statusCode, 200);
  assert.deepEqual(Object.keys(exchanged).sort(), Object.keys(login.json<Record<string, unknown>>()).sort());

  // 复用 createAuthenticatedSession：签发的 access token 与现有鉴权链路互通
  const whoami = await app.inject({
    method: "GET",
    url: "/api/auth/whoami",
    headers: authHeader(exchanged.accessToken)
  });
  assert.equal(whoami.statusCode, 200);
  assert.equal(whoami.json<{ user: CurrentUser }>().user.email, user.user.email);
});

test("cli token rejects an expired code", async (t) => {
  const { app } = await buildTestApp();
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.after(async () => {
    t.mock.timers.reset();
    await app.close();
  });

  const authorize = await authorizeCli(app, user.accessToken, pkce);
  assert.equal(authorize.statusCode, 200);
  const { code } = authorize.json<{ code: string }>();

  t.mock.timers.tick(61_000);

  const token = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(token.statusCode, 400);
  assert.equal(token.json<{ error: { code: string } }>().error.code, "invalid_code");
});

test("cli token rejects reusing a code", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const authorize = await authorizeCli(app, user.accessToken, pkce);
  assert.equal(authorize.statusCode, 200);
  const { code } = authorize.json<{ code: string }>();

  const first = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(first.statusCode, 200);

  const replay = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json<{ error: { code: string } }>().error.code, "invalid_code");
});

test("cli token rejects a wrong code verifier without burning the code", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const authorize = await authorizeCli(app, user.accessToken, pkce);
  assert.equal(authorize.statusCode, 200);
  const { code } = authorize.json<{ code: string }>();

  const wrongVerifier = await exchangeCliCode(app, code, randomBytes(64).toString("base64url"));
  assert.equal(wrongVerifier.statusCode, 400);
  assert.equal(wrongVerifier.json<{ error: { code: string } }>().error.code, "invalid_pkce");

  // PKCE 校验先于占用：错误 verifier 不销毁 code，合法 verifier 仍可兑换
  const correct = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(correct.statusCode, 200);
});

test("cli token reports unknown and reused codes as the same invalid_code", async (t) => {
  const { app } = await buildTestApp();
  t.after(async () => app.close());
  const user = await registerCliUser(app);
  const pkce = createPkceMaterials();

  const unknown = await exchangeCliCode(app, randomBytes(32).toString("base64url"), pkce.codeVerifier);
  assert.equal(unknown.statusCode, 400);
  const unknownBody = unknown.json<{ error: { code: string } }>();
  assert.equal(unknownBody.error.code, "invalid_code");

  const authorize = await authorizeCli(app, user.accessToken, pkce);
  assert.equal(authorize.statusCode, 200);
  const { code } = authorize.json<{ code: string }>();
  await exchangeCliCode(app, code, pkce.codeVerifier);
  const reused = await exchangeCliCode(app, code, pkce.codeVerifier);
  assert.equal(reused.statusCode, 400);
  assert.deepEqual(reused.json<{ error: { code: string } }>().error, unknownBody.error);
});
