import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeftIcon,
  CaretDownIcon,
  CaretRightIcon,
  CopyIcon,
  DownloadSimpleIcon,
  EyeIcon,
  FileIcon,
  FileTextIcon,
  FloppyDiskIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ImageIcon,
  ListIcon,
  LockSimpleIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  UploadSimpleIcon
} from "@phosphor-icons/react";
import type {
  CurrentUser,
  DocumentContentFormat,
  DocumentStatus,
  Space,
  SpaceAsset,
  SpaceDocument,
  SpaceNode,
  SpaceNodeTreeItem,
  SpaceVisibility
} from "@blogus/shared";
import type { LexicalEditor, SerializedEditorState } from "lexical";
import {
  buildSpaceDocHref,
  createSpaceNode,
  deleteSpaceNode,
  getSpaceTree,
  resolveSpacePath,
  tryWhoami,
  updateDocument,
  updateSpace,
  updateSpaceNode,
  uploadSpaceAsset
} from "../lib/spaces-api";
import { analyzeMarkdown, MarkdownView, preloadKaTeX } from "../lib/markdown";
import { estimateReadingMinutes, formatPostDate } from "../lib/posts";
import { copyText } from "../lib/clipboard";
import { formatPostPageTitle } from "../lib/documentTitle";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { ToastView, useToast } from "../lib/toast";
import type { AssetRef } from "../features/rich-editor/assets";
import { createEmptyEditorState } from "../features/rich-editor/storage";
import { lexicalStateToMarkdown, markdownToLexicalState } from "../features/rich-editor/lexicalMarkdown";
import { insertLinkCardAtCursor } from "../components/rich-editor/insertBlocks";
import { LinkCardDialog } from "../components/rich-editor/LinkCardDialog";
import type { SaveStatus } from "../components/rich-editor/context";

const LazyRichEditor = lazy(() =>
  import("../components/rich-editor/RichEditor").then((m) => ({ default: m.RichEditor }))
);
const LazyLexicalReadOnlyView = lazy(() =>
  import("../components/rich-editor/LexicalReadOnlyView").then((m) => ({ default: m.LexicalReadOnlyView }))
);

function formatBytes(bytes?: number) {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function NodeIcon({ node }: { node: Pick<SpaceNode, "kind" | "assetMimeType" | "icon"> }) {
  if (node.icon) return <span className="text-sm leading-none">{node.icon}</span>;
  if (node.kind === "folder") return <FolderIcon className="h-4 w-4 shrink-0 text-amber-500/90" />;
  if (node.kind === "asset") {
    return node.assetMimeType?.startsWith("image/") ? (
      <ImageIcon className="h-4 w-4 shrink-0 text-emerald-500/90" />
    ) : (
      <FileIcon className="h-4 w-4 shrink-0 text-sky-500/90" />
    );
  }
  return <FileTextIcon className="h-4 w-4 shrink-0 text-muted-foreground" />;
}

function TreeBranch({
  items,
  activePath,
  expandedIds,
  canEdit,
  onToggleExpand,
  onCreateChildDoc,
  onCreateChildFolder,
  onUploadToNode,
  onRenameNode,
  onDeleteNode,
  depth = 0
}: {
  items: SpaceNodeTreeItem[];
  activePath: string;
  expandedIds: Set<string>;
  canEdit: boolean;
  onToggleExpand: (id: string) => void;
  onCreateChildDoc: (parentId: string) => void;
  onCreateChildFolder: (parentId: string) => void;
  onUploadToNode: (parentId: string) => void;
  onRenameNode: (node: SpaceNodeTreeItem) => void;
  onDeleteNode: (node: SpaceNodeTreeItem) => void;
  depth?: number;
}) {
  return (
    <ul className="m-0 list-none p-0">
      {items.map((item) => {
        const isActive = item.path === activePath;
        const isExpanded = expandedIds.has(item.id);
        const canContain = item.kind !== "asset";
        return (
          <li key={item.id}>
            <div
              className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm transition ${
                isActive
                  ? "bg-accent/15 font-medium text-accent"
                  : "text-foreground/85 hover:bg-muted/60 hover:text-foreground"
              }`}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
            >
              <button
                type="button"
                onClick={() => onToggleExpand(item.id)}
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted ${
                  item.children.length === 0 ? "invisible" : ""
                }`}
                aria-label={isExpanded ? "折叠" : "展开"}
              >
                {isExpanded ? <CaretDownIcon className="h-3 w-3" /> : <CaretRightIcon className="h-3 w-3" />}
              </button>

              <Link
                to={buildSpaceDocHref(item.path)}
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate"
              >
                <NodeIcon node={item} />
                <span className="truncate">{item.title}</span>
                {item.kind === "doc" && item.docStatus === "draft" && (
                  <span className="ml-1 shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                    草稿
                  </span>
                )}
              </Link>

              {canEdit && (
                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                  {canContain && (
                    <>
                      <button
                        type="button"
                        onClick={() => onCreateChildDoc(item.id)}
                        title="新建子文档"
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                      >
                        <PlusIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onCreateChildFolder(item.id)}
                        title="新建子目录"
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                      >
                        <FolderPlusIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onUploadToNode(item.id)}
                        title="上传文件到此位置"
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                      >
                        <UploadSimpleIcon className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onRenameNode(item)}
                    title="重命名"
                    className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                  >
                    <PencilSimpleIcon className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteNode(item)}
                    title="删除"
                    className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {isExpanded && item.children.length > 0 && (
              <TreeBranch
                items={item.children}
                activePath={activePath}
                expandedIds={expandedIds}
                canEdit={canEdit}
                onToggleExpand={onToggleExpand}
                onCreateChildDoc={onCreateChildDoc}
                onCreateChildFolder={onCreateChildFolder}
                onUploadToNode={onUploadToNode}
                onRenameNode={onRenameNode}
                onDeleteNode={onDeleteNode}
                depth={depth + 1}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SpaceWorkspacePage() {
  const { spaceSlug = "", "*": wildcardPath = "" } = useParams();
  const navigate = useNavigate();
  const { toasts, dismiss, notify } = useToast();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [space, setSpace] = useState<Space | null>(null);
  const [tree, setTree] = useState<SpaceNodeTreeItem[]>([]);
  const [node, setNode] = useState<SpaceNode | null>(null);
  const [ancestors, setAncestors] = useState<SpaceNode[]>([]);
  const [children, setChildren] = useState<SpaceNode[]>([]);
  const [doc, setDoc] = useState<SpaceDocument | null>(null);
  const [asset, setAsset] = useState<SpaceAsset | null>(null);
  const [currentPath, setCurrentPath] = useState(`/${spaceSlug}`);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [treeFilter, setTreeFilter] = useState("");

  // 文档编辑态
  const [editing, setEditing] = useState(false);
  const [editorMode, setEditorMode] = useState<DocumentContentFormat>("markdown");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftExcerpt, setDraftExcerpt] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftStatus, setDraftStatus] = useState<DocumentStatus>("draft");
  const [saving, setSaving] = useState(false);

  // Lexical 富文本状态桥接
  const [richInitialState, setRichInitialState] = useState<SerializedEditorState>(() => createEmptyEditorState());
  const [pendingRichImport, setPendingRichImport] = useState<SerializedEditorState | null>(null);
  const [richAssets, setRichAssets] = useState<AssetRef[]>([]);
  const [richSaveStatus, setRichSaveStatus] = useState<SaveStatus>({ kind: "saved", at: new Date() });
  const [linkCardOpen, setLinkCardOpen] = useState(false);
  const getRichStateRef = useRef<(() => SerializedEditorState) | null>(null);
  const richEditorRef = useRef<LexicalEditor | null>(null);

  // 隐藏文件上传 input
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetParentRef = useRef<string | null>(null);

  const canEdit = Boolean(user && space && (user.role === "admin" || user.id === space.ownerId));

  useDocumentTitle(
    doc ? formatPostPageTitle(doc.title) : space ? formatPostPageTitle(space.name) : undefined
  );

  const loadWorkspace = useCallback(async () => {
    if (!spaceSlug) return;
    setLoading(true);
    setEditing(false);
    try {
      const [currentUser, treeRes, resolved] = await Promise.all([
        tryWhoami(),
        getSpaceTree(spaceSlug),
        resolveSpacePath(spaceSlug, wildcardPath)
      ]);
      setUser(currentUser);
      setSpace(treeRes.space);
      setTree(treeRes.tree);
      setNode(resolved.node);
      setAncestors(resolved.ancestors);
      setChildren(resolved.children);
      setDoc(resolved.document ?? null);
      setAsset(resolved.asset ?? null);
      setCurrentPath(resolved.path);
      setError(null);

      // 自动展开当前路径的祖先节点与当前节点
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const anc of resolved.ancestors) next.add(anc.id);
        if (resolved.node) next.add(resolved.node.id);
        return next;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加载空间失败");
    } finally {
      setLoading(false);
    }
  }, [spaceSlug, wildcardPath]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const analysis = useMemo(
    () => (doc && doc.contentFormat !== "lexical" ? analyzeMarkdown(doc.content) : null),
    [doc]
  );

  useEffect(() => {
    if (analysis?.hasMath) preloadKaTeX();
  }, [analysis]);

  const enterEditMode = (mode?: DocumentContentFormat) => {
    if (!doc) return;
    const targetMode = mode ?? doc.contentFormat;
    setDraftTitle(doc.title);
    setDraftContent(doc.content);
    setDraftExcerpt(doc.excerpt ?? "");
    setDraftTags(doc.tags.join(", "));
    setDraftStatus(doc.status);
    setEditorMode(targetMode);

    if (targetMode === "lexical") {
      const state =
        doc.richContent && typeof doc.richContent === "object"
          ? (doc.richContent as SerializedEditorState)
          : markdownToLexicalState(doc.content);
      setRichInitialState(state);
      setPendingRichImport(null);
      setRichAssets(
        (doc.assets ?? []).map((a) => ({
          id: a.id,
          url: a.url,
          key: a.objectKey,
          bucket: a.bucket,
          name: a.filename,
          mime: a.mimeType,
          size: a.sizeBytes,
          createdAt: a.createdAt
        }))
      );
    }
    setEditing(true);
  };

  const handleSwitchEditorMode = (nextMode: DocumentContentFormat) => {
    if (nextMode === editorMode) return;
    if (nextMode === "lexical") {
      const converted = markdownToLexicalState(draftContent);
      setRichInitialState(converted);
      setPendingRichImport(converted);
      setEditorMode("lexical");
      return;
    }

    // lexical -> markdown
    const currentRich = getRichStateRef.current?.();
    if (currentRich) {
      setDraftContent(lexicalStateToMarkdown(currentRich));
    }
    notify("已切换到 Markdown 视图；以 Markdown 保存后会清除富文本专有块格式", "info");
    setEditorMode("markdown");
  };

  const handleSaveDocument = async () => {
    if (!doc) return;
    setSaving(true);
    try {
      const tags = draftTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      let content = draftContent;
      let richContent: unknown = undefined;
      let richSchemaVersion: number | null | undefined = undefined;

      if (editorMode === "lexical") {
        const state = getRichStateRef.current?.() ?? richInitialState;
        richContent = state;
        richSchemaVersion = 1;
        content = lexicalStateToMarkdown(state);
      }

      const res = await updateDocument(doc.id, {
        title: draftTitle.trim() || doc.title,
        contentFormat: editorMode,
        content,
        richContent,
        richSchemaVersion,
        excerpt: draftExcerpt.trim() || null,
        tags,
        status: draftStatus
      });

      setDoc(res.document);
      setEditing(false);
      // 刷新左侧树标题与状态
      const treeRes = await getSpaceTree(spaceSlug);
      setTree(treeRes.tree);
      notify("文档已保存", "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCreateNode = async (kind: "doc" | "folder", parentId: string | null) => {
    if (!space) return;
    const promptText = kind === "doc" ? "请输入新文档标题：" : "请输入新目录名称：";
    const title = window.prompt(promptText);
    if (!title?.trim()) return;

    try {
      const res = await createSpaceNode({
        spaceId: space.id,
        parentId,
        kind,
        title: title.trim(),
        status: kind === "doc" ? "draft" : undefined
      });
      const treeRes = await getSpaceTree(space.slug);
      setTree(treeRes.tree);
      if (parentId) {
        setExpandedIds((prev) => new Set(prev).add(parentId));
      }
      // 找到新节点路径并跳转
      const findPath = (items: SpaceNodeTreeItem[]): string | null => {
        for (const item of items) {
          if (item.id === res.node.id) return item.path;
          const found = findPath(item.children);
          if (found) return found;
        }
        return null;
      };
      const targetPath = findPath(treeRes.tree);
      notify(`已创建${kind === "doc" ? "文档" : "目录"}「${res.node.title}」`, "success");
      if (targetPath) {
        navigate(buildSpaceDocHref(targetPath));
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "创建失败", "error");
    }
  };

  const triggerUpload = (parentId: string | null) => {
    uploadTargetParentRef.current = parentId;
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !space) return;

    try {
      const res = await uploadSpaceAsset(space.id, file, {
        parentId: uploadTargetParentRef.current,
        attachToTree: true
      });
      const treeRes = await getSpaceTree(space.slug);
      setTree(treeRes.tree);
      if (uploadTargetParentRef.current) {
        setExpandedIds((prev) => new Set(prev).add(uploadTargetParentRef.current!));
      }
      notify(`已上传「${res.asset.filename}」`, "success");
      if (res.node) {
        const findPath = (items: SpaceNodeTreeItem[]): string | null => {
          for (const item of items) {
            if (item.id === res.node!.id) return item.path;
            const found = findPath(item.children);
            if (found) return found;
          }
          return null;
        };
        const p = findPath(treeRes.tree);
        if (p) navigate(buildSpaceDocHref(p));
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "上传失败", "error");
    }
  };

  const handleRenameNode = async (target: SpaceNodeTreeItem) => {
    const nextTitle = window.prompt("请输入新名称：", target.title);
    if (!nextTitle?.trim() || nextTitle.trim() === target.title) return;
    try {
      await updateSpaceNode(target.id, { title: nextTitle.trim() });
      await loadWorkspace();
      notify("已重命名", "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "重命名失败", "error");
    }
  };

  const handleDeleteNode = async (target: SpaceNodeTreeItem) => {
    const hasKids = target.children.length > 0;
    const msg = hasKids
      ? `「${target.title}」包含子节点，确定递归删除整个子树吗？此操作不可恢复。`
      : `确定删除「${target.title}」吗？`;
    if (!window.confirm(msg)) return;
    try {
      await deleteSpaceNode(target.id, hasKids);
      notify(`已删除「${target.title}」`, "success");
      if (target.path === currentPath) {
        navigate(`/spaces/${spaceSlug}`);
      } else {
        await loadWorkspace();
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "删除失败", "error");
    }
  };

  const handleToggleSpaceVisibility = async () => {
    if (!space) return;
    const next: SpaceVisibility = space.visibility === "public" ? "private" : "public";
    try {
      const res = await updateSpace(space.id, { visibility: next });
      setSpace(res.space);
      notify(`空间已设为${next === "public" ? "公开" : "私有"}`, "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "切换权限失败", "error");
    }
  };

  const filteredTree = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    if (!q) return tree;
    const filterItems = (items: SpaceNodeTreeItem[]): SpaceNodeTreeItem[] => {
      const out: SpaceNodeTreeItem[] = [];
      for (const item of items) {
        const matchedChildren = filterItems(item.children);
        if (
          item.title.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          matchedChildren.length > 0
        ) {
          out.push({ ...item, children: matchedChildren });
        }
      }
      return out;
    };
    return filterItems(tree);
  }, [tree, treeFilter]);

  const handleAddRichAsset = useCallback((ref: AssetRef) => {
    setRichAssets((prev) => (prev.some((a) => a.id === ref.id) ? prev : [...prev, ref]));
  }, []);

  const handleRichImportApplied = useCallback(() => setPendingRichImport(null), []);
  const handleLinkCardSubmit = (payload: { url: string; title: string; description: string }) => {
    if (richEditorRef.current) {
      insertLinkCardAtCursor(richEditorRef.current, payload);
    }
  };

  if (loading && !space) {
    return (
      <div className="site-canvas flex h-[100dvh] items-center justify-center font-mono text-sm text-muted-foreground">
        加载知识库...
      </div>
    );
  }

  if (error && !space) {
    return (
      <div className="site-canvas flex h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-lg font-medium text-foreground">{error}</p>
        <Link
          to="/spaces"
          className="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground"
        >
          返回知识库列表
        </Link>
      </div>
    );
  }

  return (
    <div className="site-canvas flex h-[100dvh] overflow-hidden text-foreground">
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => void handleFileSelected(e)}
      />

      {/* 左侧飞书式文档树边栏 */}
      <aside
        className={`flex shrink-0 flex-col border-r border-border bg-background/80 backdrop-blur-md transition-all ${
          sidebarOpen ? "w-72" : "w-0 overflow-hidden border-r-0"
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-3">
          <Link
            to="/spaces"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            title="返回全部知识库"
          >
            <ArrowLeftIcon className="h-4 w-4" />
          </Link>

          <Link to={`/spaces/${spaceSlug}`} className="flex min-w-0 flex-1 items-center gap-2">
            {space?.icon && <span className="text-base">{space.icon}</span>}
            <span className="truncate text-sm font-semibold text-foreground">{space?.name}</span>
          </Link>

          {space && (
            <button
              type="button"
              disabled={!canEdit}
              onClick={() => void handleToggleSpaceVisibility()}
              title={canEdit ? "点击切换空间公开/私有" : undefined}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                space.visibility === "public"
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
              } ${canEdit ? "cursor-pointer hover:opacity-80" : "cursor-default"}`}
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
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-2">
          <input
            type="search"
            value={treeFilter}
            onChange={(e) => setTreeFilter(e.target.value)}
            placeholder="筛选目录..."
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background/60 px-2.5 text-xs outline-none focus:border-accent"
          />
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => void handleCreateNode("doc", null)}
                title="根目录新建文档"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-muted-foreground hover:border-accent hover:text-foreground"
              >
                <PlusIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleCreateNode("folder", null)}
                title="根目录新建文件夹"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-muted-foreground hover:border-accent hover:text-foreground"
              >
                <FolderPlusIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => triggerUpload(null)}
                title="根目录上传文件/图片"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-muted-foreground hover:border-accent hover:text-foreground"
              >
                <UploadSimpleIcon className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-label="空间目录树">
          {filteredTree.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">暂无节点</p>
          ) : (
            <TreeBranch
              items={filteredTree}
              activePath={currentPath}
              expandedIds={expandedIds}
              canEdit={canEdit}
              onToggleExpand={(id) =>
                setExpandedIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              onCreateChildDoc={(parentId) => void handleCreateNode("doc", parentId)}
              onCreateChildFolder={(parentId) => void handleCreateNode("folder", parentId)}
              onUploadToNode={(parentId) => triggerUpload(parentId)}
              onRenameNode={(item) => void handleRenameNode(item)}
              onDeleteNode={(item) => void handleDeleteNode(item)}
            />
          )}
        </nav>
      </aside>

      {/* 右侧主区域 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶栏面包屑与操作 */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/70 px-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              title={sidebarOpen ? "收起目录" : "展开目录"}
            >
              <ListIcon className="h-4 w-4" />
            </button>

            <nav className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
              <Link to={`/spaces/${spaceSlug}`} className="truncate hover:text-foreground">
                {space?.name}
              </Link>
              {ancestors.map((anc) => (
                <span key={anc.id} className="flex items-center gap-1.5">
                  <span>/</span>
                  <span className="truncate">{anc.title}</span>
                </span>
              ))}
              {node && (
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <span>/</span>
                  <span className="truncate">{node.title}</span>
                </span>
              )}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {doc && !editing && (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyText(doc.content);
                    notify(ok ? "已复制 Markdown 原文" : "复制失败", ok ? "success" : "error");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <CopyIcon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">复制 MD</span>
                </button>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => enterEditMode()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
                  >
                    <NotePencilIcon className="h-3.5 w-3.5" />
                    编辑
                  </button>
                )}
              </>
            )}

            {doc && editing && (
              <>
                <div className="flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleSwitchEditorMode("markdown")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      editorMode === "markdown"
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchEditorMode("lexical")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      editorMode === "lexical"
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    富文本
                  </button>
                </div>

                <select
                  value={draftStatus}
                  onChange={(e) => setDraftStatus(e.target.value as DocumentStatus)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none"
                >
                  <option value="draft">草稿</option>
                  <option value="published">已发布</option>
                  <option value="archived">已归档</option>
                </select>

                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <EyeIcon className="h-3.5 w-3.5" />
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDocument()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-60"
                >
                  <FloppyDiskIcon className="h-3.5 w-3.5" />
                  {saving ? "保存中..." : "保存"}
                </button>
              </>
            )}
          </div>
        </header>

        {/* 主内容滚动区 */}
        <main className="min-h-0 flex-1 overflow-y-auto">
          {error ? (
            <div className="mx-auto max-w-2xl p-8 text-sm text-destructive">{error}</div>
          ) : doc && editing ? (
            <div className="flex h-full flex-col">
              <div className="border-b border-border/70 bg-background/50 px-6 py-4">
                <input
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="文档标题"
                  className="w-full bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-muted-foreground"
                />
                <div className="mt-3 flex flex-wrap gap-3 text-xs">
                  <input
                    value={draftTags}
                    onChange={(e) => setDraftTags(e.target.value)}
                    placeholder="标签（逗号分隔，例如：架构, API）"
                    className="h-8 min-w-[200px] flex-1 rounded-md border border-border bg-background/60 px-2.5 text-foreground outline-none focus:border-accent"
                  />
                  <input
                    value={draftExcerpt}
                    onChange={(e) => setDraftExcerpt(e.target.value)}
                    placeholder="摘要（可选）"
                    className="h-8 min-w-[220px] flex-[2] rounded-md border border-border bg-background/60 px-2.5 text-foreground outline-none focus:border-accent"
                  />
                </div>
              </div>

              {editorMode === "markdown" ? (
                <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-2">
                  <textarea
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    placeholder="使用 Markdown 编写正文..."
                    className="h-full min-h-[420px] w-full resize-none border-r border-border bg-transparent p-6 font-mono text-sm leading-relaxed text-foreground outline-none"
                  />
                  <div className="hidden overflow-y-auto p-6 lg:block">
                    <MarkdownView content={draftContent || "*预览区域*"} />
                  </div>
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                  <Suspense
                    fallback={
                      <div className="p-8 text-center font-mono text-xs text-muted-foreground">
                        加载富文本编辑器...
                      </div>
                    }
                  >
                    <LazyRichEditor
                      className="min-h-0 flex-1"
                      embedded
                      disableLocalAutoSave
                      initialEditorState={richInitialState}
                      pendingImport={pendingRichImport}
                      onImportApplied={handleRichImportApplied}
                      assets={richAssets}
                      addAsset={handleAddRichAsset}
                      notify={notify}
                      setSaveStatus={setRichSaveStatus}
                      title={draftTitle}
                      onEditorReadyRef={getRichStateRef}
                      editorRef={richEditorRef}
                      onLinkCardRequest={() => setLinkCardOpen(true)}
                      initialFingerprint={JSON.stringify({ richSaveStatus })}
                    />
                  </Suspense>
                </div>
              )}
            </div>
          ) : doc ? (
            <div className="mx-auto flex w-full max-w-[1100px] gap-10 px-6 py-8 md:px-10">
              <article className="min-w-0 flex-1">
                <header className="mb-8 border-b border-border/70 pb-6">
                  <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground md:text-4xl">
                    {doc.title}
                  </h1>
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>更新于 {formatPostDate(doc.updatedAt)}</span>
                    <span>·</span>
                    <span>约 {estimateReadingMinutes(doc.content)} 分钟阅读</span>
                    <span>·</span>
                    <span className="font-mono">{doc.path ?? currentPath}</span>
                    {doc.status !== "published" && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">
                        {doc.status === "draft" ? "草稿" : "已归档"}
                      </span>
                    )}
                  </div>
                  {doc.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {doc.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </header>

                {doc.contentFormat === "lexical" && doc.richContent ? (
                  <Suspense
                    fallback={
                      <div className="py-8 font-mono text-xs text-muted-foreground">渲染富文本文档...</div>
                    }
                  >
                    <LazyLexicalReadOnlyView editorState={doc.richContent as SerializedEditorState} />
                  </Suspense>
                ) : (
                  <MarkdownView content={doc.content || "*暂无正文内容*"} />
                )}

                {children.length > 0 && (
                  <section className="mt-12 border-t border-border/70 pt-6">
                    <h2 className="m-0 mb-3 text-sm font-medium text-muted-foreground">子页面与附件</h2>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {children.map((child) => (
                        <Link
                          key={child.id}
                          to={buildSpaceDocHref(`${currentPath}/${child.name}`)}
                          className="flex items-center gap-2.5 rounded-xl border border-border bg-card/50 px-4 py-3 text-sm transition hover:border-accent"
                        >
                          <NodeIcon node={child} />
                          <span className="truncate font-medium text-foreground">{child.title}</span>
                        </Link>
                      ))}
                    </div>
                  </section>
                )}
              </article>

              {analysis && analysis.headings.length > 0 && (
                <aside className="hidden w-56 shrink-0 xl:block">
                  <div className="sticky top-6 border-l border-border/70 pl-4">
                    <p className="m-0 mb-2 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                      目录大纲
                    </p>
                    <ul className="m-0 list-none space-y-1.5 p-0 text-xs">
                      {analysis.headings.map((h) => (
                        <li key={h.slug} style={{ paddingLeft: `${Math.max(0, h.level - 1) * 10}px` }}>
                          <a
                            href={`#${h.slug}`}
                            className="block truncate text-muted-foreground transition hover:text-accent"
                          >
                            {h.text}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                </aside>
              )}
            </div>
          ) : asset ? (
            <div className="mx-auto max-w-4xl px-6 py-8">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/70 pb-5">
                <div>
                  <h1 className="m-0 text-2xl font-semibold text-foreground">{node?.title ?? asset.filename}</h1>
                  <p className="m-0 mt-1 font-mono text-xs text-muted-foreground">
                    {asset.mimeType} · {formatBytes(asset.sizeBytes)} · {currentPath}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyText(asset.url);
                      notify(ok ? "已复制资产受控地址" : "复制失败", ok ? "success" : "error");
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <CopyIcon className="h-4 w-4" />
                    复制地址
                  </button>
                  <a
                    href={`${asset.url}?download=1`}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground"
                  >
                    <DownloadSimpleIcon className="h-4 w-4" />
                    下载文件
                  </a>
                </div>
              </div>

              <div className="mt-6 flex items-center justify-center rounded-2xl border border-border bg-muted/20 p-6">
                {asset.mimeType.startsWith("image/") ? (
                  <img
                    src={asset.url}
                    alt={asset.filename}
                    className="max-h-[70vh] max-w-full rounded-lg object-contain"
                  />
                ) : (
                  <div className="py-12 text-center">
                    <FileIcon className="mx-auto h-12 w-12 text-muted-foreground" />
                    <p className="mt-3 text-sm text-foreground">{asset.filename}</p>
                    <p className="mt-1 text-xs text-muted-foreground">点击右上角「下载文件」获取原文件</p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* 空间根或文件夹视图 */
            <div className="mx-auto max-w-4xl px-6 py-8 md:px-10">
              <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border/70 pb-6">
                <div>
                  <h1 className="m-0 text-3xl font-semibold text-foreground">
                    {node ? node.title : space?.name}
                  </h1>
                  <p className="m-0 mt-2 text-sm text-muted-foreground">
                    {node ? `目录路径：${currentPath}` : space?.description || "选择左侧目录浏览文档，或创建新内容。"}
                  </p>
                </div>

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCreateNode("doc", node?.id ?? null)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground"
                    >
                      <PlusIcon className="h-4 w-4" />
                      新建文档
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateNode("folder", node?.id ?? null)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-foreground hover:border-accent"
                    >
                      <FolderPlusIcon className="h-4 w-4" />
                      新建目录
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerUpload(node?.id ?? null)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-foreground hover:border-accent"
                    >
                      <UploadSimpleIcon className="h-4 w-4" />
                      上传文件
                    </button>
                  </div>
                )}
              </div>

              {children.length === 0 ? (
                <div className="mt-10 rounded-2xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                  当前目录下还没有文档或文件
                </div>
              ) : (
                <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {children.map((child) => (
                    <Link
                      key={child.id}
                      to={buildSpaceDocHref(`${currentPath}/${child.name}`)}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-4 py-3.5 transition hover:border-accent"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <NodeIcon node={child} />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-foreground">{child.title}</div>
                          <div className="truncate font-mono text-[11px] text-muted-foreground">
                            {child.name}
                          </div>
                        </div>
                      </div>
                      {child.kind === "doc" && child.docStatus === "draft" && (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          草稿
                        </span>
                      )}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      <LinkCardDialog
        open={linkCardOpen}
        onClose={() => setLinkCardOpen(false)}
        onSubmit={handleLinkCardSubmit}
      />
      <ToastView toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
