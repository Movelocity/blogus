import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  ImageIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  TrashIcon,
  UploadSimpleIcon,
  XIcon
} from "@phosphor-icons/react";
import type { SpaceAsset } from "@blogus/shared";
import { deleteSpaceAsset, listSpaceAssets, uploadSpaceAsset } from "../../lib/spaces-api";
import { copyText } from "../../lib/clipboard";
import type { ToastType } from "../../lib/toast";
import { DialogOverlay } from "../shared/DialogOverlay";

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SpaceImageLibraryDialog({
  open,
  spaceId,
  spaceName,
  canEdit,
  onClose,
  onNotify,
  onInsert,
  onDeleted
}: {
  open: boolean;
  spaceId: string;
  spaceName: string;
  canEdit: boolean;
  onClose: () => void;
  onNotify: (message: string, type?: ToastType) => void;
  onInsert?: (asset: SpaceAsset) => void;
  onDeleted?: (assetId: string) => void;
}) {
  const [assets, setAssets] = useState<SpaceAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadAssets = useCallback(async () => {
    if (!open || !spaceId) return;
    setLoading(true);
    try {
      const res = await listSpaceAssets(spaceId, { kind: "image" });
      setAssets(res.assets);
    } catch (cause) {
      onNotify(cause instanceof Error ? cause.message : "加载图片库失败", "error");
    } finally {
      setLoading(false);
    }
  }, [onNotify, open, spaceId]);

  useEffect(() => {
    if (open) {
      setQuery("");
      void loadAssets();
    }
  }, [loadAssets, open]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter((item) => item.filename.toLowerCase().includes(q));
  }, [assets, query]);

  if (!open) return null;

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    setUploading(true);
    let successCount = 0;
    try {
      for (const file of files) {
        const res = await uploadSpaceAsset(spaceId, file);
        setAssets((prev) => [res.asset, ...prev]);
        successCount += 1;
      }
      if (successCount > 0) {
        onNotify(
          successCount === 1 ? `已上传「${files[0].name}」` : `已上传 ${successCount} 张图片`,
          "success"
        );
      }
    } catch (cause) {
      onNotify(cause instanceof Error ? cause.message : "上传图片失败", "error");
    } finally {
      setUploading(false);
    }
  };

  const handleCopy = async (asset: SpaceAsset, asMarkdown: boolean) => {
    const text = asMarkdown ? `![${asset.filename}](${asset.url})` : asset.url;
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(`${asset.id}:${asMarkdown ? "md" : "url"}`);
      setTimeout(() => setCopiedId((prev) => (prev?.startsWith(asset.id) ? null : prev)), 1500);
      onNotify(asMarkdown ? "已复制 Markdown 图片语法" : "已复制图片地址", "success");
    } else {
      onNotify("复制失败", "error");
    }
  };

  const handleDelete = async (asset: SpaceAsset) => {
    if (!window.confirm(`确定删除图片「${asset.filename}」吗？引用该图片的文档将无法显示此图。`)) {
      return;
    }
    setDeletingId(asset.id);
    try {
      await deleteSpaceAsset(asset.id);
      setAssets((prev) => prev.filter((item) => item.id !== asset.id));
      onDeleted?.(asset.id);
      onNotify(`已删除「${asset.filename}」`, "success");
    } catch (cause) {
      onNotify(cause instanceof Error ? cause.message : "删除失败", "error");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <DialogOverlay closeDisabled={uploading || Boolean(deletingId)} onClose={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="空间图片管理"
        className="flex max-h-[var(--dialog-max-h,calc(100dvh-2rem))] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="m-0 flex items-center gap-2 text-base font-semibold text-foreground">
              <ImageIcon className="h-4 w-4 text-accent" />
              <span>空间图片库</span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                {assets.length}
              </span>
            </h2>
            <p className="m-0 mt-0.5 truncate text-xs text-muted-foreground">
              {spaceName} · 统一管理空间内图片，不占用目录树结构
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="关闭"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-5 py-3">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="按文件名筛选..."
              className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-accent"
            />
          </div>

          {canEdit && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleUploadFiles}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
              >
                <UploadSimpleIcon className="h-4 w-4" />
                {uploading ? "上传中..." : "上传图片"}
              </button>
            </>
          )}
        </div>

        <div className="min-h-[260px] flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-16 text-center font-mono text-xs text-muted-foreground">
              加载空间图片...
            </div>
          ) : filteredAssets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border py-14 text-center">
              <ImageIcon className="mx-auto mb-2 h-8 w-8 text-muted-foreground/60" />
              <p className="m-0 text-sm text-muted-foreground">
                {query.trim() ? "没有匹配的图片" : "当前空间还没有图片"}
              </p>
              {canEdit && !query.trim() && (
                <p className="m-0 mt-1 text-xs text-muted-foreground/80">
                  点击右上角「上传图片」，或在写文档时直接粘贴/拖拽图片即可自动归入此处
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {filteredAssets.map((item) => {
                const isDeleting = deletingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card/40 transition hover:border-accent"
                  >
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="relative aspect-[4/3] w-full overflow-hidden bg-muted/40"
                      title="点击查看原图"
                    >
                      <img
                        src={item.url}
                        alt={item.filename}
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                      />
                    </a>
                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground" title={item.filename}>
                          {item.filename}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                          {formatBytes(item.sizeBytes)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {onInsert && (
                          <button
                            type="button"
                            onClick={() => onInsert(item)}
                            className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                          >
                            <PlusIcon className="h-3 w-3" />
                            插入
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCopy(item, true)}
                          title="复制 Markdown 语法"
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:border-accent hover:text-foreground"
                        >
                          {copiedId === `${item.id}:md` ? (
                            <CheckIcon className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <CopyIcon className="h-3 w-3" />
                          )}
                          MD
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopy(item, false)}
                          title="复制图片地址"
                          className="inline-flex h-7 items-center rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:border-accent hover:text-foreground"
                        >
                          {copiedId === `${item.id}:url` ? (
                            <CheckIcon className="h-3 w-3 text-emerald-500" />
                          ) : (
                            "URL"
                          )}
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleDelete(item)}
                            title="删除图片"
                            aria-label={`删除 ${item.filename}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:border-destructive/50 hover:text-destructive disabled:opacity-50"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </DialogOverlay>
  );
}
