import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  GearSixIcon,
  GlobeIcon,
  LockSimpleIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PlusIcon,
  SignOutIcon,
  SmileyIcon,
  SunIcon,
  XIcon
} from "@phosphor-icons/react";
import type { CurrentUser, Space, SpaceVisibility } from "@blogus/shared";
import { Footer } from "../components/Footer";
import {
  normalizeSpaceSlugPreview,
  PRESET_SPACE_ICONS,
  SpaceSettingsDialog
} from "../components/spaces/SpaceSettingsDialog";
import { siteConfig } from "../config/site";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useTheme } from "../hooks/useTheme";
import { logout, whoami } from "../lib/api";
import { formatPostPageTitle } from "../lib/documentTitle";
import { createSpace, listSpaces } from "../lib/spaces-api";
import { ToastView, useToast } from "../lib/toast";

function sortSpaces(list: Space[]): Space[] {
  return [...list].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
  );
}

export function AdminPage() {
  useDocumentTitle(formatPostPageTitle("知识库"));
  const navigate = useNavigate();
  const { theme, toggle: toggleTheme } = useTheme();
  const { toasts, dismiss, notify } = useToast();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | SpaceVisibility>("all");

  // 空间设置弹窗与新建空间弹窗
  const [editingSpace, setEditingSpace] = useState<Space | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newIcon, setNewIcon] = useState("");
  const [newVisibility, setNewVisibility] = useState<SpaceVisibility>("private");
  const [newIconPickerOpen, setNewIconPickerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const newIconPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([whoami(), listSpaces()])
      .then(([userRes, spacesRes]) => {
        setUser(userRes.user);
        setSpaces(spacesRes.spaces);
        setError(null);
      })
      .catch(() => {
        navigate("/login?redirect=/admin", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [navigate]);

  useEffect(() => {
    if (!createOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        if (newIconPickerOpen) {
          setNewIconPickerOpen(false);
          return;
        }
        setCreateOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createOpen, submitting, newIconPickerOpen]);

  useEffect(() => {
    if (!newIconPickerOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (newIconPopoverRef.current && !newIconPopoverRef.current.contains(e.target as Node)) {
        setNewIconPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [newIconPickerOpen]);

  const canManage = (space: Space) =>
    Boolean(user && (user.role === "admin" || user.id === space.ownerId));

  const counts = useMemo(() => {
    let pub = 0;
    let priv = 0;
    for (const s of spaces) {
      if (s.visibility === "public") pub += 1;
      else priv += 1;
    }
    return { all: spaces.length, public: pub, private: priv };
  }, [spaces]);

  const filteredSpaces = useMemo(() => {
    const q = query.trim().toLowerCase();
    return spaces.filter((space) => {
      if (visibilityFilter !== "all" && space.visibility !== visibilityFilter) {
        return false;
      }
      if (!q) return true;
      return `${space.name}\n${space.slug}\n${space.description}`.toLowerCase().includes(q);
    });
  }, [spaces, query, visibilityFilter]);

  const handleLogout = async () => {
    await logout().catch(() => undefined);
    navigate("/login", { replace: true });
  };

  const resetCreateForm = () => {
    setNewName("");
    setNewSlug("");
    setNewDescription("");
    setNewIcon("");
    setNewVisibility("private");
    setNewIconPickerOpen(false);
  };

  const normalizedNewSlug = normalizeSpaceSlugPreview(newSlug);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      notify("请填写空间名称", "error");
      return;
    }
    if (!normalizedNewSlug) {
      notify("路径仅支持英文字母、数字、- 与 _", "error");
      return;
    }
    setSubmitting(true);
    try {
      const res = await createSpace({
        name: newName.trim(),
        slug: normalizedNewSlug,
        description: newDescription.trim(),
        icon: newIcon.trim() || undefined,
        visibility: newVisibility
      });
      setSpaces((prev) => sortSpaces([...prev, res.space]));
      setCreateOpen(false);
      resetCreateForm();
      notify(`已创建「${res.space.name}」`, "success");
      navigate(`/spaces/${res.space.slug}`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "创建失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const resetFilters = () => {
    setQuery("");
    setVisibilityFilter("all");
  };

  return (
    <div className="site-canvas flex min-h-dvh flex-col text-foreground">
      <header className="sticky top-0 z-30 h-16 border-b border-border bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1180px] items-center justify-between px-6 lg:px-12">
          <Link className="site-nav-brand" to="/">
            <span className="site-nav-mark" aria-hidden="true" />
            <span>{siteConfig.name}</span>
          </Link>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
              title={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
              className="site-nav-icon"
            >
              {theme === "dark" ? (
                <SunIcon className="h-[17px] w-[17px]" />
              ) : (
                <MoonIcon className="h-[17px] w-[17px]" />
              )}
            </button>

            {user && (
              <span className="hidden text-sm text-muted-foreground sm:inline">{user.email}</span>
            )}

            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-sm text-muted-foreground transition hover:border-destructive/45 hover:text-destructive"
            >
              <SignOutIcon className="h-4 w-4" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1060px] flex-1 px-6 pt-12 pb-20 md:pt-16 lg:px-12">
        <header className="pb-8 md:pb-10">
          <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
            <h1 className="m-0 flex flex-wrap items-baseline gap-3.5 text-[clamp(2.2rem,4.5vw,3.4rem)] font-light leading-[1.06] tracking-[-0.025em] text-foreground">
              <span>知识库</span>
              <small className="font-mono text-sm font-normal tracking-[0.26em] text-dim-foreground">
                SPACES
              </small>
            </h1>

            <div className="flex flex-wrap items-center gap-5">
              {!loading && !error && spaces.length > 0 && (
                <label className="group flex w-full items-center gap-2 border-b border-border pb-1.5 transition-colors focus-within:border-accent sm:w-52">
                  <MagnifyingGlassIcon
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 text-dim-foreground transition-colors group-focus-within:text-accent"
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && query) {
                        e.preventDefault();
                        setQuery("");
                      }
                    }}
                    placeholder="搜索空间"
                    aria-label="搜索空间"
                    className="w-full min-w-0 bg-transparent text-sm text-foreground outline-none placeholder:text-dim-foreground/80 [&::-webkit-search-cancel-button]:hidden"
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="清空搜索词"
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-dim-foreground transition-colors hover:text-foreground"
                    >
                      <XIcon className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </label>
              )}

              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90"
              >
                <PlusIcon className="h-4 w-4" />
                新建空间
              </button>
            </div>
          </div>

          {!loading && !error && spaces.length > 0 && (
            <nav aria-label="按可见性筛选" className="mt-7 flex flex-wrap items-center gap-2">
              {(["all", "public", "private"] as const).map((item) => {
                const label = item === "all" ? "全部" : item === "public" ? "公开" : "私有";
                const active = visibilityFilter === item;
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setVisibilityFilter(item)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-sm transition-colors ${
                      active
                        ? "border-accent/55 bg-accent/[0.08] text-foreground"
                        : "border-border text-muted-foreground hover:border-border-2 hover:text-foreground"
                    }`}
                  >
                    <span>{label}</span>
                    <span className="font-mono text-xs text-dim-foreground tabular-nums">
                      {counts[item]}
                    </span>
                  </button>
                );
              })}
            </nav>
          )}
        </header>

        {loading ? (
          <div className="divide-y divide-border border-y border-border" aria-label="正在加载知识库">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="grid gap-2 py-5 sm:grid-cols-[11rem_1fr] sm:gap-6">
                <div className="h-4 w-24 animate-pulse rounded-xs bg-muted" />
                <div className="grid gap-2">
                  <div className="h-5 w-48 animate-pulse rounded-xs bg-muted" />
                  <div className="h-4 w-3/5 animate-pulse rounded-xs bg-muted/70" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <section role="alert" className="border-t border-border py-10">
            <div className="border-l-2 border-destructive pl-5">
              <h2 className="m-0 text-lg font-medium text-foreground">加载失败</h2>
              <p className="m-0 mt-1.5 text-sm leading-relaxed text-muted-foreground">{error}</p>
            </div>
          </section>
        ) : spaces.length === 0 ? (
          <section className="border-y border-border py-16 text-center">
            <h2 className="m-0 text-xl font-light tracking-tight text-foreground">暂无知识库</h2>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90"
            >
              <PlusIcon className="h-4 w-4" />
              新建空间
            </button>
          </section>
        ) : filteredSpaces.length === 0 ? (
          <section className="border-y border-border py-16 text-center">
            <p className="m-0 text-[15px] text-muted-foreground">没有匹配当前筛选条件的空间。</p>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 inline-flex items-center gap-1.5 border-b border-accent pb-1 text-sm text-accent transition-opacity hover:opacity-80"
            >
              重置筛选条件 →
            </button>
          </section>
        ) : (
          <div className="divide-y divide-border border-y border-border">
            {filteredSpaces.map((space) => {
              const description = space.description.trim();
              return (
                <div
                  key={space.id}
                  className="group relative flex items-center justify-between gap-4 py-5 transition-colors before:pointer-events-none before:absolute before:-inset-x-3 before:inset-y-0 before:rounded-md before:bg-foreground/[0.022] before:opacity-0 before:transition-opacity hover:before:opacity-100 focus-within:before:opacity-100 dark:before:bg-foreground/[0.032]"
                >
                  <Link
                    to={`/spaces/${space.slug}`}
                    className="flex min-w-0 flex-1 flex-col gap-1.5 no-underline after:absolute after:inset-0 after:content-[''] focus-visible:outline-none sm:grid sm:grid-cols-[11rem_1fr] sm:items-baseline sm:gap-6"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2 font-mono text-sm text-dim-foreground transition-colors duration-300 group-hover:text-accent">
                      {space.visibility === "public" ? (
                        <GlobeIcon
                          className="h-4 w-4 shrink-0 text-ok"
                          aria-label="公开空间"
                        />
                      ) : (
                        <LockSimpleIcon
                          className="h-4 w-4 shrink-0 text-dim-foreground"
                          aria-label="私有空间"
                        />
                      )}
                      <span className="truncate">/{space.slug}</span>
                    </span>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5 transition-transform duration-300 sm:group-hover:translate-x-0.5">
                        {space.icon && (
                          <span className="shrink-0 text-lg leading-none">{space.icon}</span>
                        )}
                        <h2 className="m-0 truncate text-[18px] font-normal leading-[1.45] tracking-[-0.01em] text-foreground md:text-[19.5px]">
                          {space.name}
                        </h2>
                      </div>

                      {description ? (
                        <p className="m-0 mt-1 line-clamp-1 max-w-[62ch] text-sm leading-relaxed text-muted-foreground">
                          {description}
                        </p>
                      ) : null}
                    </div>
                  </Link>

                  <div className="flex shrink-0 items-center gap-2.5">
                    {canManage(space) && (
                      <button
                        type="button"
                        onClick={() => setEditingSpace(space)}
                        className="relative z-10 inline-flex h-8 w-8 items-center justify-center rounded-lg text-dim-foreground transition hover:bg-muted hover:text-foreground"
                        title="空间设置"
                        aria-label={`${space.name} 空间设置`}
                      >
                        <GearSixIcon className="h-4 w-4" />
                      </button>
                    )}

                    <span
                      aria-hidden="true"
                      className="pointer-events-none hidden font-mono text-sm text-dim-foreground transition-all duration-300 group-hover:translate-x-1 group-hover:text-accent sm:inline-block"
                    >
                      →
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <Footer />

      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={() => {
            if (!submitting) {
              setCreateOpen(false);
              setNewIconPickerOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-space-title"
            className="flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-2xl border border-border bg-background shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-3">
              <h2 id="create-space-title" className="m-0 text-lg font-semibold text-foreground">
                新建空间
              </h2>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setCreateOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50"
                aria-label="关闭"
              >
                <XIcon className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleCreate(e)}
              className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pt-1 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6"
            >
              {/* 图标 + 名称 */}
              <div className="space-y-1.5">
                <label htmlFor="create-space-name" className="block text-sm text-muted-foreground">
                  名称
                </label>
                <div className="flex items-center gap-2.5">
                  <div ref={newIconPopoverRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setNewIconPickerOpen((v) => !v)}
                      title="设置图标"
                      aria-label="设置图标"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card/50 text-xl transition hover:border-accent"
                    >
                      {newIcon.trim() ? (
                        <span>{newIcon.trim()}</span>
                      ) : (
                        <SmileyIcon className="h-5 w-5 text-muted-foreground" />
                      )}
                    </button>

                    {newIconPickerOpen && (
                      <div className="absolute top-12 left-0 z-20 w-56 rounded-xl border border-border bg-background p-3 shadow-xl">
                        <div className="grid grid-cols-4 gap-1.5">
                          {PRESET_SPACE_ICONS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => {
                                setNewIcon(emoji);
                                setNewIconPickerOpen(false);
                              }}
                              className={`inline-flex h-10 w-full items-center justify-center rounded-lg text-lg transition ${
                                newIcon.trim() === emoji
                                  ? "bg-accent/15 ring-1 ring-accent"
                                  : "hover:bg-muted"
                              }`}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                        <div className="mt-2.5 flex items-center gap-2 border-t border-border/70 pt-2.5">
                          <input
                            value={newIcon}
                            onChange={(e) => setNewIcon(e.target.value)}
                            maxLength={64}
                            placeholder="输入 Emoji"
                            className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none focus:border-accent"
                          />
                          {newIcon.trim() && (
                            <button
                              type="button"
                              onClick={() => {
                                setNewIcon("");
                                setNewIconPickerOpen(false);
                              }}
                              className="shrink-0 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              清除
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <input
                    id="create-space-name"
                    required
                    autoFocus
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    maxLength={160}
                    placeholder="空间名称"
                    className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-accent"
                  />
                </div>
              </div>

              {/* 路径 */}
              <div className="space-y-1.5">
                <label htmlFor="create-space-slug" className="block text-sm text-muted-foreground">
                  路径
                </label>
                <div className="flex h-10 items-center overflow-hidden rounded-lg border border-border bg-background focus-within:border-accent">
                  <span className="select-none border-r border-border bg-muted/40 px-3 py-2 font-mono text-sm text-muted-foreground">
                    /
                  </span>
                  <input
                    id="create-space-slug"
                    required
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    maxLength={120}
                    placeholder="eng"
                    className="h-full min-w-0 flex-1 bg-transparent px-3 font-mono text-sm text-foreground outline-none"
                  />
                </div>
                {newSlug.trim() && !normalizedNewSlug && (
                  <p className="m-0 text-sm text-destructive">仅支持英文字母、数字、- 与 _</p>
                )}
              </div>

              {/* 简介 */}
              <label className="block space-y-1.5">
                <span className="block text-sm text-muted-foreground">简介</span>
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="选填"
                  className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none transition focus:border-accent"
                />
              </label>

              {/* 访问权限 */}
              <div className="flex items-center justify-between gap-4 pt-0.5">
                <span className="text-sm text-muted-foreground">访问权限</span>
                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1">
                  <button
                    type="button"
                    onClick={() => setNewVisibility("private")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${
                      newVisibility === "private"
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <LockSimpleIcon className="h-4 w-4" />
                    私有
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewVisibility("public")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${
                      newVisibility === "public"
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <GlobeIcon className="h-4 w-4" />
                    公开
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setCreateOpen(false)}
                  className="h-9 rounded-lg px-4 text-sm text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting || !newName.trim() || !normalizedNewSlug}
                  className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? "创建中…" : "创建"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <SpaceSettingsDialog
        space={editingSpace}
        onClose={() => setEditingSpace(null)}
        onSaved={(updated) => {
          setSpaces((prev) => sortSpaces(prev.map((s) => (s.id === updated.id ? updated : s))));
          setEditingSpace(null);
        }}
        onDeleted={(deleted) => {
          setSpaces((prev) => prev.filter((s) => s.id !== deleted.id));
          setEditingSpace(null);
        }}
        notify={notify}
      />

      <ToastView toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
