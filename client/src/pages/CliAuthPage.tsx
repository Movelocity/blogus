import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { CurrentUser } from "@blogus/shared";
import { cliAuthorize, refreshSession, whoami } from "../lib/api";

/** 仅允许 http://127.0.0.1:<1-65535>；拒绝 0.0.0.0、localhost、https 与其它域名。 */
function validateRedirect(redirect: string): string | null {
  let url: URL;
  try {
    url = new URL(redirect);
  } catch {
    return "redirect 不是合法的 URL。";
  }
  if (url.protocol !== "http:") {
    return "redirect 仅允许 http://127.0.0.1:<端口>，不接受 https 或其它协议。";
  }
  if (url.hostname !== "127.0.0.1") {
    return "redirect 仅允许 127.0.0.1，不接受 0.0.0.0、localhost 或其它域名。";
  }
  // URL 里省略端口时按 http 默认 80 解析
  const port = url.port === "" ? 80 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return "redirect 端口必须在 1-65535 之间。";
  }
  return null;
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

/**
 * CLI 浏览器登录确认页：不套 BlogLayout，自带最小布局。
 * 不自动授权，需用户点击确认后才调用 authorize。
 */
export function CliAuthPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const state = searchParams.get("state");
  const challenge = searchParams.get("challenge");
  const redirect = searchParams.get("redirect");

  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // 参数缺失或 redirect 非法：直接错误态，不发请求、不查登录态
  const paramError = (() => {
    if (!state || !challenge || !redirect) {
      return "授权链接不完整：缺少 state、challenge 或 redirect 参数。";
    }
    return validateRedirect(redirect);
  })();

  // 判定登录态：先 refreshSession 探明，再 whoami 取用户；匿名时不直接调 whoami 以免触发 session-expired
  useEffect(() => {
    if (paramError) return;
    let cancelled = false;
    // LoginPage 仅接受以 / 开头的路径；pathname+search 保留全部 query，登录后可回到本页
    const doRedirectToLogin = () => {
      const current = `${window.location.pathname}${window.location.search}`;
      navigate(`/login?redirect=${encodeURIComponent(current)}`, { replace: true });
    };
    (async () => {
      const refreshed = await refreshSession();
      if (cancelled) return;
      if (!refreshed) {
        doRedirectToLogin();
        return;
      }
      try {
        const { user } = await whoami();
        if (cancelled) return;
        setCurrentUser(user);
        setAuthReady(true);
      } catch {
        if (!cancelled) doRedirectToLogin();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [paramError, navigate]);

  async function handleConfirm() {
    if (!state || !challenge || !redirect || paramError) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const { code } = await cliAuthorize(state, challenge);
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", state);
      window.location.href = callback.href;
    } catch (cause) {
      setSubmitError(errorMessage(cause, "授权失败，请重试"));
      setSubmitting(false);
    }
  }

  function handleCancel() {
    navigate("/", { replace: true });
  }

  if (paramError) {
    return (
      <div className="grid min-h-screen place-items-center bg-background p-4">
        <section className="w-full max-w-md border border-foreground/10 bg-muted/40 p-8">
          <p className="m-0 font-mono text-xs tracking-widest uppercase text-muted-foreground">
            Blogus CLI
          </p>
          <h1 className="m-0 mt-3 font-display text-2xl font-bold tracking-tight text-foreground">
            无法完成授权
          </h1>
          <p className="m-0 mt-4 font-mono text-sm leading-6 text-destructive" role="alert">
            {paramError}
          </p>
          <button
            className="mt-6 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-primary-foreground transition hover:bg-primary/90 active:scale-[0.98]"
            type="button"
            onClick={handleCancel}
          >
            返回首页
          </button>
        </section>
      </div>
    );
  }

  if (!authReady || !currentUser) {
    return (
      <div className="grid min-h-screen place-items-center bg-background p-4">
        <div
          aria-label="页面加载中"
          className="flex items-center gap-3 font-mono text-sm text-muted-foreground"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          检查登录状态...
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen place-items-center bg-background p-4">
      <section className="w-full max-w-md border border-foreground/10 bg-muted/40 p-8">
        <p className="m-0 font-mono text-xs tracking-widest uppercase text-muted-foreground">
          Blogus CLI
        </p>
        <h1 className="m-0 mt-3 font-display text-2xl font-bold tracking-tight text-foreground">
          授权确认
        </h1>
        <p className="m-0 mt-4 text-sm leading-6 text-muted-foreground">
          将授权 <span className="font-mono text-foreground">blogus-cli</span> 访问你的账号
        </p>
        <dl className="m-0 mt-6 grid gap-2 border border-foreground/10 bg-background p-4">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="font-mono text-xs text-muted-foreground">当前账号</dt>
            <dd className="m-0 truncate font-mono text-sm text-foreground" title={currentUser.email}>
              {currentUser.email}
            </dd>
          </div>
          {currentUser.name ? (
            <div className="flex items-baseline justify-between gap-4">
              <dt className="font-mono text-xs text-muted-foreground">昵称</dt>
              <dd className="m-0 truncate text-sm text-foreground" title={currentUser.name}>
                {currentUser.name}
              </dd>
            </div>
          ) : null}
        </dl>
        {submitError ? (
          <p className="m-0 mt-4 font-mono text-sm text-destructive" role="alert">
            {submitError}
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            className="inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-primary-foreground transition hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={submitting}
            type="button"
            onClick={() => void handleConfirm()}
          >
            {submitting ? "授权中..." : "确认授权"}
          </button>
          <button
            className="inline-flex items-center gap-2 rounded-full border border-foreground/20 px-6 py-2.5 text-sm font-bold text-foreground transition hover:bg-muted active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={submitting}
            type="button"
            onClick={handleCancel}
          >
            取消
          </button>
        </div>
        <p className="m-0 mt-4 font-mono text-xs leading-5 text-muted-foreground">
          仅在你点击「确认授权」后才会签发一次性授权码。
        </p>
      </section>
    </div>
  );
}
