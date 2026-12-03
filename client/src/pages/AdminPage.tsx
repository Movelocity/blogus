import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  ArrowLeftIcon,
  BooksIcon,
  GearSixIcon,
  GlobeIcon,
  LockSimpleIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SignOutIcon,
  XIcon
} from "@phosphor-icons/react";
import type { CurrentUser, Space, SpaceVisibility } from "@blogus/shared";
import { logout, whoami } from "../lib/api";
import { createSpace, listSpaces, updateSpace } from "../lib/spaces-api";
import {
  getSpaceGradient,
  normalizeSpaceSlugPreview,
  SpaceSettingsDialog
} from "../components/spaces/SpaceSettingsDialog";
import { formatPostPageTitle } from "../lib/documentTitle";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { ToastView, useToast } from "../lib/toast";

function sortSpaces(list: Space[]): Space[] {
  return [...list].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
  );
}

export function AdminPage() {
  useDocumentTitle(formatPostPageTitle("知识库管理"));
  const navigate = useNavigate();
  const { toasts, dismiss, notify } = useToast();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | SpaceVisibility>("all");

  // 新建知识库弹窗与空间设置弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [editingSpace, setEditingSpace] = useState<Space | null>(null);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newIcon, setNewIcon] = useState("");
  const [newVisibility, setNewVisibility] = useState<SpaceVisibility>("private");
  const [submitting, setSubmitting] = useState(false);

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

  const canManage = (space: Space) =>
    Boolean(user && (user.role === "admin" || user.id === space.ownerId));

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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedSlug = normalizeSpaceSlugPreview(newSlug);
    if (!newName.trim() || !normalizedSlug) {
      notify("请填写空间名称，并使用字母、数字、连字符或下划线作为路径标识", "error");
      return;
    }
    setSubmitting(true);
    try {
      const res = await createSpace({
        name: newName.trim(),
        slug: normalizedSlug,
        description: newDescription.trim(),
        icon: newIcon.trim() || undefined,
        visibility: newVisibility
      });
      setSpaces((prev) => sortSpaces([...prev, res.space]));
      setCreateOpen(false);
      setNewName("");
      setNewSlug("");
      setNewDescription("");
      setNewIcon("");
      setNewVisibility("private");
      notify(`已创建空间「${res.space.name}」`, "success");
      navigate(`/spaces/${res.space.slug}`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "创建失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleVisibility = async (space: Space) => {
    const next: SpaceVisibility = space.visibility === "public" ? "private" : "public";
    try {
      const res = await updateSpace(space.id, { visibility: next });
      setSpaces((prev) => prev.map((s) => (s.id === space.id ? res.space : s)));
      notify(`「${space.name}」已切换为${next === "public" ? "公开" : "私有"}`, "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "权限更新失败", "error");
    }
  };

  return (
    <div className="site-canvas min-h-[100dvh] text-foreground">
      <header className="sticky top-0 z-30 border-b border-border/70 bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1120px] items-center justify-between px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeftIcon className="h-4 w-4" />
            <span>返回首页</span>
          </Link>

          <div className="flex items-center gap-3 text-xs">
            {user && <span className="hidden text-muted-foreground sm:inline">{user.email}</span>}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-muted-foreground transition hover:border-destructive/50 hover:text-destructive"
            >
              <SignOutIcon className="h-3.5 w-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1120px] px-6 py-10 md:py-12">
        <header className="pb-8 md:pb-10">
          <p className="m-0 font-mono text-[11.5px] uppercase tracking-[0.42em] text-accent">
            KNOWLEDGE SPACES
          </p>

          <div className="mt-4 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
            <div>
              <h1 className="m-0 flex flex-wrap items-baseline gap-3.5 text-[clamp(2.2rem,4.5vw,3.4rem)] font-light leading-[1.06] tracking-[-0.025em] text-foreground">
                <span>知识库</span>
                <small className="font-mono text-[clamp(12px,1.05vw,14px)] font-normal tracking-[0.26em] text-dim-foreground">
                  SPACES
                </small>
              </h1>
              <p className="m-0 mt-3 max-w-lg text-[14.5px] leading-relaxed text-muted-foreground">
                按文档空间组织结构化知识、图片与文件，统一配置公开或私有权限。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="relative flex items-center">
                <MagnifyingGlassIcon className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索知识库..."
                  className="h-9 w-52 rounded-full border border-border bg-background/60 pl-9 pr-3 text-sm text-foreground outline-none transition focus:border-accent"
                />
              </label>

              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90"
              >
                <PlusIcon className="h-4 w-4" />
                新建知识库
              </button>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            {(["all", "public", "private"] as const).map((item) => {
              const label = item === "all" ? "全部" : item === "public" ? "公开空间" : "私有空间";
              const active = visibilityFilter === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => setVisibilityFilter(item)}
                  className={`rounded-full border px-3.5 py-1 text-xs font-medium transition ${
                    active
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </header>

        {loading ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-52 animate-pulse rounded-2xl border border-border bg-muted/30" />
            ))}
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-sm text-destructive">
            {error}
          </div>
        ) : filteredSpaces.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-20 text-center">
            <BooksIcon className="h-10 w-10 text-muted-foreground/60" />
            <p className="mt-3 text-base font-medium text-foreground">暂无知识库</p>
            <p className="mt-1 text-sm text-muted-foreground">
              点击右上角「新建知识库」创建你的第一个文档空间。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredSpaces.map((space) => {
              const hasCover = Boolean(space.coverImageUrl);
              return (
                <div
                  key={space.id}
                  className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card/60 transition hover:border-accent/60 hover:shadow-lg"
                >
                  <Link
                    to={`/spaces/${space.slug}`}
                    className={`relative flex h-32 flex-col justify-between bg-gradient-to-br p-5 ${getSpaceGradient(space.slug)}`}
                    style={
                      hasCover
                        ? {
                            backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0.38), rgba(0,0,0,0.68)), url(${space.coverImageUrl})`,
                            backgroundSize: "cover",
                            backgroundPosition: "center"
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                          hasCover
                            ? space.visibility === "public"
                              ? "bg-emerald-500/30 text-emerald-200"
                              : "bg-amber-500/30 text-amber-200"
                            : space.visibility === "public"
                              ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300"
                              : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {space.visibility === "public" ? (
                          <>
                            <GlobeIcon className="h-3 w-3" /> 公开
                          </>
                        ) : (
                          <>
                            <LockSimpleIcon className="h-3 w-3" /> 私有
                          </>
                        )}
                      </span>
                      <span
                        className={`font-mono text-[11px] ${
                          hasCover ? "text-white/80" : "text-muted-foreground"
                        }`}
                      >
                        /{space.slug}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {space.icon && <span className="text-xl">{space.icon}</span>}
                      <h2
                        className={`m-0 line-clamp-1 text-lg font-semibold transition ${
                          hasCover
                            ? "text-white drop-shadow-xs group-hover:opacity-90"
                            : "text-foreground group-hover:text-accent"
                        }`}
                      >
                        {space.name}
                      </h2>
                    </div>
                  </Link>

                  <div className="flex flex-1 flex-col justify-between gap-4 p-5">
                    <p className="m-0 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
                      {space.description || "暂无空间简介"}
                    </p>

                    <div className="flex items-center justify-between border-t border-border/60 pt-3">
                      <Link
                        to={`/spaces/${space.slug}`}
                        className="text-xs font-medium text-accent hover:underline"
                      >
                        进入空间 →
                      </Link>

                      {canManage(space) && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleVisibility(space)}
                            className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-accent hover:text-foreground"
                            title="切换公开/私有权限"
                          >
                            设为{space.visibility === "public" ? "私有" : "公开"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSpace(space)}
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-accent hover:text-foreground"
                            title="编辑空间基本信息与设置"
                          >
                            <GearSixIcon className="h-3.5 w-3.5" />
                            设置
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-border bg-background p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-lg font-semibold text-foreground">新建文档空间</h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreate(e)} className="mt-5 grid gap-4">
              <label className="grid gap-1.5 text-sm">
                <span className="text-muted-foreground">空间名称 *</span>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="例如：研发文档"
                  className="h-10 rounded-lg border border-border bg-background px-3 text-foreground outline-none focus:border-accent"
                />
              </label>

              <label className="grid gap-1.5 text-sm">
                <span className="text-muted-foreground">路径标识（slug，用于 URL 与 CLI）*</span>
                <input
                  required
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="例如：eng"
                  className="h-10 rounded-lg border border-border bg-background px-3 font-mono text-foreground outline-none focus:border-accent"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="grid gap-1.5 text-sm">
                  <span className="text-muted-foreground">图标（可选 Emoji）</span>
                  <input
                    value={newIcon}
                    onChange={(e) => setNewIcon(e.target.value)}
                    placeholder="📚"
                    className="h-10 rounded-lg border border-border bg-background px-3 text-foreground outline-none focus:border-accent"
                  />
                </label>

                <label className="grid gap-1.5 text-sm">
                  <span className="text-muted-foreground">访问权限</span>
                  <select
                    value={newVisibility}
                    onChange={(e) => setNewVisibility(e.target.value as SpaceVisibility)}
                    className="h-10 rounded-lg border border-border bg-background px-3 text-foreground outline-none focus:border-accent"
                  >
                    <option value="private">私有（仅登录可见）</option>
                    <option value="public">公开（全网可读）</option>
                  </select>
                </label>
              </div>

              <label className="grid gap-1.5 text-sm">
                <span className="text-muted-foreground">简介</span>
                <textarea
                  rows={3}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="简单描述这个空间用来存放什么文档与资源..."
                  className="rounded-lg border border-border bg-background p-3 text-foreground outline-none focus:border-accent"
                />
              </label>

              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground hover:text-foreground"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                >
                  {submitting ? "创建中..." : "创建空间"}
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
