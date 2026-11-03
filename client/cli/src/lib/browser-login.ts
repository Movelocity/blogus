import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { CurrentUser } from "@blogus/shared";
import { readConfig, writeConfig } from "./config.js";
import { apiRequest } from "./http.js";
import { generatePkce } from "./pkce.js";

const CALLBACK_PATH = "/callback";
const TIMEOUT_MS = 120_000;

function resolveWebBaseUrl(apiBaseUrl: string, webBaseUrl?: string): string {
  if (webBaseUrl) {
    return webBaseUrl.replace(/\/+$/, "");
  }
  // 无 webBaseUrl 时从 apiBaseUrl 推导：开发默认 API 3009 对应 Vite 5177；
  // 其余（含 SERVE_CLIENT 单端口生产）按同源处理，可在 config.json 显式配置 webBaseUrl 覆盖。
  try {
    const url = new URL(apiBaseUrl);
    if (url.port === "3009") {
      url.port = "5177";
      return url.toString().replace(/\/+$/, "");
    }
  } catch {
    // 非法 URL 时按原样使用，由后续请求报错。
  }
  return apiBaseUrl.replace(/\/+$/, "");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

function openBrowser(url: string): void {
  const manualHint = "Could not open a browser automatically. Open the URL above manually.";
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? null : "xdg-open";
  if (!command) {
    console.log(manualHint);
    return;
  }

  try {
    const child = spawn(command, [url], { stdio: "ignore", detached: true });
    child.once("error", () => console.log(manualHint));
    child.once("spawn", () => child.unref());
  } catch {
    console.log(manualHint);
  }
}

/**
 * Browser login flow: local callback server on 127.0.0.1 (random port) + PKCE,
 * exchanges the callback code for tokens and writes them to config.
 */
export async function browserLogin(): Promise<void> {
  const config = await readConfig();
  const { state, codeVerifier, challenge } = generatePkce();
  const webBaseUrl = resolveWebBaseUrl(config.apiBaseUrl, config.webBaseUrl);

  let finish!: (outcome: { ok: true } | { ok: false; error: Error }) => void;
  const finished = new Promise<{ ok: true } | { ok: false; error: Error }>((resolve) => {
    finish = resolve;
  });

  let timeoutHandle: NodeJS.Timeout | undefined;
  let onSigint: (() => void) | undefined;
  let settled = false;

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== "GET") {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }

      let pathname: string;
      let code: string | null;
      let callbackState: string | null;
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        pathname = url.pathname;
        code = url.searchParams.get("code");
        callbackState = url.searchParams.get("state");
      } catch {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("Bad request");
        return;
      }

      if (pathname !== CALLBACK_PATH) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }

      // Invalid state or missing code: reject and keep waiting for the real callback.
      if (!callbackState || !safeEqual(callbackState, state) || !code) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("Invalid callback");
        return;
      }

      if (settled) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      settled = true;

      try {
        const result = await apiRequest<{
          user: CurrentUser;
          accessToken: string;
          refreshToken: string;
        }>("/api/auth/cli/token", {
          method: "POST",
          body: JSON.stringify({ code, code_verifier: codeVerifier })
        });

        const latest = await readConfig();
        await writeConfig({
          ...latest,
          token: result.accessToken,
          refreshToken: result.refreshToken
        });

        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Blogus CLI</title></head><body><p>登录成功，可以关闭窗口</p></body></html>'
        );
        finish({ ok: true });
      } catch (err) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("Token exchange failed");
        finish({
          ok: false,
          error:
            err instanceof Error
              ? new Error(`Token exchange failed: ${err.message}`)
              : new Error("Token exchange failed")
        });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind local callback server");
  }
  const port = address.port;

  const cleanup = () => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    if (onSigint) {
      process.off("SIGINT", onSigint);
      onSigint = undefined;
    }
    server.close();
  };

  const redirect = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const authUrl =
    `${webBaseUrl}/cli-auth?state=${encodeURIComponent(state)}` +
    `&challenge=${encodeURIComponent(challenge)}&redirect=${encodeURIComponent(redirect)}`;

  console.log("Open this URL in your browser to log in:");
  console.log(authUrl);
  console.log(`Waiting for callback on ${redirect} (times out in 120s)…`);
  openBrowser(authUrl);

  timeoutHandle = setTimeout(() => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    finish({
      ok: false,
      error: new Error(`Login timed out after 120 seconds without a callback. Open this URL to retry: ${authUrl}`)
    });
  }, TIMEOUT_MS);

  onSigint = () => {
    settled = true;
    cleanup();
    console.error("\nLogin cancelled.");
    process.exit(1);
  };
  process.on("SIGINT", onSigint);

  let outcome: { ok: true } | { ok: false; error: Error };
  try {
    outcome = await finished;
  } finally {
    cleanup();
  }

  if (!outcome.ok) {
    throw outcome.error;
  }

  const whoami = await apiRequest<{ user: CurrentUser }>("/api/auth/whoami");
  console.log(`Logged in as ${whoami.user.email} (${whoami.user.role})`);
  console.log(JSON.stringify(whoami.user, null, 2));
}
