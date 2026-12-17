import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import {
  ArrowLeftIcon,
  ArrowsLeftRightIcon,
  CaretDownIcon,
  CaretRightIcon,
  CopyIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  EyeIcon,
  EyeSlashIcon,
  FileIcon,
  FileTextIcon,
  FloppyDiskIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GearSixIcon,
  GlobeHemisphereWestIcon,
  ImageIcon,
  LinkIcon,
  ListIcon,
  LockSimpleIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  UploadSimpleIcon,
  XIcon
} from "@phosphor-icons/react";
import type {
  CurrentUser,
  DocumentContentFormat,
  Space,
  SpaceAsset,
  SpaceDocument,
  SpaceNode,
  SpaceNodeTreeItem
} from "@blogus/shared";
import type { LexicalEditor, SerializedEditorState } from "lexical";
import {
  buildSpaceDocHref,
  createSpaceNode,
  deleteSpaceNode,
  getSpaceTree,
  listSpaces,
  resolveSpacePath,
  tryWhoami,
  updateDocument,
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
import { insertImageAtCursor, insertLinkCardAtCursor } from "../components/rich-editor/insertBlocks";
import { LinkCardDialog } from "../components/rich-editor/LinkCardDialog";
import { DialogOverlay } from "../components/shared/DialogOverlay";
import { DocumentProperties, parseTags } from "../components/spaces/DocumentProperties";
import { AssetPreview } from "../components/spaces/AssetPreview";
import { SpaceImageLibraryDialog } from "../components/spaces/SpaceImageLibraryDialog";
import { SpaceSettingsDialog } from "../components/spaces/SpaceSettingsDialog";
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

interface ContainerOption {
  id: string;
  title: string;
  kind: SpaceNode["kind"];
  icon?: string;
  path: string;
  depth: number;
}

function flattenContainerNodes(
  items: SpaceNodeTreeItem[],
  depth = 0,
  excludeSubtreeId?: string
): ContainerOption[] {
  const out: ContainerOption[] = [];
  for (const item of items) {
    if (excludeSubtreeId && item.id === excludeSubtreeId) {
      continue;
    }
    if (item.kind !== "asset") {
      out.push({
        id: item.id,
        title: item.title,
        kind: item.kind,
        icon: item.icon,
        path: item.path,
        depth
      });
      if (item.children.length > 0) {
        out.push(...flattenContainerNodes(item.children, depth + 1, excludeSubtreeId));
      }
    }
  }
  return out;
}

const ASCII_SAFE_SLUG_PATTERN = /^[a-zA-Z0-9._-]+$/;

function collectSiblingNames(
  items: SpaceNodeTreeItem[],
  targetId: string,
  parentId: string | null
): Set<string> {
  if (parentId === null) {
    return new Set(items.filter((item) => item.id !== targetId).map((item) => item.name));
  }
  const stack = [...items];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.id === parentId) {
      return new Set(cur.children.filter((child) => child.id !== targetId).map((child) => child.name));
    }
    for (const child of cur.children) {
      stack.push(child);
    }
  }
  return new Set();
}

function validateNodeSlug(
  rawSlug: string,
  originalSlug: string,
  siblingNames: Set<string>
): { ok: true; value: string; changed: boolean } | { ok: false; error: string } {
  const trimmed = rawSlug.trim();
  if (!trimmed) {
    return { ok: false, error: "路径标识不能为空" };
  }
  if (trimmed === originalSlug) {
    return { ok: true, value: trimmed, changed: false };
  }
  if (trimmed.length > 160) {
    return { ok: false, error: "路径标识最多 160 个字符" };
  }
  if (trimmed === "." || trimmed === ".." || !ASCII_SAFE_SLUG_PATTERN.test(trimmed)) {
    return { ok: false, error: "仅支持英文字母、数字、点（.）、下划线（_）和连字符（-）" };
  }
  if (siblingNames.has(trimmed)) {
    return { ok: false, error: `同级目录已存在路径标识 "${trimmed}"，请更换其他名称` };
  }
  return { ok: true, value: trimmed, changed: true };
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
  onSelectNode,
  onOpenCreate,
  onOpenActions,
  depth = 0
}: {
  items: SpaceNodeTreeItem[];
  activePath: string;
  expandedIds: Set<string>;
  canEdit: boolean;
  onToggleExpand: (id: string) => void;
  onSelectNode: () => void;
  onOpenCreate: (parent: { id: string; title: string }) => void;
  onOpenActions: (node: SpaceNodeTreeItem) => void;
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
              className={`group flex items-center gap-1 rounded-lg py-1.5 pr-1.5 text-sm transition md:py-1 ${
                isActive
                  ? "bg-accent/15 font-medium text-accent"
                  : "text-foreground/85 hover:bg-muted/60 hover:text-foreground"
              }`}
              style={{ paddingLeft: `${depth * 14 + 6}px` }}
            >
              <button
                type="button"
                onClick={() => onToggleExpand(item.id)}
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted md:h-5 md:w-5 ${
                  item.children.length === 0 ? "invisible" : ""
                }`}
                aria-label={isExpanded ? "折叠" : "展开"}
              >
                {isExpanded ? <CaretDownIcon className="h-3.5 w-3.5 md:h-3 md:w-3" /> : <CaretRightIcon className="h-3.5 w-3.5 md:h-3 md:w-3" />}
              </button>

              <Link
                to={buildSpaceDocHref(item.path)}
                onClick={onSelectNode}
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-1"
              >
                <NodeIcon node={item} />
                <span className="truncate">{item.title}</span>
              </Link>

              {canEdit && (
                <div
                  className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                    isActive
                      ? "opacity-100"
                      : "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100"
                  }`}
                >
                  {canContain && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenCreate({ id: item.id, title: item.title });
                      }}
                      title="在此新建"
                      aria-label={`在 ${item.title} 下新建`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground md:h-6 md:w-6"
                    >
                      <PlusIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenActions(item);
                    }}
                    title="更多操作"
                    aria-label={`${item.title} 更多操作`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground md:h-6 md:w-6"
                  >
                    <DotsThreeIcon className="h-4 w-4" weight="bold" />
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
                onSelectNode={onSelectNode}
                onOpenCreate={onOpenCreate}
                onOpenActions={onOpenActions}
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
  const { archiveSearch, archiveKey } = useLocation().state ?? {};
  const fromArchive = typeof archiveSearch === "string" && (!archiveSearch || archiveSearch.startsWith("?"));
  const { spaceSlug = "", "*": wildcardPath = "" } = useParams();
  const [searchParams] = useSearchParams();
  const isFullscreen = searchParams.get("fullscreen") === "1";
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

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [treeFilter, setTreeFilter] = useState("");

  // 新建弹窗、节点更多操作弹窗、空间设置弹窗与图片库弹窗
  const [spaceSettingsOpen, setSpaceSettingsOpen] = useState(false);
  const [imageLibraryOpen, setImageLibraryOpen] = useState(false);
  const [createDialog, setCreateDialog] = useState<{
    parentId: string | null;
    parentTitle?: string;
    step: "choose" | "doc" | "folder";
    title: string;
    submitting?: boolean;
  } | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    node: SpaceNodeTreeItem;
    mode: "menu" | "rename" | "relocate" | "move";
    renameValue: string;
    slugValue: string;
    submitting?: boolean;
  } | null>(null);

  // 当前空间内移动位置状态
  const [relocateParentId, setRelocateParentId] = useState<string | null>(null);
  const [relocateFilter, setRelocateFilter] = useState("");

  // 跨空间迁移弹窗状态
  const [moveSpaces, setMoveSpaces] = useState<Space[]>([]);
  const [moveLoadingSpaces, setMoveLoadingSpaces] = useState(false);
  const [moveTargetSpaceId, setMoveTargetSpaceId] = useState<string>("");
  const [moveTargetTree, setMoveTargetTree] = useState<SpaceNodeTreeItem[]>([]);
  const [moveLoadingTree, setMoveLoadingTree] = useState(false);
  const [moveTargetParentId, setMoveTargetParentId] = useState<string | null>(null);

  const closeMobileSidebar = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  // 文档编辑态
  const [editing, setEditing] = useState(false);
  const [editorMode, setEditorMode] = useState<DocumentContentFormat>("markdown");
  const [mdPreviewOpen, setMdPreviewOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftExcerpt, setDraftExcerpt] = useState("");
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [saving, setSaving] = useState(false);

  // Lexical 富文本状态桥接
  const [richInitialState, setRichInitialState] = useState<SerializedEditorState>(() => createEmptyEditorState());
  const [pendingRichImport, setPendingRichImport] = useState<SerializedEditorState | null>(null);
  const [richAssets, setRichAssets] = useState<AssetRef[]>([]);
  const [richSaveStatus, setRichSaveStatus] = useState<SaveStatus>({ kind: "saved", at: new Date() });
  const [linkCardOpen, setLinkCardOpen] = useState(false);
  const getRichStateRef = useRef<(() => SerializedEditorState) | null>(null);
  const richEditorRef = useRef<LexicalEditor | null>(null);

  // 隐藏文件上传 input 与 Markdown 编辑器 ref
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetParentRef = useRef<string | null>(null);
  const mdTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const returnTo = fromArchive ? "/posts" + archiveSearch : user ? "/admin" : "/posts";
  const returnState = fromArchive ? { archiveKey } : undefined;
  const returnLabel = user && !fromArchive ? "返回知识库管理" : "返回文章列表";
  const canEdit = Boolean(user && space && (user.role === "admin" || user.id === space.ownerId));

  useDocumentTitle(
    doc
      ? formatPostPageTitle(doc.title)
      : asset
        ? node?.title || asset.filename
        : space
          ? formatPostPageTitle(space.name)
          : undefined
  );

  const loadWorkspace = useCallback(async () => {
    if (!spaceSlug) return;
    setLoading(true);
    setEditing(false);
    try {
      if (isFullscreen) {
        const resolved = await resolveSpacePath(spaceSlug, wildcardPath);
        setSpace(resolved.space);
        setNode(resolved.node);
        setAncestors(resolved.ancestors);
        setChildren(resolved.children);
        setDoc(resolved.document ?? null);
        setAsset(resolved.asset ?? null);
        setCurrentPath(resolved.path);
        setError(null);
        return;
      }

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
  }, [spaceSlug, wildcardPath, isFullscreen]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // 仅阅读视图去掉与文档标题相同的首行 H1，目录与正文共用相同输入。
  const readingContent = useMemo(() => {
    if (!doc || doc.contentFormat === "lexical") return "";
    const first = doc.content.match(/^\s*#[ \t]+([^\r\n]+)(?:\r?\n|$)/);
    return first && first[1].trim() === doc.title.trim()
      ? doc.content.slice(first[0].length)
      : doc.content;
  }, [doc]);

  const analysis = useMemo(
    () => (doc && doc.contentFormat !== "lexical" ? analyzeMarkdown(readingContent) : null),
    [doc, readingContent]
  );

  useEffect(() => {
    if (analysis?.hasMath) preloadKaTeX();
  }, [analysis]);

  useEffect(() => {
    if (!createDialog && !actionDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCreateDialog((prev) => (prev?.submitting ? prev : null));
        setActionDialog((prev) => (prev?.submitting ? prev : null));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createDialog, actionDialog]);

  const enterEditMode = (mode?: DocumentContentFormat) => {
    if (!doc) return;
    const targetMode = mode ?? doc.contentFormat;
    setMdPreviewOpen(false);
    setDraftTitle(doc.title);
    setDraftContent(doc.content);
    setDraftExcerpt(doc.excerpt ?? "");
    setDraftTags(doc.tags);
    setTagInput("");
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
      const tags = parseTags(draftTags, tagInput);
      if (tags.length > 20 || tags.some((tag) => tag.length > 60)) {
        notify("请检查文档属性，最多 20 个标签，每个不超过 60 个字符", "error");
        return;
      }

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
        tags
      });

      setDoc(res.document);
      setEditing(false);
      // 刷新左侧树标题
      const treeRes = await getSpaceTree(spaceSlug);
      setTree(treeRes.tree);
      notify("文档已保存", "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const openCreateDialog = (
    parent: { id: string | null; title?: string },
    initialStep: "choose" | "doc" | "folder" = "choose"
  ) => {
    setCreateDialog({
      parentId: parent.id,
      parentTitle: parent.title,
      step: initialStep,
      title: ""
    });
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!space || !createDialog || createDialog.step === "choose") return;
    const trimmed = createDialog.title.trim();
    if (!trimmed) {
      notify(createDialog.step === "doc" ? "请输入文档标题" : "请输入文件夹名称", "error");
      return;
    }

    const kind = createDialog.step;
    const parentId = createDialog.parentId;
    setCreateDialog((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      const res = await createSpaceNode({
        spaceId: space.id,
        parentId,
        kind,
        title: trimmed
      });
      const treeRes = await getSpaceTree(space.slug);
      setTree(treeRes.tree);
      if (parentId) {
        setExpandedIds((prev) => new Set(prev).add(parentId));
      }
      const findPath = (items: SpaceNodeTreeItem[]): string | null => {
        for (const item of items) {
          if (item.id === res.node.id) return item.path;
          const found = findPath(item.children);
          if (found) return found;
        }
        return null;
      };
      const targetPath = findPath(treeRes.tree);
      setCreateDialog(null);
      closeMobileSidebar();
      notify(`已创建${kind === "doc" ? "文档" : "文件夹"}「${res.node.title}」`, "success");
      if (targetPath) {
        navigate(buildSpaceDocHref(targetPath));
      }
    } catch (cause) {
      setCreateDialog((prev) => (prev ? { ...prev, submitting: false } : null));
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
      const isImage = file.type.startsWith("image/");
      const res = await uploadSpaceAsset(space.id, file, {
        parentId: uploadTargetParentRef.current,
        attachToTree: true,
        ...(isImage ? { subFolder: "assets" } : {})
      });
      const treeRes = await getSpaceTree(space.slug);
      setTree(treeRes.tree);
      if (uploadTargetParentRef.current) {
        setExpandedIds((prev) => new Set(prev).add(uploadTargetParentRef.current!));
      }
      closeMobileSidebar();
      notify(
        isImage ? `已上传图片至 assets/：「${res.asset.filename}」` : `已上传「${res.asset.filename}」`,
        "success"
      );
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

  const renameValidation = useMemo(() => {
    if (!actionDialog || actionDialog.mode !== "rename") return null;
    const siblingNames = collectSiblingNames(
      tree,
      actionDialog.node.id,
      actionDialog.node.parentId ?? null
    );
    return validateNodeSlug(actionDialog.slugValue, actionDialog.node.name, siblingNames);
  }, [actionDialog, tree]);

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionDialog || !space) return;
    const targetNode = actionDialog.node;
    const nextTitle = actionDialog.renameValue.trim();
    if (!nextTitle) {
      notify("名称不能为空", "error");
      return;
    }

    const localSiblings = collectSiblingNames(tree, targetNode.id, targetNode.parentId ?? null);
    const slugCheck = validateNodeSlug(actionDialog.slugValue, targetNode.name, localSiblings);
    if (!slugCheck.ok) {
      notify(slugCheck.error, "error");
      return;
    }

    const titleChanged = nextTitle !== targetNode.title;
    if (!titleChanged && !slugCheck.changed) {
      setActionDialog(null);
      return;
    }

    setActionDialog((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      // 保存前先拉取最新目录树做一次远端查重，降低多端/CLI 并发改名冲突概率
      if (slugCheck.changed) {
        const latestTreeRes = await getSpaceTree(space.slug);
        const latestSiblings = collectSiblingNames(
          latestTreeRes.tree,
          targetNode.id,
          targetNode.parentId ?? null
        );
        const latestCheck = validateNodeSlug(slugCheck.value, targetNode.name, latestSiblings);
        if (!latestCheck.ok) {
          setTree(latestTreeRes.tree);
          setActionDialog((prev) => (prev ? { ...prev, submitting: false } : null));
          notify(latestCheck.error, "error");
          return;
        }
      }

      const payload: { title?: string; name?: string } = {};
      if (titleChanged) payload.title = nextTitle;
      if (slugCheck.changed) payload.name = slugCheck.value;

      const res = await updateSpaceNode(targetNode.id, payload);
      setActionDialog(null);
      notify("已重命名", "success");

      const isViewingRenamedSubtree =
        slugCheck.changed &&
        (currentPath === targetNode.path || currentPath.startsWith(`${targetNode.path}/`));

      if (isViewingRenamedSubtree) {
        const subSuffix = currentPath.slice(targetNode.path.length);
        const suffixToStrip = `/${targetNode.name}`;
        const basePath = targetNode.path.endsWith(suffixToStrip)
          ? targetNode.path.slice(0, -suffixToStrip.length)
          : `/${space.slug}`;
        const nextPath = `${basePath}/${res.node.name}${subSuffix}`;
        const search = isFullscreen ? "?fullscreen=1" : "";
        navigate(`${buildSpaceDocHref(nextPath)}${search}`, { replace: true });
      } else {
        await loadWorkspace();
      }
    } catch (cause) {
      setActionDialog((prev) => (prev ? { ...prev, submitting: false } : null));
      if (slugCheck.changed) {
        void getSpaceTree(space.slug)
          .then((res) => setTree(res.tree))
          .catch(() => {});
      }
      const message = cause instanceof Error ? cause.message : "重命名失败";
      notify(
        /already exists/i.test(message) ? "同级目录已存在相同路径标识，请更换后重试" : message,
        "error"
      );
    }
  };

  const loadMoveTargetTree = useCallback(
    async (targetSpace: Space) => {
      setMoveLoadingTree(true);
      setMoveTargetTree([]);
      setMoveTargetParentId(null);
      try {
        const res = await getSpaceTree(targetSpace.slug);
        setMoveTargetTree(res.tree);
      } catch (cause) {
        notify(cause instanceof Error ? cause.message : "加载目标空间目录失败", "error");
      } finally {
        setMoveLoadingTree(false);
      }
    },
    [notify]
  );

  const openRelocateMode = () => {
    if (!actionDialog) return;
    setRelocateParentId(actionDialog.node.parentId ?? null);
    setRelocateFilter("");
    setActionDialog((prev) => (prev ? { ...prev, mode: "relocate" } : null));
  };

  const relocateOptions = useMemo(() => {
    if (!actionDialog || actionDialog.mode !== "relocate") return [];
    const all = flattenContainerNodes(tree, 0, actionDialog.node.id);
    const q = relocateFilter.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (opt) => opt.title.toLowerCase().includes(q) || opt.path.toLowerCase().includes(q)
    );
  }, [actionDialog, relocateFilter, tree]);

  const handleSubmitRelocate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionDialog || !space) return;
    const targetNode = actionDialog.node;
    if ((targetNode.parentId ?? null) === relocateParentId) {
      setActionDialog(null);
      return;
    }

    setActionDialog((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      const res = await updateSpaceNode(targetNode.id, {
        parentId: relocateParentId
      });
      setActionDialog(null);
      notify("已移动位置", "success");

      if (relocateParentId) {
        setExpandedIds((prev) => {
          const next = new Set(prev);
          next.add(relocateParentId);
          return next;
        });
      }

      const isViewingMovedSubtree =
        currentPath === targetNode.path || currentPath.startsWith(`${targetNode.path}/`);

      if (isViewingMovedSubtree) {
        const subSuffix = currentPath.slice(targetNode.path.length);
        const containers = flattenContainerNodes(tree, 0, targetNode.id);
        const parentContainer = relocateParentId
          ? containers.find((c) => c.id === relocateParentId)
          : null;
        const basePath = parentContainer ? parentContainer.path : `/${space.slug}`;
        const nextPath = `${basePath}/${res.node.name}${subSuffix}`;
        closeMobileSidebar();
        navigate(buildSpaceDocHref(nextPath));
      } else {
        await loadWorkspace();
      }
    } catch (cause) {
      setActionDialog((prev) => (prev ? { ...prev, submitting: false } : null));
      notify(cause instanceof Error ? cause.message : "移动位置失败", "error");
    }
  };

  const openMoveMode = async () => {
    if (!space || !user) return;
    setActionDialog((prev) => (prev ? { ...prev, mode: "move" } : null));
    setMoveLoadingSpaces(true);
    setMoveSpaces([]);
    setMoveTargetSpaceId("");
    setMoveTargetTree([]);
    setMoveTargetParentId(null);

    try {
      const res = await listSpaces();
      const candidates = res.spaces.filter(
        (s) => s.id !== space.id && (user.role === "admin" || s.ownerId === user.id)
      );
      setMoveSpaces(candidates);
      if (candidates.length > 0) {
        setMoveTargetSpaceId(candidates[0].id);
        void loadMoveTargetTree(candidates[0]);
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "加载空间列表失败", "error");
    } finally {
      setMoveLoadingSpaces(false);
    }
  };

  const handleSelectMoveSpace = (spaceId: string) => {
    setMoveTargetSpaceId(spaceId);
    const target = moveSpaces.find((s) => s.id === spaceId);
    if (target) {
      void loadMoveTargetTree(target);
    }
  };

  const handleSubmitMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionDialog || !moveTargetSpaceId) return;
    const targetSpace = moveSpaces.find((s) => s.id === moveTargetSpaceId);
    if (!targetSpace) return;

    const targetNode = actionDialog.node;
    setActionDialog((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      const res = await updateSpaceNode(targetNode.id, {
        spaceId: targetSpace.id,
        parentId: moveTargetParentId
      });
      setActionDialog(null);
      notify(`已将「${targetNode.title}」迁移至「${targetSpace.name}」`, "success");
      if (res.warnings && res.warnings.length > 0) {
        notify(`注意：${res.warnings[0]}`, "info");
      }

      const isViewingMovedSubtree =
        currentPath === targetNode.path || currentPath.startsWith(`${targetNode.path}/`);

      if (isViewingMovedSubtree) {
        const subSuffix = currentPath.slice(targetNode.path.length);
        const containers = flattenContainerNodes(moveTargetTree);
        const parentContainer = moveTargetParentId
          ? containers.find((c) => c.id === moveTargetParentId)
          : null;
        const basePath = parentContainer ? parentContainer.path : `/${targetSpace.slug}`;
        const nextPath = `${basePath}/${res.node.name}${subSuffix}`;
        closeMobileSidebar();
        navigate(buildSpaceDocHref(nextPath));
      } else {
        await loadWorkspace();
      }
    } catch (cause) {
      setActionDialog((prev) => (prev ? { ...prev, submitting: false } : null));
      notify(cause instanceof Error ? cause.message : "迁移失败", "error");
    }
  };

  const handleDeleteNode = async (target: SpaceNodeTreeItem) => {
    const hasKids = target.children.length > 0;
    const msg = hasKids
      ? `「${target.title}」包含子节点，确定递归删除整个子树吗？此操作不可恢复。`
      : `确定删除「${target.title}」吗？`;
    if (!window.confirm(msg)) return;
    setActionDialog(null);
    try {
      await deleteSpaceNode(target.id, hasKids);
      notify(`已删除「${target.title}」`, "success");
      if (target.path === currentPath) {
        closeMobileSidebar();
        navigate(`/spaces/${spaceSlug}`);
      } else {
        await loadWorkspace();
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "删除失败", "error");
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

  const recentDocs = useMemo(() => {
    const docs: SpaceNodeTreeItem[] = [];
    const collect = (items: SpaceNodeTreeItem[]) => {
      for (const item of items) {
        if (item.kind === "doc") docs.push(item);
        if (item.children.length > 0) collect(item.children);
      }
    };
    collect(tree);
    docs.sort((a, b) => {
      const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return diff !== 0 ? diff : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return docs.slice(0, 24);
  }, [tree]);

  const handleAddRichAsset = useCallback((ref: AssetRef) => {
    setRichAssets((prev) => (prev.some((a) => a.id === ref.id) ? prev : [...prev, ref]));
  }, []);

  const handleSpaceRichUpload = useCallback(
    async (file: File) => {
      if (!space) throw new Error("空间未加载");
      const res = await uploadSpaceAsset(space.id, file);
      return { id: res.asset.id, url: res.asset.url };
    },
    [space]
  );

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    const el = mdTextareaRef.current;
    if (!el) {
      setDraftContent((prev) => (prev ? `${prev}\n${snippet}` : snippet));
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    setDraftContent((prev) => prev.slice(0, start) + snippet + prev.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  const uploadMarkdownImages = useCallback(
    async (files: File[]) => {
      if (!space || files.length === 0) return;
      for (const file of files) {
        try {
          const res = await uploadSpaceAsset(space.id, file);
          insertMarkdownAtCursor(`![${file.name}](${res.asset.url})\n`);
          notify(`已上传「${file.name}」`, "success");
        } catch (cause) {
          notify(cause instanceof Error ? cause.message : "上传图片失败", "error");
        }
      }
    },
    [insertMarkdownAtCursor, notify, space]
  );

  const handleInsertAssetIntoDoc = useCallback(
    (assetItem: SpaceAsset) => {
      if (editorMode === "markdown") {
        insertMarkdownAtCursor(`![${assetItem.filename}](${assetItem.url})\n`);
        setImageLibraryOpen(false);
        notify("已插入图片", "success");
        return;
      }
      if (richEditorRef.current) {
        insertImageAtCursor(richEditorRef.current, assetItem.url, assetItem.filename);
        handleAddRichAsset({
          id: assetItem.id,
          url: assetItem.url,
          name: assetItem.filename,
          mime: assetItem.mimeType,
          size: assetItem.sizeBytes,
          createdAt: assetItem.createdAt
        });
        setImageLibraryOpen(false);
        notify("已插入图片", "success");
      }
    },
    [editorMode, handleAddRichAsset, insertMarkdownAtCursor, notify]
  );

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
          to={returnTo} state={returnState}
          className="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground"
        >
          {returnLabel}
        </Link>
      </div>
    );
  }

  if (isFullscreen && asset && !error) {
    return (
      <>
        <AssetPreview asset={asset} onNotify={notify} fullscreen />
        <ToastView toasts={toasts} onDismiss={dismiss} />
      </>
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

      {/* 移动端抽屉遮罩 */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/45 backdrop-blur-[1px] md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* 左侧飞书式文档树边栏（桌面端分栏 / 移动端抽屉） */}
      <aside
        inert={!sidebarOpen}
        className={`fixed inset-y-0 left-0 z-40 flex w-[82vw] max-w-xs shrink-0 flex-col border-r border-border bg-background/95 shadow-2xl backdrop-blur-md transition-transform duration-200 md:static md:z-auto md:max-w-none md:bg-background/80 md:shadow-none md:transition-all ${
          sidebarOpen
            ? "translate-x-0 md:w-72"
            : "-translate-x-full md:w-0 md:translate-x-0 md:overflow-hidden md:border-r-0"
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-3">
          <Link
            to={returnTo} state={returnState}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            title={returnLabel}
          >
            <ArrowLeftIcon className="h-4 w-4" />
          </Link>

          <Link
            to={`/spaces/${spaceSlug}`}
            onClick={closeMobileSidebar}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            {space?.icon && <span className="text-base">{space.icon}</span>}
            <span className="truncate text-sm font-semibold text-foreground">{space?.name}</span>
          </Link>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
            aria-label="关闭目录"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-2">
          <input
            type="search"
            value={treeFilter}
            onChange={(e) => setTreeFilter(e.target.value)}
            placeholder="筛选目录..."
            className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background/60 px-2.5 text-sm outline-none focus:border-accent md:h-8 md:text-xs"
          />
          <button
            type="button"
            onClick={() => setImageLibraryOpen(true)}
            title="空间图片库"
            aria-label="空间图片库"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground transition hover:border-accent hover:bg-muted/60 hover:text-foreground md:h-8 md:w-8"
          >
            <ImageIcon className="h-4 w-4" />
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={() => openCreateDialog({ id: null, title: space?.name })}
              title="新建文档、文件夹或上传文件"
              aria-label="新建"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground transition hover:border-accent hover:bg-muted/60 hover:text-foreground md:h-8 md:w-8"
            >
              <PlusIcon className="h-4 w-4" />
            </button>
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
              onSelectNode={closeMobileSidebar}
              onOpenCreate={(parent) => openCreateDialog(parent)}
              onOpenActions={(item) =>
                setActionDialog({ node: item, mode: "menu", renameValue: item.title, slugValue: item.name })
              }
            />
          )}
        </nav>
      </aside>

      {/* 右侧主区域 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶栏面包屑与操作 */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-1 border-b border-border bg-background/70 px-2 backdrop-blur-md sm:gap-3 sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-1 text-sm sm:gap-2">
            {!editing && (
              <Link to={returnTo} state={returnState} aria-label={returnLabel}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-muted md:hidden">
                <ArrowLeftIcon className="h-4 w-4" />
              </Link>
            )}
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              title={sidebarOpen ? "收起目录" : "展开目录"}
            >
              <ListIcon className="h-4 w-4" />
            </button>

            <nav className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-xs text-muted-foreground">
              <div className={editing ? "hidden min-w-0 max-w-[40%] items-center gap-1.5 overflow-hidden xl:flex" : "contents"}>
                <Link to={`/spaces/${spaceSlug}`} className="truncate hover:text-foreground">
                  {space?.name}
                </Link>
                {ancestors.map((anc, idx) => {
                  const ancPath = `/${spaceSlug}/${ancestors
                    .slice(0, idx + 1)
                    .map((a) => a.name)
                    .join("/")}`;
                  return (
                    <span key={anc.id} className="flex items-center gap-1.5">
                      <span>/</span>
                      <Link to={buildSpaceDocHref(ancPath)} className="truncate hover:text-foreground">
                        {anc.title}
                      </Link>
                    </span>
                  );
                })}
              </div>
              {editing && doc ? (
                <>
                  <span className="hidden xl:inline">/</span>
                  <input aria-label="文档标题" placeholder="文档标题" maxLength={240} enterKeyHint="done"
                    value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)}
                    onBlur={() => { if (!draftTitle.trim()) setDraftTitle(doc.title); }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    className="h-9 min-w-0 flex-1 truncate rounded-md bg-transparent px-1 text-base font-medium text-foreground outline-none hover:bg-muted/50 focus:bg-muted focus:ring-1 focus:ring-accent sm:px-2 sm:text-sm max-sm:focus:absolute max-sm:focus:inset-x-2 max-sm:focus:z-10 max-sm:focus:bg-background" />
                </>
              ) : node && (
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <span>/</span>
                  <span className="truncate">{node.title}</span>
                </span>
              )}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-2">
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
                <select aria-label="编辑模式" value={editorMode}
                  onChange={(e) => handleSwitchEditorMode(e.target.value as DocumentContentFormat)}
                  className="h-9 w-14 rounded-md bg-muted px-1 text-xs lg:hidden">
                  <option value="markdown">MD</option>
                  <option value="lexical">富文本</option>
                </select>
                <div className="hidden items-center rounded-lg border border-border bg-muted/40 p-0.5 text-xs lg:flex">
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

                {editorMode === "markdown" && (
                  <button
                    type="button"
                    onClick={() => setMdPreviewOpen((v) => !v)}
                    aria-pressed={mdPreviewOpen}
                    title={mdPreviewOpen ? "关闭预览" : "预览"}
                    className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs transition ${
                      mdPreviewOpen
                        ? "border-accent/50 bg-accent/10 text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {mdPreviewOpen ? (
                      <EyeSlashIcon className="h-3.5 w-3.5" />
                    ) : (
                      <EyeIcon className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden sm:inline">{mdPreviewOpen ? "隐藏预览" : "预览"}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setImageLibraryOpen(true)}
                  title="插入或管理空间图片"
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">图片</span>
                </button>

                <DocumentProperties tags={draftTags} input={tagInput} excerpt={draftExcerpt}
                  onTags={setDraftTags} onInput={setTagInput} onExcerpt={setDraftExcerpt} />
                <button
                  type="button"
                  aria-label="取消编辑"
                  onClick={() => setEditing(false)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <XIcon size={16} className="sm:hidden" />
                  <span className="hidden sm:inline">取消</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDocument()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-60"
                >
                  <FloppyDiskIcon className="hidden h-3.5 w-3.5 sm:block" />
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
              {editorMode === "markdown" ? (
                <div
                  className={`grid min-h-0 flex-1 grid-cols-1 ${
                    mdPreviewOpen ? "lg:grid-cols-2" : "lg:grid-cols-1"
                  }`}
                >
                  <textarea
                    ref={mdTextareaRef}
                    autoFocus
                    aria-label="Markdown 正文"
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    onPaste={(e) => {
                      const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
                        f.type.startsWith("image/")
                      );
                      if (files.length > 0) {
                        e.preventDefault();
                        void uploadMarkdownImages(files);
                      }
                    }}
                    onDrop={(e) => {
                      const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
                        f.type.startsWith("image/")
                      );
                      if (files.length > 0) {
                        e.preventDefault();
                        void uploadMarkdownImages(files);
                      }
                    }}
                    placeholder="使用 Markdown 编写正文（支持粘贴或拖拽图片直接上传）..."
                    className={`h-full min-h-[420px] w-full resize-none bg-transparent p-4 font-mono text-sm leading-relaxed text-foreground outline-none md:p-6 ${
                      mdPreviewOpen
                        ? "hidden lg:block lg:border-r lg:border-border"
                        : "block lg:px-[max(1.5rem,calc(50%_-_24rem))] lg:text-base lg:leading-7"
                    }`}
                  />
                  {mdPreviewOpen && (
                    <div className="min-h-0 overflow-y-auto p-4 md:p-6">
                      <MarkdownView content={draftContent || "*预览区域*"} currentPath={currentPath} />
                    </div>
                  )}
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
                      uploadFile={handleSpaceRichUpload}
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
            <div className="mx-auto flex w-full max-w-[1100px] gap-10 px-4 py-6 md:px-10 md:py-8">
              <article className="min-w-0 flex-1">
                <header className="mb-8 border-b border-border/70 pb-6">
                  <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground md:text-4xl">
                    {doc.title}
                  </h1>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                    <span>更新于 {formatPostDate(doc.updatedAt)}</span>
                    <span>·</span>
                    <span>约 {estimateReadingMinutes(doc.content)} 分钟阅读</span>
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
                    <LazyLexicalReadOnlyView
                      currentPath={currentPath}
                      editorState={doc.richContent as SerializedEditorState}
                    />
                  </Suspense>
                ) : (
                  <MarkdownView content={readingContent || (doc.content ? "" : "*暂无正文内容*")} currentPath={currentPath} />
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

                {doc.links && (doc.links.backlinks.length > 0 || doc.links.outbound.length > 0) && (
                  <section className="mt-10 space-y-6 border-t border-border/70 pt-6">
                    {doc.links.backlinks.length > 0 && (
                      <div>
                        <h2 className="m-0 mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          引用本文（{doc.links.backlinks.length}）
                        </h2>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {doc.links.backlinks.map((item) => (
                            <Link
                              key={`in-${item.path}`}
                              to={buildSpaceDocHref(item.path, item.spaceSlug)}
                              className="group flex min-w-0 flex-col justify-center rounded-xl border border-border bg-card/40 px-3.5 py-2.5 transition hover:border-accent"
                            >
                              <span className="truncate text-sm font-medium text-foreground group-hover:text-accent">
                                {item.title}
                              </span>
                              <span className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                {item.path}
                              </span>
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}

                    {doc.links.outbound.length > 0 && (
                      <div>
                        <h2 className="m-0 mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          本文引用（{doc.links.outbound.length}）
                        </h2>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {doc.links.outbound.map((item) =>
                            item.broken ? (
                              <div
                                key={`out-${item.path}`}
                                className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 px-3.5 py-2.5 opacity-80"
                              >
                                <div className="min-w-0">
                                  <div className="truncate text-sm text-muted-foreground">{item.title}</div>
                                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80">
                                    {item.path}
                                  </div>
                                </div>
                                <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                                  待创建
                                </span>
                              </div>
                            ) : (
                              <Link
                                key={`out-${item.path}`}
                                to={buildSpaceDocHref(item.path, item.spaceSlug)}
                                className="group flex min-w-0 flex-col justify-center rounded-xl border border-border bg-card/40 px-3.5 py-2.5 transition hover:border-accent"
                              >
                                <span className="truncate text-sm font-medium text-foreground group-hover:text-accent">
                                  {item.title}
                                </span>
                                <span className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                  {item.path}
                                </span>
                              </Link>
                            )
                          )}
                        </div>
                      </div>
                    )}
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
            <div className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-8">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/70 pb-5">
                <div className="min-w-0">
                  <h1 className="m-0 truncate text-xl font-semibold text-foreground md:text-2xl">
                    {node?.title ?? asset.filename}
                  </h1>
                  <p className="m-0 mt-1 truncate font-mono text-xs text-muted-foreground">
                    {asset.mimeType} · {formatBytes(asset.sizeBytes)} · {currentPath}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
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

              <AssetPreview
                asset={asset}
                onNotify={notify}
                fullscreenHref={`${buildSpaceDocHref(currentPath)}?fullscreen=1`}
              />
            </div>
          ) : (
            /* 空间根或文件夹视图 */
            <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8 md:px-10">
              {!node && space?.coverImageUrl && (
                <div
                  className="mb-6 h-36 w-full rounded-2xl border border-border bg-cover bg-center sm:h-44"
                  style={{ backgroundImage: `url(${space.coverImageUrl})` }}
                />
              )}

              <div className="flex flex-col gap-4 border-b border-border/70 pb-6 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0 sm:flex-1">
                  {!node && space && (
                    <div className="mb-2.5 flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          space.visibility === "public"
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {space.visibility === "public" ? (
                          <>
                            <GlobeHemisphereWestIcon className="h-3 w-3" /> 公开空间
                          </>
                        ) : (
                          <>
                            <LockSimpleIcon className="h-3 w-3" /> 私有空间
                          </>
                        )}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">/{space.slug}</span>
                    </div>
                  )}

                  <h1 className="m-0 flex items-center gap-2.5 text-2xl font-semibold text-foreground sm:text-3xl">
                    {!node && space?.icon && <span className="shrink-0 text-2xl leading-none sm:text-3xl">{space.icon}</span>}
                    <span className="break-words">{node ? node.title : space?.name}</span>
                  </h1>
                  {(node || space?.description) && (
                    <p className="m-0 mt-2 break-all text-sm leading-relaxed text-muted-foreground">
                      {node ? currentPath : space?.description}
                    </p>
                  )}
                </div>

                {canEdit && (
                  <div className="flex items-center gap-2 sm:shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        openCreateDialog({ id: node?.id ?? null, title: node?.title ?? space?.name })
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:opacity-90"
                    >
                      <PlusIcon className="h-4 w-4" />
                      新建
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageLibraryOpen(true)}
                      title="空间图片库"
                      aria-label="空间图片库"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:border-accent hover:text-foreground"
                    >
                      <ImageIcon className="h-4 w-4" />
                    </button>
                    {!node && space && (
                      <button
                        type="button"
                        onClick={() => setSpaceSettingsOpen(true)}
                        title="空间设置"
                        aria-label="空间设置"
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:border-accent hover:text-foreground"
                      >
                        <GearSixIcon className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {!node ? (
                <section className="mt-8">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="m-0 text-sm font-medium text-muted-foreground">最近新增文档</h2>
                    {recentDocs.length > 0 && (
                      <span className="font-mono text-xs text-muted-foreground">
                        共 {recentDocs.length} 篇
                      </span>
                    )}
                  </div>
                  {recentDocs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                      暂无文档
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {recentDocs.map((item) => {
                        const relPath =
                          space && item.path.startsWith(`/${space.slug}/`)
                            ? item.path.slice(space.slug.length + 2)
                            : item.path;
                        const parentDir = relPath.includes("/")
                          ? relPath.slice(0, relPath.lastIndexOf("/"))
                          : "根目录";
                        return (
                          <Link
                            key={item.id}
                            to={buildSpaceDocHref(item.path)}
                            className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-4 py-3.5 transition hover:border-accent"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <NodeIcon node={item} />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-medium text-foreground">
                                  {item.title}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 truncate text-[11px] text-muted-foreground">
                                  <span className="truncate font-mono">{parentDir}</span>
                                  <span>·</span>
                                  <span className="shrink-0">{formatPostDate(item.createdAt)}</span>
                                </div>
                              </div>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </section>
              ) : children.length === 0 ? (
                <div className="mt-10 rounded-2xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                  空目录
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
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* 新建类型选择 / 输入弹窗（可视区偏上悬浮卡片，跟随软键盘自动退让） */}
      {createDialog && (
        <DialogOverlay
          closeDisabled={createDialog.submitting}
          onClose={() => setCreateDialog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建内容"
            className="max-h-[var(--dialog-max-h,calc(100dvh-2rem))] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-background p-5 shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="m-0 text-base font-semibold text-foreground">
                  {createDialog.step === "choose"
                    ? "新建内容"
                    : createDialog.step === "doc"
                      ? "新建文档"
                      : "新建文件夹"}
                </h2>
                <p className="m-0 mt-0.5 truncate text-xs text-muted-foreground">
                  位置：{createDialog.parentId ? createDialog.parentTitle || "当前节点" : `${space?.name ?? "空间"}（根目录）`}
                </p>
              </div>
              <button
                type="button"
                disabled={createDialog.submitting}
                onClick={() => setCreateDialog(null)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="关闭"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            {createDialog.step === "choose" ? (
              <div className="grid gap-2.5">
                <button
                  type="button"
                  onClick={() => setCreateDialog((prev) => (prev ? { ...prev, step: "doc" } : null))}
                  className="flex items-center gap-3.5 rounded-xl border border-border bg-card/50 px-4 py-3.5 text-left transition hover:border-accent hover:bg-muted/40 active:scale-[0.99]"
                >
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    <FileTextIcon className="h-5 w-5" />
                  </span>
                  <span className="text-sm font-medium text-foreground">新建文档</span>
                </button>

                <button
                  type="button"
                  onClick={() => setCreateDialog((prev) => (prev ? { ...prev, step: "folder" } : null))}
                  className="flex items-center gap-3.5 rounded-xl border border-border bg-card/50 px-4 py-3.5 text-left transition hover:border-accent hover:bg-muted/40 active:scale-[0.99]"
                >
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                    <FolderPlusIcon className="h-5 w-5" />
                  </span>
                  <span className="text-sm font-medium text-foreground">新建文件夹</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const pid = createDialog.parentId;
                    setCreateDialog(null);
                    triggerUpload(pid);
                  }}
                  className="flex items-center gap-3.5 rounded-xl border border-border bg-card/50 px-4 py-3.5 text-left transition hover:border-accent hover:bg-muted/40 active:scale-[0.99]"
                >
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
                    <UploadSimpleIcon className="h-5 w-5" />
                  </span>
                  <span className="text-sm font-medium text-foreground">上传文件</span>
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSubmitCreate(e)} className="space-y-4">
                <input
                  autoFocus
                  type="text"
                  value={createDialog.title}
                  onChange={(e) =>
                    setCreateDialog((prev) => (prev ? { ...prev, title: e.target.value } : null))
                  }
                  placeholder={createDialog.step === "doc" ? "请输入文档标题..." : "请输入文件夹名称..."}
                  className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-base text-foreground outline-none focus:border-accent sm:text-sm"
                />
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={createDialog.submitting}
                    onClick={() =>
                      setCreateDialog((prev) => (prev ? { ...prev, step: "choose", title: "" } : null))
                    }
                    className="h-10 rounded-xl border border-border px-4 text-xs text-muted-foreground hover:text-foreground"
                  >
                    返回选择
                  </button>
                  <button
                    type="submit"
                    disabled={createDialog.submitting || !createDialog.title.trim()}
                    className="h-10 rounded-xl bg-primary px-5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {createDialog.submitting ? "创建中..." : "确定创建"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </DialogOverlay>
      )}

      {/* 节点更多操作 / 重命名 / 跨空间迁移弹窗（可视区偏上悬浮卡片，跟随软键盘自适应） */}
      {actionDialog && (
        <DialogOverlay
          closeDisabled={actionDialog.submitting}
          onClose={() => setActionDialog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="节点操作"
            className={`max-h-[var(--dialog-max-h,calc(100dvh-2rem))] w-full overflow-y-auto rounded-2xl border border-border bg-background p-5 shadow-2xl ${
              actionDialog.mode === "move" || actionDialog.mode === "relocate" ? "max-w-md" : "max-w-sm"
            }`}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <NodeIcon node={actionDialog.node} />
                <div className="min-w-0">
                  <h2 className="m-0 truncate text-sm font-semibold text-foreground">
                    {actionDialog.mode === "rename"
                      ? "重命名"
                      : actionDialog.mode === "relocate"
                        ? "移动位置"
                        : actionDialog.mode === "move"
                          ? "迁移到其他空间"
                          : actionDialog.node.title}
                  </h2>
                  {(actionDialog.mode === "move" || actionDialog.mode === "relocate") && (
                    <p className="m-0 mt-0.5 truncate text-xs text-muted-foreground">
                      资源：{actionDialog.node.title}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={actionDialog.submitting}
                onClick={() => setActionDialog(null)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="关闭"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            {actionDialog.mode === "menu" ? (
              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const targetPath = actionDialog.node.path;
                    setActionDialog(null);
                    const ok = await copyText(targetPath);
                    notify(ok ? `已复制路径：${targetPath}` : "复制失败", ok ? "success" : "error");
                  }}
                  className="flex h-11 items-center gap-3 rounded-xl border border-border bg-card/50 px-3.5 text-sm text-foreground transition hover:border-accent hover:bg-muted/40"
                >
                  <LinkIcon className="h-4 w-4 text-muted-foreground" />
                  复制虚拟路径
                </button>
                {actionDialog.node.kind !== "asset" && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = actionDialog.node;
                      setActionDialog(null);
                      openCreateDialog({ id: target.id, title: target.title });
                    }}
                    className="flex h-11 items-center gap-3 rounded-xl border border-border bg-card/50 px-3.5 text-sm text-foreground transition hover:border-accent hover:bg-muted/40"
                  >
                    <PlusIcon className="h-4 w-4 text-muted-foreground" />
                    在此新建内容
                  </button>
                )}
                <button
                  type="button"
                  onClick={openRelocateMode}
                  className="flex h-11 items-center gap-3 rounded-xl border border-border bg-card/50 px-3.5 text-sm text-foreground transition hover:border-accent hover:bg-muted/40"
                >
                  <FolderOpenIcon className="h-4 w-4 text-muted-foreground" />
                  移动位置
                </button>
                <button
                  type="button"
                  onClick={() => void openMoveMode()}
                  className="flex h-11 items-center gap-3 rounded-xl border border-border bg-card/50 px-3.5 text-sm text-foreground transition hover:border-accent hover:bg-muted/40"
                >
                  <ArrowsLeftRightIcon className="h-4 w-4 text-muted-foreground" />
                  迁移到其他空间
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setActionDialog((prev) =>
                      prev
                        ? {
                            ...prev,
                            mode: "rename",
                            renameValue: prev.node.title,
                            slugValue: prev.node.name
                          }
                        : null
                    )
                  }
                  className="flex h-11 items-center gap-3 rounded-xl border border-border bg-card/50 px-3.5 text-sm text-foreground transition hover:border-accent hover:bg-muted/40"
                >
                  <PencilSimpleIcon className="h-4 w-4 text-muted-foreground" />
                  重命名
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteNode(actionDialog.node)}
                  className="flex h-11 items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 text-sm text-destructive transition hover:bg-destructive/15"
                >
                  <TrashIcon className="h-4 w-4" />
                  删除
                </button>
              </div>
            ) : actionDialog.mode === "relocate" ? (
              <form onSubmit={(e) => void handleSubmitRelocate(e)} className="space-y-3.5">
                <div className="relative">
                  <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={relocateFilter}
                    onChange={(e) => setRelocateFilter(e.target.value)}
                    placeholder="搜索目标目录或父文档..."
                    className="h-10 w-full rounded-xl border border-border bg-background pl-8 pr-8 text-base text-foreground outline-none focus:border-accent sm:h-9 sm:text-xs"
                  />
                  {relocateFilter && (
                    <button
                      type="button"
                      onClick={() => setRelocateFilter("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      aria-label="清空搜索"
                    >
                      <XIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="max-h-60 space-y-1 overflow-y-auto rounded-xl border border-border bg-card/30 p-1.5">
                  {!relocateFilter.trim() && (
                    <button
                      type="button"
                      onClick={() => setRelocateParentId(null)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                        relocateParentId === null
                          ? "bg-accent/15 font-medium text-accent"
                          : "text-foreground/85 hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2 truncate">
                        <FolderIcon className="h-3.5 w-3.5 shrink-0 text-amber-500/90" />
                        <span className="truncate">空间根目录（/{space?.slug}）</span>
                      </span>
                      {(actionDialog.node.parentId ?? null) === null && (
                        <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          当前位置
                        </span>
                      )}
                    </button>
                  )}

                  {relocateOptions.length === 0 && relocateFilter.trim() ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的目标目录</p>
                  ) : (
                    relocateOptions.map((opt) => {
                      const selected = relocateParentId === opt.id;
                      const isCurrentParent = actionDialog.node.parentId === opt.id;
                      const searching = Boolean(relocateFilter.trim());
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRelocateParentId(opt.id)}
                          style={{ paddingLeft: searching ? "10px" : `${opt.depth * 14 + 10}px` }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg py-2 pr-2.5 text-left text-xs transition ${
                            selected
                              ? "bg-accent/15 font-medium text-accent"
                              : "text-foreground/85 hover:bg-muted/60"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <NodeIcon node={{ kind: opt.kind, icon: opt.icon }} />
                              <span className="truncate">{opt.title}</span>
                            </div>
                            {searching && (
                              <div className="mt-0.5 truncate pl-6 font-mono text-[10px] text-muted-foreground">
                                {opt.path}
                              </div>
                            )}
                          </div>
                          {isCurrentParent && (
                            <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              当前位置
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {actionDialog.node.children.length > 0 && (
                  <p className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                    该节点包含子内容，将连同其下所有子文档、子目录与附件一并移动，并自动更新站内链接。
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={actionDialog.submitting}
                    onClick={() =>
                      setActionDialog((prev) => (prev ? { ...prev, mode: "menu" } : null))
                    }
                    className="h-10 rounded-xl border border-border px-4 text-xs text-muted-foreground hover:text-foreground"
                  >
                    返回
                  </button>
                  <button
                    type="submit"
                    disabled={
                      actionDialog.submitting ||
                      (actionDialog.node.parentId ?? null) === relocateParentId
                    }
                    className="h-10 rounded-xl bg-primary px-5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {actionDialog.submitting ? "移动中..." : "确认移动"}
                  </button>
                </div>
              </form>
            ) : actionDialog.mode === "move" ? (
              <form onSubmit={(e) => void handleSubmitMove(e)} className="space-y-4">
                {moveLoadingSpaces ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">加载可用空间...</p>
                ) : moveSpaces.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                    暂无其他可迁移的知识库空间，请先在管理页创建新空间。
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                        选择目标空间
                      </label>
                      <div className="grid max-h-36 gap-1.5 overflow-y-auto pr-0.5">
                        {moveSpaces.map((s) => {
                          const selected = s.id === moveTargetSpaceId;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => handleSelectMoveSpace(s.id)}
                              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition ${
                                selected
                                  ? "border-accent bg-accent/10 text-foreground"
                                  : "border-border bg-card/40 text-foreground/85 hover:border-accent/50"
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2 truncate">
                                {s.icon && <span className="text-base leading-none">{s.icon}</span>}
                                <span className="truncate font-medium">{s.name}</span>
                              </span>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
                                  s.visibility === "public"
                                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                    : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {s.visibility === "public" ? (
                                  <>
                                    <GlobeHemisphereWestIcon className="h-3 w-3" />
                                    公开
                                  </>
                                ) : (
                                  <>
                                    <LockSimpleIcon className="h-3 w-3" />
                                    私有
                                  </>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                        目标目录位置
                      </label>
                      {moveLoadingTree ? (
                        <p className="py-4 text-center text-xs text-muted-foreground">加载目标目录...</p>
                      ) : (
                        <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-border bg-card/30 p-1.5">
                          <button
                            type="button"
                            onClick={() => setMoveTargetParentId(null)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                              moveTargetParentId === null
                                ? "bg-accent/15 font-medium text-accent"
                                : "text-foreground/85 hover:bg-muted/60"
                            }`}
                          >
                            <FolderIcon className="h-3.5 w-3.5 shrink-0 text-amber-500/90" />
                            <span className="truncate">空间根目录（/）</span>
                          </button>

                          {flattenContainerNodes(moveTargetTree).map((opt) => {
                            const selected = moveTargetParentId === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setMoveTargetParentId(opt.id)}
                                style={{ paddingLeft: `${opt.depth * 14 + 10}px` }}
                                className={`flex w-full items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-xs transition ${
                                  selected
                                    ? "bg-accent/15 font-medium text-accent"
                                    : "text-foreground/85 hover:bg-muted/60"
                                }`}
                              >
                                <NodeIcon node={{ kind: opt.kind, icon: opt.icon }} />
                                <span className="truncate">{opt.title}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {actionDialog.node.children.length > 0 && (
                      <p className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                        该节点包含子节点，将连同其下所有子文档、子目录与附件一并迁移。
                      </p>
                    )}
                  </>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={actionDialog.submitting}
                    onClick={() =>
                      setActionDialog((prev) => (prev ? { ...prev, mode: "menu" } : null))
                    }
                    className="h-10 rounded-xl border border-border px-4 text-xs text-muted-foreground hover:text-foreground"
                  >
                    返回
                  </button>
                  <button
                    type="submit"
                    disabled={actionDialog.submitting || !moveTargetSpaceId || moveLoadingSpaces}
                    className="h-10 rounded-xl bg-primary px-5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {actionDialog.submitting ? "迁移中..." : "确认迁移"}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={(e) => void handleSubmitRename(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="rename-node-title"
                    className="mb-1.5 block text-xs font-medium text-muted-foreground"
                  >
                    显示名称
                  </label>
                  <input
                    id="rename-node-title"
                    autoFocus
                    type="text"
                    value={actionDialog.renameValue}
                    onChange={(e) =>
                      setActionDialog((prev) => (prev ? { ...prev, renameValue: e.target.value } : null))
                    }
                    placeholder="请输入显示名称..."
                    className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-base text-foreground outline-none focus:border-accent sm:text-sm"
                  />
                </div>

                <div>
                  <label
                    htmlFor="rename-node-slug"
                    className="mb-1.5 flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground"
                  >
                    <span>路径标识（Slug）</span>
                    <span className="truncate font-mono text-[11px] font-normal">
                      {(actionDialog.node.path.endsWith(`/${actionDialog.node.name}`)
                        ? actionDialog.node.path.slice(0, -actionDialog.node.name.length)
                        : `/${space?.slug ?? ""}/`) + (actionDialog.slugValue.trim() || actionDialog.node.name)}
                    </span>
                  </label>
                  <input
                    id="rename-node-slug"
                    type="text"
                    value={actionDialog.slugValue}
                    onChange={(e) =>
                      setActionDialog((prev) => (prev ? { ...prev, slugValue: e.target.value } : null))
                    }
                    placeholder="例如：wave-dash 或 cli-guide-2026"
                    className={`h-11 w-full rounded-xl border bg-background px-3.5 font-mono text-base text-foreground outline-none sm:text-sm ${
                      renameValidation && !renameValidation.ok
                        ? "border-destructive focus:border-destructive"
                        : "border-border focus:border-accent"
                    }`}
                  />
                  {renameValidation && !renameValidation.ok ? (
                    <p className="m-0 mt-1.5 text-xs text-destructive">{renameValidation.error}</p>
                  ) : (
                    <p className="m-0 mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                      可选修改为英文、数字、点、下划线或连字符。保存时会自动查重；站内链接自动同步，已分享外链路径会变化。
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={actionDialog.submitting}
                    onClick={() => setActionDialog(null)}
                    className="h-10 rounded-xl border border-border px-4 text-xs text-muted-foreground hover:text-foreground"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={
                      actionDialog.submitting ||
                      !actionDialog.renameValue.trim() ||
                      Boolean(renameValidation && !renameValidation.ok)
                    }
                    className="h-10 rounded-xl bg-primary px-5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {actionDialog.submitting ? "保存中..." : "保存"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </DialogOverlay>
      )}

      <SpaceSettingsDialog
        space={spaceSettingsOpen ? space : null}
        lockSlugChange={editing}
        onClose={() => setSpaceSettingsOpen(false)}
        onSaved={(updated, previousSlug) => {
          setSpace(updated);
          setSpaceSettingsOpen(false);
          if (updated.slug !== previousSlug) {
            const suffix = currentPath.startsWith(`/${previousSlug}/`)
              ? currentPath.slice(previousSlug.length + 1)
              : "";
            const nextVirtualPath = `/${updated.slug}${suffix}`;
            const search = isFullscreen ? "?fullscreen=1" : "";
            navigate(`${buildSpaceDocHref(nextVirtualPath, updated.slug)}${search}`, {
              replace: true
            });
          }
        }}
        onDeleted={() => {
          setSpaceSettingsOpen(false);
          navigate("/admin", { replace: true });
        }}
        notify={notify}
      />

      {space && (
        <SpaceImageLibraryDialog
          open={imageLibraryOpen}
          spaceId={space.id}
          spaceName={space.name}
          canEdit={canEdit}
          onClose={() => setImageLibraryOpen(false)}
          onNotify={notify}
          onInsert={editing ? handleInsertAssetIntoDoc : undefined}
          onDeleted={() => {
            void getSpaceTree(space.slug)
              .then((res) => setTree(res.tree))
              .catch(() => {});
          }}
        />
      )}

      <LinkCardDialog
        open={linkCardOpen}
        onClose={() => setLinkCardOpen(false)}
        onSubmit={handleLinkCardSubmit}
      />
      <ToastView toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
