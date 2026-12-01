import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import type { PublicDocumentSummary } from "@blogus/shared";
import { buildSpaceDocHref, listPublicDocuments } from "../lib/spaces-api";
import { formatPostPageTitle } from "../lib/documentTitle";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { getPostDate, sortPostsByPublishedDate } from "../lib/posts";

interface ArchiveMonthGroup {
  key: string;
  year: string;
  monthLabel: string;
  posts: Array<{
    post: PublicDocumentSummary;
    rawDate: string;
    dayLabel: string;
  }>;
}

export function ArchivePage() {
  useDocumentTitle(formatPostPageTitle("文章"));

  const [posts, setPosts] = useState<PublicDocumentSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    // 聚合所有公开空间的已发布文档摘要
    listPublicDocuments()
      .then((result) => {
        setPosts(sortPostsByPublishedDate(result.documents));
        setError(null);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  const tagStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const post of posts) {
      for (const tag of post.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  }, [posts]);

  const normalizedQuery = query.trim().toLowerCase();
  const isFiltering = Boolean(normalizedQuery || activeTag);

  const filteredPosts = useMemo(() => {
    return posts.filter((post) => {
      if (activeTag && !post.tags.includes(activeTag)) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const haystack = `${post.title}\n${post.excerpt ?? ""}\n${post.tags.join(" ")}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [posts, activeTag, normalizedQuery]);

  const groups = useMemo(() => groupPostsByMonth(filteredPosts), [filteredPosts]);

  const resetFilters = () => {
    setQuery("");
    setActiveTag(null);
  };

  return (
    <div className="mx-auto w-full max-w-[1060px]">
      {/* 页头：承接首页 01 · ARCHIVE 入口的眉题、轻字重主标题与检索栏 */}
      <header className="pb-8 md:pb-10">
        <p className="m-0 font-mono text-[11.5px] uppercase tracking-[0.42em] text-accent">
          01 · ARCHIVE
        </p>

        <div className="mt-4 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="m-0 flex flex-wrap items-baseline gap-3.5 text-[clamp(2.4rem,4.8vw,3.75rem)] font-light leading-[1.06] tracking-[-0.025em] text-foreground">
              <span>文章</span>
              <small className="font-mono text-[clamp(12px,1.05vw,14px)] font-normal tracking-[0.26em] text-dim-foreground">
                POSTS
              </small>
            </h1>
            <p className="m-0 mt-3 max-w-md text-[14.5px] leading-relaxed text-muted-foreground">
              长文、归档与完整索引。
            </p>
          </div>

          {!loading && !error && posts.length > 0 ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-6">
              <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-dim-foreground tabular-nums">
                {isFiltering
                  ? `MATCH · ${String(filteredPosts.length).padStart(2, "0")} / ${String(posts.length).padStart(2, "0")}`
                  : `TOTAL · ${String(posts.length).padStart(2, "0")} 篇`}
              </span>

              <label className="group flex w-full items-center gap-2 border-b border-border pb-1.5 transition-colors focus-within:border-accent sm:w-56">
                <MagnifyingGlassIcon
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-dim-foreground transition-colors group-focus-within:text-accent"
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
                  placeholder="检索标题、摘要或标签"
                  aria-label="检索文章"
                  className="w-full min-w-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-dim-foreground/80 [&::-webkit-search-cancel-button]:hidden"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="清空搜索词"
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-dim-foreground transition-colors hover:text-foreground"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                ) : null}
              </label>
            </div>
          ) : null}
        </div>

        {/* 标签索引条 */}
        {!loading && !error && tagStats.length > 0 ? (
          <nav
            aria-label="按标签筛选"
            className="mt-7 flex flex-wrap items-center gap-2"
          >
            <button
              type="button"
              onClick={() => setActiveTag(null)}
              aria-pressed={activeTag === null}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] tracking-[0.14em] uppercase transition-colors ${
                activeTag === null
                  ? "border-accent/55 bg-accent/[0.08] text-foreground"
                  : "border-border text-dim-foreground hover:border-border-2 hover:text-foreground"
              }`}
            >
              <span>ALL</span>
              <span className="opacity-70">{posts.length}</span>
            </button>

            {tagStats.map(([tag, count]) => {
              const selected = activeTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setActiveTag(selected ? null : tag)}
                  aria-pressed={selected}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors ${
                    selected
                      ? "border-accent/55 bg-accent/[0.08] text-foreground"
                      : "border-border text-muted-foreground hover:border-border-2 hover:text-foreground"
                  }`}
                >
                  <span className="font-mono text-[11px] text-dim-foreground">#</span>
                  <span>{tag}</span>
                  <span className="ml-0.5 font-mono text-[10.5px] text-dim-foreground tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </nav>
        ) : null}
      </header>

      {loading ? <ArchiveSkeleton /> : null}

      {!loading && error ? (
        <section
          role="alert"
          className="border-t border-border py-10"
        >
          <div className="border-l-2 border-destructive pl-5">
            <p className="m-0 font-mono text-[11px] uppercase tracking-[0.26em] text-destructive">
              ERROR · ARCHIVE
            </p>
            <h2 className="m-0 mt-2 text-lg font-medium text-foreground">归档索引加载失败</h2>
            <p className="m-0 mt-1.5 text-sm leading-relaxed text-muted-foreground">{error}</p>
          </div>
        </section>
      ) : null}

      {!loading && !error && posts.length === 0 ? (
        <section className="border-y border-border py-16 text-center">
          <p className="m-0 font-mono text-[11px] uppercase tracking-[0.32em] text-dim-foreground">
            00 · EMPTY ARCHIVE
          </p>
          <h2 className="m-0 mt-3 text-xl font-light tracking-tight text-foreground">暂无已发布文章</h2>
          <p className="m-0 mt-2 text-sm leading-relaxed text-muted-foreground">
            第一篇文章发布后，这里会自动按年月生成完整索引。
          </p>
        </section>
      ) : null}

      {!loading && !error && posts.length > 0 && groups.length === 0 ? (
        <section className="border-y border-border py-16 text-center">
          <p className="m-0 font-mono text-[11px] uppercase tracking-[0.32em] text-dim-foreground">
            00 · NO MATCH
          </p>
          <p className="m-0 mt-3 text-[15px] text-muted-foreground">
            没有找到匹配当前筛选条件的文章。
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-5 inline-flex items-center gap-2 border-b border-accent pb-1 font-mono text-xs tracking-[0.18em] text-accent transition-opacity hover:opacity-80"
          >
            重置筛选条件 →
          </button>
        </section>
      ) : null}

      {!loading && !error && groups.length > 0 ? (
        <div className="grid gap-12 md:gap-16">
          {groups.map((group) => (
            <section
              key={group.key}
              aria-label={`${group.year} ${group.monthLabel}`}
              className="grid gap-3 md:grid-cols-[10.5rem_1fr] md:gap-10 lg:grid-cols-[13rem_1fr]"
            >
              {/* 左侧年月坐标栏 */}
              <div className="flex items-baseline justify-between pt-2 md:block md:sticky md:top-24 md:self-start md:border-t md:border-border md:pt-5">
                <span className="font-mono text-[11px] tracking-[0.28em] text-dim-foreground tabular-nums">
                  {group.year}
                </span>
                <div className="flex items-baseline gap-2 md:mt-1.5">
                  <h2 className="m-0 text-[clamp(1.5rem,2.4vw,2.1rem)] font-light leading-none tracking-[-0.025em] text-foreground tabular-nums">
                    {group.monthLabel}
                  </h2>
                  <span className="font-mono text-[11px] tracking-[0.16em] text-dim-foreground tabular-nums">
                    / {String(group.posts.length).padStart(2, "0")}
                  </span>
                </div>
              </div>

              {/* 右侧细线文章名录 */}
              <div className="divide-y divide-border border-t border-border">
                {group.posts.map(({ post, rawDate, dayLabel }) => {
                  const excerpt = post.excerpt?.trim();
                  return (
                    <Link
                      key={post.id}
                      to={buildSpaceDocHref(post.path, post.spaceSlug)}
                      className="group relative grid gap-1.5 py-5 text-left no-underline transition-colors sm:grid-cols-[4.25rem_1fr_auto] sm:items-baseline sm:gap-6 before:pointer-events-none before:absolute before:-inset-x-3 before:inset-y-0 before:rounded-sm before:bg-foreground/[0.022] before:opacity-0 before:transition-opacity hover:before:opacity-100 focus-visible:outline-none focus-visible:before:opacity-100 dark:before:bg-foreground/[0.03]"
                    >
                      <time
                        dateTime={rawDate}
                        className="relative font-mono text-xs tracking-[0.14em] text-dim-foreground tabular-nums transition-colors duration-300 group-hover:text-accent"
                      >
                        {dayLabel}
                      </time>

                      <div className="relative min-w-0">
                        <div className="flex flex-wrap items-baseline gap-2.5">
                          <h3 className="m-0 break-words text-[17.5px] font-normal leading-[1.45] tracking-[-0.01em] text-foreground transition-transform duration-300 sm:group-hover:translate-x-0.5 md:text-[19.5px]">
                            {post.title}
                          </h3>
                          {post.spaceName ? (
                            <span className="rounded-full border border-border/80 px-2 py-0.5 font-mono text-[10.5px] text-dim-foreground">
                              {post.spaceName}
                            </span>
                          ) : null}
                        </div>

                        {excerpt ? (
                          <p className="m-0 mt-1.5 line-clamp-2 max-w-[62ch] text-[13.5px] leading-[1.78] text-muted-foreground">
                            {excerpt}
                          </p>
                        ) : null}

                        {post.tags.length > 0 ? (
                          <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] tracking-[0.06em] text-dim-foreground">
                            {post.tags.map((tag) => (
                              <span
                                key={tag}
                                className={activeTag === tag ? "text-accent" : undefined}
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <span
                        aria-hidden="true"
                        className="relative hidden font-mono text-sm text-dim-foreground transition-all duration-300 group-hover:translate-x-1.5 group-hover:text-accent sm:inline-block"
                      >
                        →
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function groupPostsByMonth(posts: PublicDocumentSummary[]): ArchiveMonthGroup[] {
  const groups = new Map<string, ArchiveMonthGroup>();

  for (const post of posts) {
    const rawDate = getPostDate(post);
    const parsed = new Date(rawDate);
    const valid = !Number.isNaN(parsed.getTime());

    const year = valid ? String(parsed.getFullYear()) : "ARCHIVE";
    const monthNum = valid ? String(parsed.getMonth() + 1).padStart(2, "0") : "--";
    const dayNum = valid ? String(parsed.getDate()).padStart(2, "0") : "--";
    const key = valid ? `${year}-${monthNum}` : "unarchived";
    const monthLabel = valid ? `${monthNum} 月` : "未归档";
    const dayLabel = valid ? `${monthNum}.${dayNum}` : "----";

    const existing = groups.get(key);
    if (existing) {
      existing.posts.push({ post, rawDate, dayLabel });
    } else {
      groups.set(key, {
        key,
        year,
        monthLabel,
        posts: [{ post, rawDate, dayLabel }],
      });
    }
  }

  return Array.from(groups.values());
}

function ArchiveSkeleton() {
  return (
    <div className="grid gap-12 md:gap-16" aria-label="文章归档正在加载">
      {[0, 1].map((group) => (
        <div
          key={group}
          className="grid gap-4 md:grid-cols-[10.5rem_1fr] md:gap-10 lg:grid-cols-[13rem_1fr]"
        >
          <div className="md:border-t md:border-border md:pt-5">
            <div className="h-3 w-12 animate-pulse rounded-xs bg-muted" />
            <div className="mt-2.5 h-7 w-20 animate-pulse rounded-xs bg-muted" />
          </div>
          <div className="divide-y divide-border border-t border-border">
            {[0, 1, 2].map((item) => (
              <div
                key={item}
                className="grid gap-2 py-5 sm:grid-cols-[4.25rem_1fr] sm:gap-6"
              >
                <div className="h-3.5 w-11 animate-pulse rounded-xs bg-muted" />
                <div className="grid gap-2.5">
                  <div className="h-5 w-3/5 animate-pulse rounded-xs bg-muted" />
                  <div className="h-3.5 w-4/5 animate-pulse rounded-xs bg-muted/70" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
