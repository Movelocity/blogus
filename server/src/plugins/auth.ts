import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import fp from "fastify-plugin";
import { config } from "../config.js";
import { sendApiError } from "../http/errors.js";
import { DrizzleAuthRepository, toCurrentUser } from "../repositories/auth.js";

export const accessTokenCookieName = "blogus_access_token";
export const refreshTokenCookieName = "blogus_refresh_token";

export const authPlugin = fp(async (app) => {
  await app.register(cookie);
  await app.register(jwt, {
    cookie: {
      cookieName: accessTokenCookieName,
      signed: false
    },
    secret: config.jwt.secret
  });

  async function verifyUserSession(request: Parameters<typeof app.authenticate>[0]) {
    const payload = await request.jwtVerify<{
      sub: string;
      sid?: string;
      email: string;
      name?: string;
      role?: "admin" | "user";
      tokenUse?: string;
    }>();
    if (payload.tokenUse && payload.tokenUse !== "access") {
      return { ok: false as const, code: "invalid_token_type", message: "Invalid token type" };
    }
    if (!payload.sid) {
      return { ok: false as const, code: "missing_session", message: "Missing session" };
    }

    const repository = new DrizzleAuthRepository(app.db);
    const session = await repository.findActiveSession(payload.sid);
    if (!session || session.userId !== payload.sub) {
      return { ok: false as const, code: "invalid_session", message: "Invalid session" };
    }

    const user = await repository.findUserById(payload.sub);
    if (!user) {
      return { ok: false as const, code: "invalid_user", message: "Invalid user" };
    }

    request.currentUser = toCurrentUser(user);
    request.authSessionId = session.id;
    return { ok: true as const };
  }

  app.decorate("authenticate", async (request, reply) => {
    try {
      const result = await verifyUserSession(request);
      if (!result.ok) {
        return sendApiError(reply, 401, result.code, result.message);
      }
    } catch {
      return sendApiError(reply, 401, "unauthorized", "Unauthorized");
    }
  });

  app.decorate("optionalAuthenticate", async (request) => {
    try {
      await verifyUserSession(request);
    } catch {
      // Anonymous request: leave request.currentUser undefined
    }
  });
});
