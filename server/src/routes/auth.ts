import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { hashToken, verifyPassword } from "../auth/password.js";
import { config, parseDurationSeconds } from "../config.js";
import { sendApiError } from "../http/errors.js";
import { accessTokenCookieName, refreshTokenCookieName } from "../plugins/auth.js";
import {
  AuthRepositoryError,
  DrizzleAuthRepository,
  toCurrentUser,
  type AuthRepository
} from "../repositories/auth.js";

interface AuthTokenPayload {
  sub: string;
  sid?: string;
  email: string;
  name?: string;
  role?: "admin" | "user";
  tokenUse?: "access" | "refresh";
}

type AuthRepositoryFactory = (app: FastifyInstance) => AuthRepository;

const loginSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1)
});

const registerSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(256),
  name: z.string().trim().max(120).optional(),
  inviteCode: z.string().trim().min(1).max(120).optional()
});

const devLoginSchema = z.object({
  email: z.string().email().max(320),
  name: z.string().max(120).optional()
});

const createInviteSchema = z.object({
  code: z.string().trim().min(1).max(120).optional(),
  maxUses: z.number().int().positive().optional(),
  expiresAt: z.string().datetime().optional()
});

const inviteParamsSchema = z.object({
  id: z.string().uuid()
});

const base64UrlPattern = /^[A-Za-z0-9_-]+$/;
const pkceVerifierPattern = /^[A-Za-z0-9\-._~]+$/;

const cliAuthorizeSchema = z.object({
  state: z.string().min(16).max(128).regex(base64UrlPattern, "state must be base64url"),
  challenge: z.string().length(43).regex(base64UrlPattern, "challenge must be base64url")
});

const cliTokenSchema = z.object({
  code: z.string().min(1).max(128).regex(base64UrlPattern, "code must be base64url"),
  code_verifier: z.string().min(43).max(128).regex(pkceVerifierPattern, "code_verifier must meet RFC 7636 charset")
});

const cliCodeTtlMs = 60_000;

interface CliAuthorizationCodeRecord {
  state: string;
  challenge: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

const deviceSessionTtlMs = 600_000;
const devicePollIntervalSec = 5;
// 不含易混字符（0/O、1/I/L）的 user_code 字母表
const userCodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

interface DeviceSessionRecord {
  user_code: string;
  challenge?: string;
  state: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved";
  userId: string | null;
  lastPolledAt: number;
}

const deviceCreateSchema = z.object({
  challenge: z.string().length(43).regex(base64UrlPattern, "challenge must be base64url").optional()
});

const devicePollSchema = z.object({
  device_code: z.string().min(1).max(128).regex(base64UrlPattern, "device_code must be base64url"),
  code_verifier: z.string().min(43).max(128).regex(pkceVerifierPattern, "code_verifier must meet RFC 7636 charset").optional()
});

const deviceApproveSchema = z.object({
  user_code: z.string().min(1).max(32)
});

function generateUserCode(): string {
  let code = "";
  for (let i = 0; i < 8; i += 1) {
    code += userCodeAlphabet[randomInt(userCodeAlphabet.length)];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function normalizeUserCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

function refreshExpiryDate() {
  const seconds = parseDurationSeconds(config.jwt.refreshExpiry);
  return new Date(Date.now() + (seconds ?? 60 * 60 * 24 * 30) * 1000);
}

function createAuthTokens(
  app: FastifyInstance,
  user: { id: string; email: string; name?: string; role: "admin" | "user" },
  sessionId: string
) {
  const accessToken = app.jwt.sign(
    { email: user.email, name: user.name, role: user.role, sid: sessionId, tokenUse: "access" },
    { sub: user.id, expiresIn: config.jwt.expiry }
  );
  const refreshToken = app.jwt.sign(
    { email: user.email, name: user.name, role: user.role, sid: sessionId, tokenUse: "refresh" },
    { sub: user.id, expiresIn: config.jwt.refreshExpiry }
  );

  return { accessToken, refreshToken };
}

function setAuthCookies(reply: FastifyReply, tokens: {
  accessToken: string;
  refreshToken: string;
}) {
  reply.setCookie(accessTokenCookieName, tokens.accessToken, {
    httpOnly: true,
    maxAge: parseDurationSeconds(config.jwt.expiry),
    path: "/",
    sameSite: "lax"
  });
  reply.setCookie(refreshTokenCookieName, tokens.refreshToken, {
    httpOnly: true,
    maxAge: parseDurationSeconds(config.jwt.refreshExpiry),
    path: "/api/auth",
    sameSite: "lax"
  });
}

async function createAuthenticatedSession(
  app: FastifyInstance,
  repository: AuthRepository,
  user: { id: string; email: string; name?: string | null; role: "admin" | "user" }
) {
  const currentUser = {
    id: user.id,
    email: user.email,
    name: user.name ?? undefined,
    role: user.role
  };
  const session = await repository.createSession({
    userId: user.id,
    refreshTokenHash: `pending:${randomUUID()}`,
    expiresAt: refreshExpiryDate()
  });
  const tokens = createAuthTokens(app, currentUser, session.id);
  await repository.rotateSession(session.id, {
    refreshTokenHash: hashToken(tokens.refreshToken),
    expiresAt: refreshExpiryDate()
  });

  return { user: currentUser, ...tokens };
}

function sendRepositoryError(reply: FastifyReply, cause: unknown) {
  if (cause instanceof AuthRepositoryError) {
    return sendApiError(reply, cause.statusCode, cause.code, cause.message);
  }

  throw cause;
}

async function requireAdmin(app: FastifyInstance, request: Parameters<FastifyInstance["authenticate"]>[0], reply: FastifyReply) {
  await app.authenticate(request, reply);
  if (reply.sent) {
    return;
  }
  if (request.currentUser?.role !== "admin") {
    return sendApiError(reply, 403, "admin_required", "Admin permission is required");
  }
}

export function createAuthRoutes(
  createRepository: AuthRepositoryFactory = (app) => new DrizzleAuthRepository(app.db)
): FastifyPluginAsync {
  return async (app) => {
    const repository = createRepository(app);
    // 进程内 memory store（单进程部署假设见 proposal §5）；每次访问时惰性清理已用/过期 code
    const cliAuthorizationCodes = new Map<string, CliAuthorizationCodeRecord>();

    function sweepCliCodes(now: number) {
      for (const [key, record] of cliAuthorizationCodes) {
        if (record.used || record.expiresAt <= now) {
          cliAuthorizationCodes.delete(key);
        }
      }
    }

    // 设备码会话：同为进程内 memory store（单进程假设见 proposal §5）；惰性清理过期会话
    const deviceSessions = new Map<string, DeviceSessionRecord>();

    function sweepDeviceSessions(now: number) {
      for (const [key, record] of deviceSessions) {
        if (record.expiresAt <= now) {
          deviceSessions.delete(key);
        }
      }
    }

  app.get("/status", async () => {
    const userCount = await repository.countUsers();
    return { initialized: userCount > 0 };
  });

  app.post<{
    Body: unknown;
  }>("/login", async (request, reply) => {
    const input = loginSchema.parse(request.body);
    const user = await repository.findUserByEmail(input.email);
    const validPassword = user ? await verifyPassword(input.password, user.passwordHash) : false;

    if (!user || !validPassword) {
      return sendApiError(reply, 401, "invalid_credentials", "Invalid email or password");
    }

    const result = await createAuthenticatedSession(app, repository, user);
    setAuthCookies(reply, result);

    return result;
  });

  app.post<{
    Body: unknown;
  }>("/register", async (request, reply) => {
    const input = registerSchema.parse(request.body);

    try {
      const user = await repository.registerUser(input);
      const result = await createAuthenticatedSession(app, repository, user);
      setAuthCookies(reply, result);

      reply.code(201);
      return result;
    } catch (cause) {
      return sendRepositoryError(reply, cause);
    }
  });

  app.post<{
    Body: unknown;
  }>("/dev-login", async (request, reply) => {
    if (!config.auth.enableDevLogin || config.nodeEnv === "production") {
      return sendApiError(reply, 404, "not_found", "Not found");
    }

    const input = devLoginSchema.parse(request.body);
    const user = await repository.upsertDevUser(input);
    const result = await createAuthenticatedSession(app, repository, user);

    setAuthCookies(reply, result);

    return result;
  });

  app.get("/whoami", { preHandler: app.authenticate }, async (request) => ({
    user: request.currentUser
  }));

  app.post("/refresh", async (request, reply) => {
    const cookieToken = request.cookies[refreshTokenCookieName];
    const authHeader = request.headers.authorization;
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
    const token = cookieToken ?? bearerToken;
    if (!token) {
      return sendApiError(reply, 401, "missing_refresh_token", "Missing refresh token");
    }

    try {
      const payload = app.jwt.verify<AuthTokenPayload>(token);
      if (payload.tokenUse !== "refresh") {
        return sendApiError(reply, 401, "invalid_token_type", "Invalid token type");
      }
      if (!payload.sid) {
        return sendApiError(reply, 401, "missing_session", "Missing session");
      }

      const session = await repository.findActiveSession(payload.sid);
      if (!session || session.userId !== payload.sub || session.refreshTokenHash !== hashToken(token)) {
        return sendApiError(reply, 401, "invalid_refresh_token", "Invalid refresh token");
      }

      const userRow = await repository.findUserById(payload.sub);
      if (!userRow) {
        return sendApiError(reply, 401, "invalid_user", "Invalid user");
      }

      const user = toCurrentUser(userRow);
      const tokens = createAuthTokens(app, user, session.id);
      await repository.rotateSession(session.id, {
        refreshTokenHash: hashToken(tokens.refreshToken),
        expiresAt: refreshExpiryDate()
      });
      setAuthCookies(reply, tokens);

      return { user, ...tokens };
    } catch {
      return sendApiError(reply, 401, "invalid_refresh_token", "Invalid refresh token");
    }
  });

  app.post("/logout", { preHandler: app.authenticate }, async (request, reply) => {
    if (request.authSessionId) {
      await repository.revokeSession(request.authSessionId);
    }
    reply.clearCookie(accessTokenCookieName, { path: "/" });
    reply.clearCookie(refreshTokenCookieName, { path: "/api/auth" });
    reply.clearCookie("blogus_token", { path: "/" });
    return { ok: true };
  });

  app.post<{
    Body: unknown;
  }>("/cli/authorize", { preHandler: app.authenticate }, async (request, reply) => {
    const input = cliAuthorizeSchema.parse(request.body);
    const now = Date.now();
    sweepCliCodes(now);

    const code = randomBytes(32).toString("base64url");
    cliAuthorizationCodes.set(code, {
      state: input.state,
      challenge: input.challenge,
      userId: request.currentUser!.id,
      expiresAt: now + cliCodeTtlMs,
      used: false
    });

    return { code };
  });

  app.post<{
    Body: unknown;
  }>("/cli/token", async (request, reply) => {
    const input = cliTokenSchema.parse(request.body);
    const now = Date.now();
    // sweep 会移除已用/过期 code，因此不存在/过期/已用统一表现为 invalid_code，不区分细节
    sweepCliCodes(now);

    const record = cliAuthorizationCodes.get(input.code);
    if (!record) {
      return sendApiError(reply, 400, "invalid_code", "Invalid authorization code");
    }

    const digest = createHash("sha256").update(input.code_verifier).digest("base64url");
    if (digest !== record.challenge) {
      return sendApiError(reply, 400, "invalid_pkce", "PKCE verification failed");
    }

    // 先占用再兑换：通过 PKCE 后无论后续成败，code 即作废（单次语义）
    record.used = true;
    const user = await repository.findUserById(record.userId);
    if (!user) {
      return sendApiError(reply, 400, "invalid_code", "Invalid authorization code");
    }

    return createAuthenticatedSession(app, repository, user);
  });

  app.post<{
    Body: unknown;
  }>("/cli/device", async (request, reply) => {
    const input = deviceCreateSchema.parse(request.body ?? {});
    const now = Date.now();
    sweepDeviceSessions(now);

    const deviceCode = randomBytes(32).toString("base64url");
    const userCode = generateUserCode();

    deviceSessions.set(deviceCode, {
      user_code: userCode,
      challenge: input.challenge,
      state: randomBytes(16).toString("base64url"),
      createdAt: now,
      expiresAt: now + deviceSessionTtlMs,
      status: "pending",
      userId: null,
      lastPolledAt: now
    });

    const envOrigin = process.env.BLOGUS_WEB_BASE_URL?.replace(/\/+$/, "");
    const origin = envOrigin
      || request.headers.origin
      || `${request.protocol}://${request.headers.host}`;
    const verificationUrl = `${origin}/cli-auth?user_code=${encodeURIComponent(userCode)}`;

    return {
      device_code: deviceCode,
      user_code: userCode,
      verification_url: verificationUrl,
      expires_in: deviceSessionTtlMs / 1000,
      interval: devicePollIntervalSec
    };
  });

  app.post<{
    Body: unknown;
  }>("/cli/device/poll", async (request, reply) => {
    const input = devicePollSchema.parse(request.body);
    const now = Date.now();

    // 不先 sweep：过期会话要在本路由返回 expired_token，而非被清掉后误报 invalid_grant
    const record = deviceSessions.get(input.device_code);
    if (!record) {
      return sendApiError(reply, 400, "invalid_grant", "Invalid device code");
    }
    if (record.expiresAt <= now) {
      deviceSessions.delete(input.device_code);
      return sendApiError(reply, 400, "expired_token", "Device code expired");
    }

    if (record.status === "pending") {
      if (now - record.lastPolledAt < devicePollIntervalSec * 1000) {
        record.lastPolledAt = now;
        return sendApiError(reply, 400, "slow_down", "Polling too fast");
      }
      record.lastPolledAt = now;
      return sendApiError(reply, 400, "authorization_pending", "Authorization pending");
    }

    // approved：有 challenge 则必须过 PKCE；失败保留会话供重试
    if (record.challenge) {
      const digest = input.code_verifier
        ? createHash("sha256").update(input.code_verifier).digest("base64url")
        : "";
      if (digest !== record.challenge) {
        return sendApiError(reply, 400, "invalid_pkce", "PKCE verification failed");
      }
    }

    // 单次语义：PKCE 通过（或无 challenge）后删除会话再签发
    deviceSessions.delete(input.device_code);
    const userId = record.userId;
    const user = userId ? await repository.findUserById(userId) : null;
    if (!user) {
      return sendApiError(reply, 400, "invalid_grant", "Invalid device code");
    }

    return createAuthenticatedSession(app, repository, user);
  });

  app.post<{
    Body: unknown;
  }>("/cli/device/approve", { preHandler: app.authenticate }, async (request, reply) => {
    const input = deviceApproveSchema.parse(request.body);
    const now = Date.now();
    sweepDeviceSessions(now);

    // 不存在/过期/非 pending 统一 404，不区分细节（防枚举）
    const target = normalizeUserCode(input.user_code);
    for (const record of deviceSessions.values()) {
      if (normalizeUserCode(record.user_code) !== target) {
        continue;
      }
      if (record.status !== "pending") {
        return sendApiError(reply, 404, "invalid_user_code", "Invalid user code");
      }
      record.status = "approved";
      record.userId = request.currentUser!.id;
      return { ok: true };
    }

    return sendApiError(reply, 404, "invalid_user_code", "Invalid user code");
  });

  app.get("/invites", async (request, reply) => {
    await requireAdmin(app, request, reply);
    if (reply.sent) {
      return reply;
    }

    return { invites: await repository.listInviteCodes() };
  });

  app.post<{
    Body: unknown;
  }>("/invites", async (request, reply) => {
    await requireAdmin(app, request, reply);
    if (reply.sent) {
      return reply;
    }

    const input = createInviteSchema.parse(request.body);
    try {
      const invite = await repository.createInviteCode({
        code: input.code,
        createdBy: request.currentUser!.id,
        maxUses: input.maxUses,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined
      });

      reply.code(201);
      return { invite };
    } catch (cause) {
      return sendRepositoryError(reply, cause);
    }
  });

  app.post<{
    Params: unknown;
  }>("/invites/:id/disable", async (request, reply) => {
    await requireAdmin(app, request, reply);
    if (reply.sent) {
      return reply;
    }

    const params = inviteParamsSchema.parse(request.params);
    const invite = await repository.disableInviteCode(params.id);
    if (!invite) {
      return sendApiError(reply, 404, "invite_code_not_found", "Invite code not found");
    }

    return { invite };
  });
  };
}

export const authRoutes = createAuthRoutes();
