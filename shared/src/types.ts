export type PostStatus = "draft" | "published" | "archived";
export type PostVisibility = "published" | "archived" | "draft" | "all";

export interface BlogPost {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt?: string;
  coverImageUrl?: string;
  tags: string[];
  folderId?: string;
  status: PostStatus;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

/** 列表用的文章摘要：不含正文，管理端列表据此渲染，正文按需单独拉取 */
export type BlogPostSummary = Omit<BlogPost, "content">;

export interface BlogFolder {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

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

export interface CreatePostInput {
  title: string;
  content?: string;
  excerpt?: string;
  coverImageUrl?: string;
  tags?: string[];
  folderId?: string | null;
  status?: PostStatus;
}

export interface UpdatePostInput {
  title?: string;
  content?: string;
  excerpt?: string;
  coverImageUrl?: string;
  tags?: string[];
  folderId?: string | null;
  status?: PostStatus;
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
