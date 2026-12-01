import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BooksIcon,
  GlobeIcon,
  LockSimpleIcon,
  PlusIcon,
  SignOutIcon,
  TrashIcon
} from "@phosphor-icons/react";
import type { CurrentUser, Space, SpaceVisibility } from "@blogus/shared";
import { logout, whoami } from "../lib/api";
import { createSpace, deleteSpace, listSpaces, updateSpace } from "../lib/spaces-api";
import { formatPostPageTitle } from "../lib/documentTitle";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { ToastView, useToast } from "../lib/toast";

export function AdminPage() {
  useDocumentTitle(formatPostPageTitle("管理后台"));
  const navigate = useNavigate();
  const { toasts, dismiss, notify } = useToast();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<SpaceVisibility>("private");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setLoading(true);
    Promise.all([whoami(), listSpaces()])
      .then(([userRes, spaceRes]) => {
        setUser(userRes.user);
        setSpaces(spaceRes.spaces);
      })
      .catch(() => {
        navigate("/login?redirect=/admin", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [navigate]);

  const handleLogout = async () => {
    await logout().catch(() => undefined);
    navigate("/login", { replace: true });
  };

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) {
      notify("请填写空间名称与路径标识（slug）", "error");
      return;
    }
    setCreating(true);
    try {
      const res = await createSpace({
        name: name.trim(),
        slug: slug.trim(),
        description: description.trim(),
        visibility
      });
      setSpaces((prev) => [...prev, res.space]);
      setName("");
      setSlug("");
      setDescription("");
      setVisibility("private");
      notify(`已创建空间 /${res.space.slug}`, "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "创建失败", "error");
    } finally {
      setCreating(false);
    }
  };

  const handleToggleVisibility = async (space: Space) => {
    const next: SpaceVisibility = space.visibility === "public" ? "private" : "public";
    try {
      const res = await updateSpace(space.id, { visibility: next });
      setSpaces((prev) => prev.map((s) => (s.id === space.id ? res.space : s)));
      notify(`「${space.name}」已切换为${next === "public" ? "公开" : "私有"}`, "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "更新失败", "error");
    }
  };

  const handleDeleteSpace = async (space: Space) => {
    if (!window.confirm(`确定删除空间「${space.name}」及其中所有文档与文件吗？此操作不可恢复。`)) {
      return;
    }
    try {
      await deleteSpace(space.id);
      setSpaces((prev) => prev.filter((s) => s.id !== space.id));
      notify(`已删除空间「${space.name}」`, "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "删除失败", "error");
    }
  };

  if (loading) {
    return (
      <div className="site-canvas flex min-h-[100dvh] items-center justify-center font-mono text-sm text-muted-foreground">
        加载管理后台...
      </div>
    );
  }

  return (
    <div className="site-canvas min-h-[100dvh] text-foreground">
      <header className="border-b border-border bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              title="返回首页"
            >
              <ArrowLeftIcon className="h-4 w-4" />
            </Link>
            <span className="text-sm font-semibold">文档空间管理</span>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="hidden text-muted-foreground sm:inline">{user?.email}</span>
            <Link
              to="/spaces"
              className="rounded-lg border border-border px-3 py-1.5 text-muted-foreground hover:text-foreground"
            >
              浏览知识库
            </Link>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-muted-foreground hover:border-destructive/50 hover:text-destructive"
            >
              <SignOutIcon className="h-3.5 w-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-8 px-6 py-8">
        {/* 新建空间表单 */}
        <section className="rounded-2xl border border-border bg-card/50 p-6">
          <h2 className="m-0 text-base font-semibold">新建文档空间</h2>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            文档编辑（Markdown / Lexical 富文本切换）、目录树管理与文件上传均在对应空间工作台内完成。
          </p>

          <form onSubmit={(e) => void handleCreateSpace(e)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="空间名称（如：产研文档）"
              className="h-9 rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-accent"
            />
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="路径 slug（如：eng）"
              className="h-9 rounded-lg border border-border bg-background px-3 font-mono text-sm outline-none focus:border-accent"
            />
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as SpaceVisibility)}
              className="h-9 rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-accent"
            >
              <option value="private">私有空间</option>
              <option value="public">公开空间</option>
            </select>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
            >
              <PlusIcon className="h-4 w-4" />
              {creating ? "创建中..." : "创建空间"}
            </button>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="空间简介（可选）"
              className="h-9 rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-accent sm:col-span-2 lg:col-span-4"
            />
          </form>
        </section>

        {/* 空间列表 */}
        <section className="rounded-2xl border border-border bg-card/50 p-6">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-base font-semibold">全部空间 ({spaces.length})</h2>
          </div>

          {spaces.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              <BooksIcon className="mx-auto h-8 w-8 opacity-50" />
              <p className="mt-2">还没有任何文档空间，请在上方创建一个。</p>
            </div>
          ) : (
            <div className="mt-4 divide-y divide-border">
              {spaces.map((space) => (
                <div
                  key={space.id}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {space.icon && <span>{space.icon}</span>}
                      <Link
                        to={`/spaces/${space.slug}`}
                        className="text-base font-medium text-foreground hover:text-accent"
                      >
                        {space.name}
                      </Link>
                      <span className="font-mono text-xs text-muted-foreground">/{space.slug}</span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          space.visibility === "public"
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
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
                    </div>
                    {space.description && (
                      <p className="m-0 mt-1 text-xs text-muted-foreground">{space.description}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleVisibility(space)}
                      className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:border-accent hover:text-foreground"
                    >
                      设为{space.visibility === "public" ? "私有" : "公开"}
                    </button>
                    <Link
                      to={`/spaces/${space.slug}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-primary/20"
                    >
                      进入工作台
                      <ArrowRightIcon className="h-3.5 w-3.5" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSpace(space)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      title="删除空间"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <ToastView toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
