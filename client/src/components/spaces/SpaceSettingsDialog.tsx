import { useEffect, useRef, useState } from "react";
import {
  CaretDownIcon,
  CaretRightIcon,
  GlobeIcon,
  LockSimpleIcon,
  SmileyIcon,
  TrashIcon,
  UploadSimpleIcon,
  XIcon
} from "@phosphor-icons/react";
import type { Space, SpaceVisibility } from "@blogus/shared";
import { deleteSpace, updateSpace, uploadSpaceAsset } from "../../lib/spaces-api";

export const SPACE_CARD_GRADIENTS = [
  "from-sky-500/20 via-indigo-500/15 to-transparent",
  "from-emerald-500/20 via-teal-500/15 to-transparent",
  "from-amber-500/20 via-orange-500/15 to-transparent",
  "from-violet-500/20 via-fuchsia-500/15 to-transparent",
  "from-rose-500/20 via-pink-500/15 to-transparent",
  "from-cyan-500/20 via-blue-500/15 to-transparent"
];

export function getSpaceGradient(slug: string): string {
  let hash = 0;
  for (let i = 0; i < slug.length; i += 1) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  }
  return SPACE_CARD_GRADIENTS[hash % SPACE_CARD_GRADIENTS.length];
}

export function normalizeSpaceSlugPreview(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const PRESET_ICONS = ["📚", "💡", "🛠️", "📝", "🗂️", "🌱", "🔬", "🎨"];

export interface SpaceSettingsDialogProps {
  space: Space | null;
  onClose: () => void;
  onSaved: (updated: Space, previousSlug: string) => void;
  onDeleted: (deleted: Space) => void;
  notify: (message: string, tone?: "info" | "success" | "error") => void;
  lockSlugChange?: boolean;
}

export function SpaceSettingsDialog({
  space,
  onClose,
  onSaved,
  onDeleted,
  notify,
  lockSlugChange = false
}: SpaceSettingsDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [icon, setIcon] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<SpaceVisibility>("private");
  const [coverImageUrl, setCoverImageUrl] = useState("");
  const [sortOrder, setSortOrder] = useState("0");

  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const coverFileInputRef = useRef<HTMLInputElement | null>(null);
  const iconPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!space) return;
    setName(space.name);
    setSlug(space.slug);
    setIcon(space.icon ?? "");
    setDescription(space.description ?? "");
    setVisibility(space.visibility);
    setCoverImageUrl(space.coverImageUrl ?? "");
    setSortOrder(String(space.sortOrder ?? 0));
    setIconPickerOpen(false);
    setMoreOpen(false);
    setConfirmDeleteOpen(false);
  }, [space]);

  const busy = saving || uploadingCover || deleting;

  useEffect(() => {
    if (!space) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        if (iconPickerOpen) {
          setIconPickerOpen(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [space, busy, iconPickerOpen, onClose]);

  useEffect(() => {
    if (!iconPickerOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (iconPopoverRef.current && !iconPopoverRef.current.contains(e.target as Node)) {
        setIconPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [iconPickerOpen]);

  if (!space) return null;

  const normalizedSlug = normalizeSpaceSlugPreview(slug);
  const parsedSortOrder = Number.parseInt(sortOrder, 10);
  const validSortOrder =
    Number.isFinite(parsedSortOrder) && parsedSortOrder >= 0 && parsedSortOrder <= 1_000_000
      ? parsedSortOrder
      : null;

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("请选择图片文件", "error");
      return;
    }

    setUploadingCover(true);
    try {
      const res = await uploadSpaceAsset(space.id, file);
      setCoverImageUrl(res.asset.url);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "封面上传失败", "error");
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      notify("请填写空间名称", "error");
      return;
    }
    if (!normalizedSlug) {
      setMoreOpen(true);
      notify("路径仅支持英文字母、数字、- 与 _", "error");
      return;
    }
    if (validSortOrder === null) {
      setMoreOpen(true);
      notify("排序需为 0 ~ 1000000 的整数", "error");
      return;
    }

    setSaving(true);
    const previousSlug = space.slug;
    try {
      const res = await updateSpace(space.id, {
        name: trimmedName,
        slug: lockSlugChange ? space.slug : normalizedSlug,
        description: description.trim(),
        icon: icon.trim() ? icon.trim() : null,
        coverImageUrl: coverImageUrl.trim() ? coverImageUrl.trim() : null,
        visibility,
        sortOrder: validSortOrder
      });
      notify(`已保存「${res.space.name}」`, "success");
      onSaved(res.space, previousSlug);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    try {
      await deleteSpace(space.id);
      notify(`已删除「${space.name}」`, "success");
      onDeleted(space);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "删除失败", "error");
    } finally {
      setDeleting(false);
    }
  };

  const hasCover = Boolean(coverImageUrl.trim());

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="space-settings-title"
        className="flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-2xl border border-border bg-background shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-3">
          <h2 id="space-settings-title" className="m-0 text-lg font-semibold text-foreground">
            空间设置
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50"
            aria-label="关闭"
          >
            <XIcon className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pt-1 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6"
        >
          {/* 图标 + 名称 */}
          <div className="space-y-1.5">
            <label htmlFor="space-name-input" className="block text-sm text-muted-foreground">
              名称
            </label>
            <div className="flex items-center gap-2.5">
              <div ref={iconPopoverRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setIconPickerOpen((v) => !v)}
                  title="设置图标"
                  aria-label="设置图标"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card/50 text-xl transition hover:border-accent"
                >
                  {icon.trim() ? (
                    <span>{icon.trim()}</span>
                  ) : (
                    <SmileyIcon className="h-5 w-5 text-muted-foreground" />
                  )}
                </button>

                {iconPickerOpen && (
                  <div className="absolute top-12 left-0 z-20 w-56 rounded-xl border border-border bg-background p-3 shadow-xl">
                    <div className="grid grid-cols-4 gap-1.5">
                      {PRESET_ICONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => {
                            setIcon(emoji);
                            setIconPickerOpen(false);
                          }}
                          className={`inline-flex h-10 w-full items-center justify-center rounded-lg text-lg transition ${
                            icon.trim() === emoji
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
                        value={icon}
                        onChange={(e) => setIcon(e.target.value)}
                        maxLength={64}
                        placeholder="输入 Emoji"
                        className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none focus:border-accent"
                      />
                      {icon.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            setIcon("");
                            setIconPickerOpen(false);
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
                id="space-name-input"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={160}
                placeholder="空间名称"
                className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-accent"
              />
            </div>
          </div>

          {/* 简介 */}
          <label className="block space-y-1.5">
            <span className="block text-sm text-muted-foreground">简介</span>
            <textarea
              rows={3}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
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
                onClick={() => setVisibility("private")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${
                  visibility === "private"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <LockSimpleIcon className="h-4 w-4" />
                私有
              </button>
              <button
                type="button"
                onClick={() => setVisibility("public")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${
                  visibility === "public"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <GlobeIcon className="h-4 w-4" />
                公开
              </button>
            </div>
          </div>

          {/* 折叠：更多设置 */}
          <div className="border-t border-border/70 pt-3">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 py-1 text-sm text-muted-foreground transition hover:text-foreground"
            >
              {moreOpen ? (
                <CaretDownIcon className="h-4 w-4" />
              ) : (
                <CaretRightIcon className="h-4 w-4" />
              )}
              更多设置
            </button>

            {moreOpen && (
              <div className="mt-3 space-y-4">
                {/* 封面图 */}
                <div className="space-y-2">
                  <input
                    ref={coverFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleCoverUpload(e)}
                  />
                  {hasCover ? (
                    <div
                      className="relative flex h-28 items-end justify-end gap-2 rounded-xl border border-border bg-cover bg-center p-2.5"
                      style={{ backgroundImage: `url(${coverImageUrl.trim()})` }}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => coverFileInputRef.current?.click()}
                        className="rounded-lg bg-black/65 px-3 py-1.5 text-sm text-white backdrop-blur-xs transition hover:bg-black/80 disabled:opacity-50"
                      >
                        {uploadingCover ? "上传中…" : "更换"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setCoverImageUrl("")}
                        className="rounded-lg bg-black/65 px-3 py-1.5 text-sm text-white backdrop-blur-xs transition hover:bg-black/80 disabled:opacity-50"
                      >
                        移除
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-sm text-muted-foreground">封面</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => coverFileInputRef.current?.click()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm text-foreground transition hover:border-accent disabled:opacity-50"
                      >
                        <UploadSimpleIcon className="h-4 w-4" />
                        {uploadingCover ? "上传中…" : "上传图片"}
                      </button>
                    </div>
                  )}
                </div>

                {/* 路径标识 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-4">
                    <label htmlFor="space-slug-input" className="shrink-0 text-sm text-muted-foreground">
                      路径
                    </label>
                    <div
                      title={lockSlugChange ? "请先保存或退出当前编辑中的文档" : undefined}
                      className={`flex h-10 w-56 items-center overflow-hidden rounded-lg border border-border bg-background focus-within:border-accent ${
                        lockSlugChange ? "opacity-60" : ""
                      }`}
                    >
                      <span className="select-none border-r border-border bg-muted/40 px-2.5 py-2 font-mono text-sm text-muted-foreground">
                        /
                      </span>
                      <input
                        id="space-slug-input"
                        required
                        disabled={lockSlugChange}
                        value={slug}
                        onChange={(e) => setSlug(e.target.value)}
                        maxLength={120}
                        className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-sm text-foreground outline-none disabled:cursor-not-allowed"
                      />
                    </div>
                  </div>
                  {!lockSlugChange && !normalizedSlug && (
                    <p className="m-0 text-right text-sm text-destructive">
                      仅支持英文字母、数字、- 与 _
                    </p>
                  )}
                </div>

                {/* 排序 */}
                <div className="flex items-center justify-between gap-4">
                  <label htmlFor="space-sort-input" className="text-sm text-muted-foreground">
                    排序
                  </label>
                  <input
                    id="space-sort-input"
                    type="number"
                    min={0}
                    max={1000000}
                    step={1}
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                    className="h-10 w-28 rounded-lg border border-border bg-background px-3 text-right font-mono text-sm text-foreground outline-none transition focus:border-accent"
                  />
                </div>

                {/* 删除空间 */}
                <div className="border-t border-border/60 pt-3">
                  {!confirmDeleteOpen ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-destructive transition hover:bg-destructive/10 disabled:opacity-50"
                    >
                      <TrashIcon className="h-4 w-4" />
                      删除空间
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/5 px-3.5 py-3">
                      <span className="text-sm text-foreground">
                        确认永久删除「{space.name}」及全部内容？
                      </span>
                      <div className="flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => setConfirmDeleteOpen(false)}
                          className="h-8 rounded-lg border border-border bg-background px-3 text-sm text-muted-foreground hover:text-foreground"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleConfirmDelete()}
                          className="h-8 rounded-lg bg-destructive px-3 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-60"
                        >
                          {deleting ? "删除中…" : "确认删除"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 底部主操作 */}
          <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="h-9 rounded-lg px-4 text-sm text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim() || !normalizedSlug}
              className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
