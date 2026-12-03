export type NoteVisibility = "published" | "archived" | "all";

export interface BlogNote {
  id: string;
  userId: string;
  /** 笔记日期，YYYY-MM-DD */
  date: string;
  content: string;
  isPublic: boolean;
  isArchived: boolean;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateNoteInput {
  /** 可选，缺省用当天日期 */
  date?: string;
  content: string;
  isPublic?: boolean;
  tags?: string[];
}

export interface UpdateNoteInput {
  date?: string;
  content?: string;
  isPublic?: boolean;
  isArchived?: boolean;
  tags?: string[];
}

export interface NoteListResult {
  notes: BlogNote[];
  total: number;
}

export interface NoteCalendarIndex {
  /** date (YYYY-MM-DD) -> 当天可见笔记数 */
  index: Record<string, number>;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface CurrentUser {
  id: string;
  email: string;
  name?: string;
  role: "admin" | "user";
}

export interface InviteCode {
  id: string;
  code: string;
  createdBy?: string;
  usedCount: number;
  maxUses?: number;
  expiresAt?: string;
  disabledAt?: string;
  createdAt: string;
}

/** 语法高亮模式；空字符串表示 Raw 纯文本 */
export type HlMode = "" | "json" | "js" | "ts" | "html" | "css" | "xml" | "md" | "sql" | "yaml" | "sh" | "py" | "text";

export interface TextCardWorkspace {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface TextCardWorkspaceWithCount extends TextCardWorkspace {
  paneCount: number;
}

export interface TextCardPane {
  id: string;
  workspaceId: string;
  title: string;
  content: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  hlMode: HlMode;
  minimized: boolean;
  wordWrap: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateTextCardWorkspaceInput {
  name: string;
}

export interface CreateTextCardPaneInput {
  x?: number;
  y?: number;
}

export interface UpdateTextCardPaneInput {
  title?: string;
  content?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  hlMode?: HlMode;
  minimized?: boolean;
  wordWrap?: boolean;
}

/** import 单项；兼容 tool-station v1 字段名 */
export interface ImportTextCardPaneInput {
  title?: string;
  content?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  hlMode?: string;
  /** tool-station 遗留字段：true 且无 hlMode 时映射为 json */
  highlightOn?: boolean;
  minimized?: boolean;
  wordWrap?: boolean;
}

export interface ImportTextCardPanesInput {
  panes: ImportTextCardPaneInput[];
}

// ---------------------------------------------------------------------------
// Document Spaces (Spaces, Nodes, Documents, Assets, FS)
// ---------------------------------------------------------------------------

export type SpaceVisibility = "public" | "private";
export type SpaceNodeKind = "folder" | "doc" | "asset";
export type DocumentContentFormat = "markdown" | "lexical";

export interface Space {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
  description: string;
  icon?: string;
  coverImageUrl?: string;
  visibility: SpaceVisibility;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSpaceInput {
  slug: string;
  name: string;
  description?: string;
  icon?: string | null;
  coverImageUrl?: string | null;
  visibility?: SpaceVisibility;
  sortOrder?: number;
}

export interface UpdateSpaceInput {
  slug?: string;
  name?: string;
  description?: string;
  icon?: string | null;
  coverImageUrl?: string | null;
  visibility?: SpaceVisibility;
  sortOrder?: number;
}

export interface SpaceNode {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: SpaceNodeKind;
  name: string;
  title: string;
  icon?: string;
  position: number;
  docId?: string;
  assetId?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  /** 仅在树查询/列表查询中按需附加的轻量元信息 */
  contentFormat?: DocumentContentFormat;
  assetMimeType?: string;
  assetSizeBytes?: number;
  hasChildren?: boolean;
}

export interface SpaceNodeTreeItem extends SpaceNode {
  path: string;
  children: SpaceNodeTreeItem[];
}

export interface CreateNodeInput {
  spaceId: string;
  parentId?: string | null;
  kind: SpaceNodeKind;
  name?: string;
  title: string;
  icon?: string | null;
  position?: number;
  /** kind = 'doc' 时可选的初始文档属性 */
  content?: string;
  contentFormat?: DocumentContentFormat;
  richContent?: unknown;
  richSchemaVersion?: number | null;
  excerpt?: string | null;
  coverImageUrl?: string | null;
  tags?: string[];
  /** kind = 'asset' 时绑定的已上传资产 ID */
  assetId?: string;
}

export interface UpdateNodeInput {
  parentId?: string | null;
  spaceId?: string;
  name?: string;
  title?: string;
  icon?: string | null;
  position?: number;
}

export interface SpaceDocument {
  id: string;
  spaceId: string;
  spaceSlug?: string;
  spaceName?: string;
  spaceVisibility?: SpaceVisibility;
  nodeId?: string;
  path?: string;
  authorId?: string;
  title: string;
  contentFormat: DocumentContentFormat;
  content: string;
  richContent?: unknown;
  richSchemaVersion?: number;
  excerpt?: string;
  coverImageUrl?: string;
  tags: string[];
  viewCount: number;
  lastViewedAt?: string;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
  assets?: SpaceAsset[];
  links?: DocumentLinksSummary;
}

export type PublicDocumentSummary = Omit<SpaceDocument, "content" | "richContent" | "assets" | "links">;

export interface DocumentLinkItem {
  nodeId?: string;
  docId?: string;
  title: string;
  path: string;
  spaceSlug: string;
  spaceName: string;
  spaceVisibility: SpaceVisibility;
  kind: SpaceNodeKind;
  broken?: boolean;
}

export interface DocumentLinksSummary {
  outbound: DocumentLinkItem[];
  backlinks: DocumentLinkItem[];
}

export interface FsBrokenLinkEntry {
  sourcePath: string;
  sourceTitle: string;
  targetPath: string;
}

export interface UpdateDocumentInput {
  title?: string;
  contentFormat?: DocumentContentFormat;
  content?: string;
  richContent?: unknown;
  richSchemaVersion?: number | null;
  excerpt?: string | null;
  coverImageUrl?: string | null;
  tags?: string[];
  assetIds?: string[];
}

export interface SpaceAsset {
  id: string;
  spaceId?: string;
  storageDriver: "local" | "minio";
  bucket: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  width?: number;
  height?: number;
  url: string;
  createdBy?: string;
  createdAt: string;
}

export interface DocumentCalendarSummary {
  id: string;
  spaceId: string;
  spaceSlug: string;
  spaceName: string;
  nodePath?: string;
  title: string;
  publishedAt: string;
}

export interface DocumentCalendarMonthIndex {
  index: Record<string, DocumentCalendarSummary[]>;
}

export interface FsEntry {
  kind: "space" | SpaceNodeKind;
  id: string;
  name: string;
  title: string;
  path: string;
  spaceId?: string;
  spaceSlug?: string;
  visibility?: SpaceVisibility;
  docId?: string;
  contentFormat?: DocumentContentFormat;
  assetId?: string;
  mimeType?: string;
  sizeBytes?: number;
  hasChildren?: boolean;
  updatedAt: string;
}

export interface FsTreeNode extends FsEntry {
  children: FsTreeNode[];
}

export interface FsSearchHit {
  docId: string;
  nodeId: string;
  path: string;
  title: string;
  spaceSlug: string;
  spaceVisibility: SpaceVisibility;
  tags: string[];
  excerpt?: string;
  snippet?: string;
  updatedAt: string;
}
