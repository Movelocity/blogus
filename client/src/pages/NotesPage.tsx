import { usePageTitle } from "../hooks/useDocumentTitle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BlogNote, CurrentUser, NoteVisibility } from "@blogus/shared";
import { refreshSession, whoami } from "../lib/api";
import {
  archiveNote,
  createNote,
  deleteNote,
  listNotes,
  searchNotes,
  updateNote,
} from "../lib/notes";
import { ToastView, useToast } from "../lib/toast";
import { NoteCard } from "../components/notes/NoteCard";
import { NoteEditor } from "../components/notes/NoteEditor";
import { NoteSidebar } from "../components/notes/NoteSidebar";
import { SpinnerGapIcon } from "@phosphor-icons/react";

const PAGE_SIZE = 15;

function confirmPublication(content: string) {
  const sensitive = /(?:password|passwd|密码|口令|secret|token|api[_-]?key)["']?\s*[:=：]\s*\S+|-----BEGIN [\w ]*PRIVATE KEY-----/i;
  return !sensitive.test(content) || window.confirm(
    "这条笔记可能包含密码或密钥。公开后，任何人都可以阅读和搜索。确定继续公开吗？"
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "操作失败";
}

/**
 * 笔记页：公开 + 管理一体。登录显示编辑器与完整过滤，匿名只读公开笔记。
 */
export function NotesPage() {
  usePageTitle("笔记");
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authReady, setAuthReady] = useState(false);

  const [notes, setNotes] = useState<BlogNote[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  const [selectedTag, setSelectedTag] = useState<string | undefined>(undefined);
  const [showPublicOnly, setShowPublicOnly] = useState(false);
  const [showArchivedOnly, setShowArchivedOnly] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState("");
  const [selectedDate, setSelectedDate] = useState<string | undefined>(undefined);

  const { toasts, dismiss, notify } = useToast();
  const requestId = useRef(0);

  // 判定登录态：先 refreshSession 探明是否有有效会话，再 whoami 取用户信息。
  // 直接调 whoami() 在匿名时返回 401 会触发 session-expired 跳登录，需先探明。
  useEffect(() => {
    (async () => {
      const refreshed = await refreshSession();
      if (refreshed) {
        try {
          const { user } = await whoami();
          setCurrentUser(user);
          setIsAuthenticated(true);
        } catch {
          setIsAuthenticated(false);
          setCurrentUser(null);
        }
      } else {
        setIsAuthenticated(false);
        setCurrentUser(null);
      }
      setAuthReady(true);
    })();
  }, []);

  const visibility: NoteVisibility = showArchivedOnly
    ? "archived"
    : isAuthenticated
      ? "all"
      : "published";

  const loadNotes = useCallback(
    async (pageNum: number, append: boolean) => {
      const id = ++requestId.current;
      setLoading(true);
      try {
        let result;
        if (selectedDate) {
          result = await listNotes({ visibility, date: selectedDate, page: pageNum, pageSize: PAGE_SIZE });
        } else if (searchKeyword) {
          result = await searchNotes(searchKeyword, { page: pageNum, pageSize: PAGE_SIZE });
        } else {
          result = await listNotes({
            visibility,
            tag: selectedTag,
            isPublic: showPublicOnly ? true : undefined,
            page: pageNum,
            pageSize: PAGE_SIZE,
          });
        }
        if (id !== requestId.current) return;
        setNotes((prev) => (append ? [...prev, ...result.notes] : result.notes));
        setTotal(result.total);
        setPage(pageNum);
      } catch (cause) {
        if (id === requestId.current) notify(errorMessage(cause), "error");
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [visibility, selectedTag, showPublicOnly, selectedDate, searchKeyword, notify],
  );

  // 过滤/搜索/翻页条件变化时重新加载
  useEffect(() => {
    if (!authReady) return;
    setNotes([]);
    setPage(1);
    void loadNotes(1, false);
  }, [authReady, loadNotes]);

  const hasMore = notes.length < total;

  const handleCreate = async (content: string, tags: string[], isPublic: boolean) => {
    if (isPublic && !confirmPublication(content)) return false;
    setCreating(true);
    try {
      await createNote({ content, isPublic, tags });
      notify("笔记创建成功", "success");
      await loadNotes(1, false);
      return true;
    } catch (cause) {
      notify(errorMessage(cause), "error");
      return false;
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async (
    id: string,
    updates: Partial<Pick<BlogNote, "content" | "isPublic" | "tags">>,
  ) => {
    const note = notes.find((item) => item.id === id);
    if (!note) return false;
    if ((updates.isPublic ?? note.isPublic) && !confirmPublication(updates.content ?? note.content)) return false;
    try {
      await updateNote(id, updates);
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...updates } : n)));
      return true;
    } catch (cause) {
      notify(errorMessage(cause), "error");
      return false;
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteNote(id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      setTotal((t) => Math.max(0, t - 1));
      return true;
    } catch (cause) {
      notify(errorMessage(cause), "error");
      return false;
    }
  };

  const handleArchive = async (id: string, isArchived: boolean) => {
    const note = notes.find((item) => item.id === id);
    if (!isArchived && note?.isPublic && !confirmPublication(note.content)) return false;
    try {
      await archiveNote(id, isArchived);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      setTotal((t) => Math.max(0, t - 1));
      return true;
    } catch (cause) {
      notify(errorMessage(cause), "error");
      return false;
    }
  };

  const tagStats = useMemo(() => {
    const m: Record<string, number> = {};
    for (const n of notes) {
      for (const tag of n.tags) {
        m[tag] = (m[tag] ?? 0) + 1;
      }
    }
    return m;
  }, [notes]);

  const emptyHint = searchKeyword || selectedDate || selectedTag
    ? "未找到笔记"
    : isAuthenticated ? "暂无笔记" : "暂无公开笔记";

  return (
    <div className="flex flex-col gap-6 lg:flex-row">
      {/* 主内容区 */}
      <div className="min-w-0 flex-1 space-y-3 xl:mx-auto xl:w-full xl:max-w-3xl">
        <header className="mb-4">
          <h1 className="m-0 text-2xl font-light tracking-tight">随手记</h1>
        </header>

        {isAuthenticated && (
          <NoteEditor onSubmit={handleCreate} loading={creating} />
        )}

        {loading && notes.length === 0 ? (
          <div className="flex min-h-[240px] items-center justify-center">
            <span className="flex items-center gap-2.5 text-lg text-muted-foreground">
              <SpinnerGapIcon className="h-5 w-5 animate-spin" />
              加载中...
            </span>
          </div>
        ) : notes.length === 0 ? (
          <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-dashed border-foreground/15">
            <p className="text-lg text-muted-foreground">{emptyHint}</p>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              {notes.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  isOwner={Boolean(currentUser && currentUser.id === note.userId)}
                  onUpdate={handleUpdate}
                  onDelete={handleDelete}
                  onArchive={handleArchive}
                  notify={notify}
                />
              ))}
            </div>

            {hasMore && (
              <div className="pt-2 text-center">
                <button
                  onClick={() => void loadNotes(page + 1, true)}
                  disabled={loading}
                  className="px-6 py-3 text-lg text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                >
                  {loading ? "加载中..." : "加载更多"}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* 侧栏 */}
      <NoteSidebar
        isAuthenticated={isAuthenticated}
        selectedTag={selectedTag}
        onSelectTag={setSelectedTag}
        showPublicOnly={showPublicOnly}
        onTogglePublic={() => setShowPublicOnly((v) => !v)}
        showArchivedOnly={showArchivedOnly}
        onToggleArchived={() => setShowArchivedOnly((v) => !v)}
        searchKeyword={searchKeyword}
        onSearch={(value) => { setSelectedDate(undefined); setSearchKeyword(value); }}
        selectedDate={selectedDate}
        onSelectDate={(value) => { setSearchKeyword(""); setSelectedDate(value); }}
        tagStats={tagStats}
      />

      <ToastView toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
