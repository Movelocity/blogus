import type { CurrentUser } from "@blogus/shared";
import { readConfig, writeConfig } from "./config.js";
import { apiRequest } from "./http.js";
import { generatePkce } from "./pkce.js";

interface DeviceStartResponse {
  device_code: string;
  user_code: string;
  verification_url: string;
  interval: number;
  expires_in: number;
}

interface AuthSessionResponse {
  user: CurrentUser;
  accessToken: string;
  refreshToken: string;
}

type PostResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string; message: string };

/**
 * Poll-friendly POST: returns the API error code (authorization_pending / slow_down / …)
 * instead of throwing, so the caller can drive the device-code state machine.
 * Never logs request or response bodies.
 */
async function postJson<T>(path: string, body: unknown): Promise<PostResult<T>> {
  const config = await readConfig();
  const response = await fetch(`${config.apiBaseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });

  const text = await response.text();
  let parsed: { error?: { code?: string; message?: string } } | null = null;
  try {
    parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: parsed?.error?.code ?? "request_failed",
      message: parsed?.error?.message ?? text
    };
  }
  if (parsed === null) {
    return { ok: false, status: response.status, code: "request_failed", message: "Invalid JSON response" };
  }
  return { ok: true, data: parsed as T };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Device code login flow: PKCE challenge → POST /api/auth/cli/device → print user_code
 * and verification_url → poll /api/auth/cli/device/poll until approved → write tokens
 * to config and print whoami. No local callback server, works without a local browser.
 */
export async function deviceLogin(): Promise<void> {
  const { codeVerifier, challenge } = generatePkce();

  const started = await postJson<DeviceStartResponse>("/api/auth/cli/device", { challenge });
  if (!started.ok) {
    throw new Error(`Device login request failed: ${started.status} ${started.message}`);
  }

  const deviceCode = started.data.device_code;
  const verificationUrl = started.data.verification_url;
  const expiresAt = Date.now() + started.data.expires_in * 1000;
  let pollIntervalMs = Math.max(1, started.data.interval) * 1000;

  console.log(started.data.user_code);
  console.log(verificationUrl);
  console.log("在任意设备的浏览器打开上面的链接完成授权");

  let onSigint: (() => void) | undefined;
  onSigint = () => {
    console.error("\nLogin cancelled.");
    process.exit(1);
  };
  process.on("SIGINT", onSigint);

  try {
    for (;;) {
      await sleep(pollIntervalMs);
      if (Date.now() >= expiresAt) {
        throw new Error("Device code expired");
      }

      const poll = await postJson<AuthSessionResponse>("/api/auth/cli/device/poll", {
        device_code: deviceCode,
        code_verifier: codeVerifier
      });

      if (poll.ok) {
        const latest = await readConfig();
        await writeConfig({
          ...latest,
          token: poll.data.accessToken,
          refreshToken: poll.data.refreshToken
        });

        const whoami = await apiRequest<{ user: CurrentUser }>("/api/auth/whoami");
        console.log(`Logged in as ${whoami.user.email} (${whoami.user.role})`);
        console.log(JSON.stringify(whoami.user, null, 2));
        return;
      }

      if (poll.code === "authorization_pending") {
        continue;
      }
      if (poll.code === "slow_down") {
        pollIntervalMs += 5_000;
        continue;
      }
      if (poll.code === "expired_token") {
        throw new Error("Device code expired");
      }
      if (poll.code === "invalid_pkce") {
        throw new Error("PKCE verification failed");
      }
      if (poll.code === "invalid_grant") {
        throw new Error("Invalid device code");
      }
      throw new Error(`Device login failed: ${poll.status} ${poll.message}`);
    }
  } finally {
    if (onSigint) {
      process.off("SIGINT", onSigint);
      onSigint = undefined;
    }
  }
}
