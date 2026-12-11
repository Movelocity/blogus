import { FormEvent, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowRight, Eye, EyeSlash } from "@phosphor-icons/react";
import { getSystemStatus, login, register } from "../lib/api";

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get("redirect") || "/admin";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialized, setInitialized] = useState(true);

  const nicknameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    getSystemStatus()
      .then(({ initialized: init }) => {
        if (active) setInitialized(init);
      })
      .catch(() => {
        if (active) setInitialized(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const isRegister = !initialized;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (isRegister) {
        await register({ email, password, name: name.trim() || undefined });
      } else {
        await login({ email, password });
      }
      navigate(redirectTo.startsWith("/") ? redirectTo : "/admin");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : isRegister ? "注册失败" : "登录失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="grid border border-foreground/10 lg:min-h-[72vh] lg:grid-cols-2">
      {/* 左侧品牌面板：延续 Landing 的大字排版与 accent 铺色 */}
      <div className="flex flex-col justify-between gap-10 bg-accent p-8 text-accent-foreground lg:p-16">
        <span className="font-mono text-xs tracking-widest uppercase">
          {isRegister ? "首次设置" : "管理后台"}
        </span>
        <h1 className="m-0 max-w-md font-display text-[clamp(2.75rem,5vw,4.5rem)] font-bold leading-[1.02] tracking-tight">
          {isRegister ? "从这里开始。" : "Login"}
        </h1>
        <p className="m-0 hidden max-w-xs font-mono text-sm leading-6 opacity-80 lg:block">
          Keep it simple, keep it runnable.
        </p>
      </div>

      {/* 右侧表单列：保持原排版，优化移动端触控热区、显式 label 与输入法直弹 */}
      <div className="flex flex-col justify-center p-8 lg:p-16">
        <form className="grid gap-7" onSubmit={handleSubmit}>
          <h2 className="m-0 font-display text-2xl font-bold tracking-tight text-foreground">
            {isRegister ? "注册管理员账号" : "登录"}
          </h2>
          {isRegister ? (
            <p className="m-0 -mt-4 text-sm text-muted-foreground">
              系统尚未初始化，先创建第一个管理员账号。
            </p>
          ) : null}
          {isRegister ? (
            <div
              className="grid gap-2"
              onClick={(e) => {
                if (e.target !== nicknameRef.current) nicknameRef.current?.focus();
              }}
            >
              <label htmlFor="login-nickname" className="font-mono text-xs text-muted-foreground">
                昵称（可选）
              </label>
              <input
                ref={nicknameRef}
                id="login-nickname"
                autoComplete="nickname"
                enterKeyHint="next"
                className="w-full appearance-none rounded-none border-b border-foreground/20 bg-transparent py-3 text-base text-foreground outline-none transition-colors touch-manipulation placeholder:text-muted-foreground focus:border-accent"
                name="nickname"
                placeholder="你的昵称"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    emailRef.current?.focus();
                  }
                }}
              />
            </div>
          ) : null}
          <div
            className="grid gap-2"
            onClick={(e) => {
              if (e.target !== emailRef.current) emailRef.current?.focus();
            }}
          >
            <label htmlFor="login-email" className="font-mono text-xs text-muted-foreground">
              邮箱
            </label>
            <input
              ref={emailRef}
              id="login-email"
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              className="w-full appearance-none rounded-none border-b border-foreground/20 bg-transparent py-3 text-base text-foreground outline-none transition-colors touch-manipulation placeholder:text-muted-foreground focus:border-accent"
              name="email"
              placeholder="you@example.com"
              required
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !password) {
                  event.preventDefault();
                  passwordRef.current?.focus();
                }
              }}
            />
          </div>
          <div
            className="grid gap-2"
            onClick={(e) => {
              if (
                e.target !== passwordRef.current &&
                !(e.target instanceof Element && e.target.closest("button"))
              ) {
                passwordRef.current?.focus();
              }
            }}
          >
            <label htmlFor="login-password" className="font-mono text-xs text-muted-foreground">
              密码
            </label>
            <div className="relative">
              <input
                ref={passwordRef}
                id="login-password"
                autoComplete={isRegister ? "new-password" : "current-password"}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                className="w-full appearance-none rounded-none border-b border-foreground/20 bg-transparent py-3 pr-9 text-base text-foreground outline-none transition-colors touch-manipulation placeholder:text-muted-foreground focus:border-accent"
                name="password"
                placeholder={isRegister ? "至少 8 位" : "输入密码"}
                required
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              {password.length > 0 ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-0 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-foreground"
                >
                  {showPassword ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              ) : null}
            </div>
          </div>
          <button
            className="mt-1 inline-flex items-center gap-2 self-start rounded-full bg-primary px-8 py-3.5 text-sm font-bold text-primary-foreground transition touch-manipulation hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={loading}
            type="submit"
          >
            {loading ? (isRegister ? "注册中..." : "登录中...") : isRegister ? "创建账号" : "进入后台"}
            <ArrowRight size={16} weight="bold" aria-hidden />
          </button>
          {error ? (
            <p className="m-0 font-mono text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  );
}
