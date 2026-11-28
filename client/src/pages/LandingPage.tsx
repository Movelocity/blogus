import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import type { BlogPostSummary } from "@blogus/shared";
import { Footer } from "../components/Footer";
import { Navigation } from "../components/Navigation";
import { siteConfig } from "../config/site";
import { listPostSummaries } from "../lib/api";
import { getPostDate } from "../lib/posts";
import "./landing.css";

const RECENT_LIMIT = 5;

interface TerminalLine {
  /** 命令行（带提示符）或普通输出 */
  prompt?: string;
  text: string;
  tone?: "accent" | "muted" | "ink";
  /** 输出本行后等待的毫秒数 */
  delay: number;
}

const TERMINAL_LINES: TerminalLine[] = [
  { prompt: "$ ", text: "whoami", tone: "ink", delay: 420 },
  { text: "程序员 · 关注系统设计与工程实践", tone: "muted", delay: 300 },
  { text: "", delay: 120 },
  { prompt: "$ ", text: "cat focus.txt", tone: "ink", delay: 420 },
  { text: "系统设计 · 工程秩序 · 工具哲学", tone: "muted", delay: 300 },
  { text: "", delay: 120 },
  { prompt: "$ ", text: "cat principles.txt", tone: "ink", delay: 420 },
  { text: "长期主义，少即是多。", tone: "accent", delay: 250 },
  { text: "让工具像光一样安静塑形。", tone: "accent", delay: 0 },
];

const TONE_CLASS: Record<NonNullable<TerminalLine["tone"]>, string> = {
  accent: "text-[var(--lp-acc)]",
  muted: "text-[var(--lp-muted)]",
  ink: "text-[var(--lp-ink)]",
};

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 逐行输出的终端装饰；减少动效时直接显示全部内容 */
function TerminalCard() {
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? TERMINAL_LINES.length : 0));

  useEffect(() => {
    if (shown >= TERMINAL_LINES.length) return;
    const timer = window.setTimeout(() => setShown((n) => n + 1), TERMINAL_LINES[shown].delay);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return (
    <div className="lp-term lp-rise" style={{ "--lp-delay": "160ms" } as CSSProperties}>
      <div className="lp-term-bar">
        <span style={{ background: "#ff5f57" }} />
        <span style={{ background: "#febc2e" }} />
        <span style={{ background: "#28c840" }} />
        <em>~/blogus — zsh</em>
      </div>
      <pre className="lp-term-body" aria-label="站点简介终端示例">
        {TERMINAL_LINES.slice(0, shown).map((line, index) => (
          <div key={index} className={TONE_CLASS[line.tone ?? "muted"]}>
            {line.prompt ? <span className="text-[var(--lp-acc)]">{line.prompt}</span> : null}
            {line.text || " "}
          </div>
        ))}
        {shown < TERMINAL_LINES.length ? <span className="lp-cursor" /> : null}
      </pre>
    </div>
  );
}

/** 最近文章：走摘要接口（不含正文），加载失败或暂无文章时整块不显示 */
function RecentPosts() {
  const [posts, setPosts] = useState<BlogPostSummary[] | null>(null);

  useEffect(() => {
    let active = true;
    listPostSummaries()
      .then((result) => {
        if (active) setPosts(result.posts.slice(0, RECENT_LIMIT));
      })
      .catch(() => {
        if (active) setPosts([]);
      });
    return () => {
      active = false;
    };
  }, []);

  if (posts !== null && posts.length === 0) return null;

  return (
    <section className="pb-24 pt-28" aria-labelledby="lp-recent-title">
      <div className="mb-10 flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="lp-label m-0">// 02 — latest</p>
          <h2 id="lp-recent-title" className="m-0 mt-3 text-[clamp(2rem,4vw,2.875rem)] font-bold leading-tight tracking-[-0.02em]">
            最近写下的
          </h2>
        </div>
        <Link className="lp-btn" to="/posts">
          全部文章 →
        </Link>
      </div>

      <div className="border-t border-[var(--lp-line)]">
        {posts === null ? (
          <>
            <div className="lp-skeleton" />
            <div className="lp-skeleton" />
            <div className="lp-skeleton" />
          </>
        ) : (
          posts.map((post) => (
            <Link key={post.id} className="lp-post" to={`/posts/${post.slug}`}>
              <time className="lp-mono text-[13px] text-[var(--lp-dim)]" dateTime={getPostDate(post)}>
                {getPostDate(post).slice(0, 10)}
              </time>
              <div className="min-w-0">
                <h3 className="m-0 mb-1.5 truncate text-xl font-semibold">{post.title}</h3>
                {post.excerpt ? <p className="m-0 line-clamp-1 text-sm lp-muted">{post.excerpt}</p> : null}
              </div>
              <div className="flex items-center gap-3">
                {post.tags[0] ? <span className="lp-chip">#{post.tags[0]}</span> : null}
                <span className="lp-mono text-[var(--lp-dim)]">→</span>
              </div>
            </Link>
          ))
        )}
      </div>
    </section>
  );
}

export function LandingPage() {
  const { hero, collections, dimensions } = siteConfig;

  return (
    <div className="lp">
      <div className="lp-bg" aria-hidden="true" />
      <div className="lp-glow" aria-hidden="true" />

      <Navigation variant="landing" />

      <main className="lp-wrap">
        <section className="grid items-center gap-14 pb-24 pt-20 lg:grid-cols-[1.15fr_1fr] lg:pt-28">
          <div className="lp-rise">
            <span className="lp-eyebrow">
              <span className="lp-eyebrow-dot" />
              {hero.eyebrow}
            </span>
            <h1 className="lp-title">
              {hero.title[0]}
              <br />
              <span className="lp-grad">{hero.title[1]}</span>
              <span className="lp-cursor" />
            </h1>
            <p className="lp-muted mb-0 mt-8 max-w-xl text-[17px] leading-8">{hero.lead}</p>
            <div className="mt-10 flex flex-wrap gap-3">
              <Link className="lp-btn lp-btn-primary" to={siteConfig.cta.to}>
                {siteConfig.cta.label} →
              </Link>
              <Link className="lp-btn" to="/timeline">
                浏览时间线
              </Link>
            </div>
          </div>

          <TerminalCard />
        </section>

        <section className="pb-4" aria-labelledby="lp-dimensions-title">
          <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="lp-label m-0">// 01 — {collections.subtitle}</p>
              <h2 id="lp-dimensions-title" className="m-0 mt-3 text-[clamp(2rem,4vw,2.875rem)] font-bold leading-tight tracking-[-0.02em]">
                {collections.title}
              </h2>
            </div>
            <p className="lp-muted m-0 max-w-md text-[15px] leading-7">{collections.description}</p>
          </div>

          <div className="grid gap-4 md:grid-cols-6">
            {dimensions.map((item, index) => (
              <article key={item.title} className={`lp-card ${index < 2 ? "md:col-span-3" : "md:col-span-2"}`}>
                <div className="lp-mono flex items-center justify-between text-xs text-[var(--lp-dim)]">
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <span className="text-[var(--lp-acc)]">{item.label}</span>
                </div>
                <div>
                  <h3 className="m-0 mb-2.5 text-2xl font-semibold tracking-[-0.01em]">{item.title}</h3>
                  <p className="lp-muted m-0 text-[14.5px] leading-7">{item.description}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        <RecentPosts />

        <p className="lp-watermark" aria-hidden="true">
          光与代码
        </p>
      </main>

      <Footer />
    </div>
  );
}
