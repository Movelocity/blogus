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

const TOOLS = [
  {
    title: "图片编辑器",
    description: "裁剪、标注、压缩，图片只在浏览器内存中处理。",
    path: "/tools/image-editor",
    visual: "image",
  },
  {
    title: "卡片笔记",
    description: "全屏画布上的碎片想法，登录后同步保存。",
    path: "/tools/text-cards",
    visual: "cards",
  },
  {
    title: "富文本编辑器",
    description: "基于 Lexical，草稿自动存在本地，打开即写。",
    path: "/tools/rich-editor",
    visual: "editor",
  },
] as const;

/** 首页发光卡片：只展示站点名与主题列表，不含观点文案 */
function ShineCard() {
  return (
    <div className="lp-shine lp-rise" style={{ "--lp-delay": "160ms" } as CSSProperties}>
      <p className="lp-shine-name m-0">站内主题</p>
      <ul className="lp-shine-topics m-0 mt-6 list-none p-0">
        {siteConfig.card.topics.map((topic) => (
          <li key={topic}>{topic}</li>
        ))}
      </ul>
    </div>
  );
}

/** 拉取文章摘要（不含正文），首屏统计与最近文章共用一次请求 */
function usePostSummaries() {
  const [posts, setPosts] = useState<BlogPostSummary[] | null>(null);

  useEffect(() => {
    let active = true;
    listPostSummaries()
      .then((result) => {
        if (active) setPosts(result.posts);
      })
      .catch(() => {
        if (active) setPosts([]);
      });
    return () => {
      active = false;
    };
  }, []);

  return posts;
}

/** 最近文章：加载失败或暂无文章时整块不显示 */
function RecentPosts({ posts }: { posts: BlogPostSummary[] | null }) {
  if (posts !== null && posts.length === 0) return null;

  return (
    <section className="pb-24 pt-28" aria-labelledby="lp-recent-title">
      <div className="mb-10 flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="lp-label m-0">// 01 — latest</p>
          <h2 id="lp-recent-title" className="m-0 mt-3 text-[clamp(2rem,4vw,2.875rem)] font-bold leading-tight tracking-[-0.02em]">
            最近文章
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
          posts.slice(0, RECENT_LIMIT).map((post) => (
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

function ToolVisual({ kind }: { kind: (typeof TOOLS)[number]["visual"] }) {
  if (kind === "image") {
    return (
      <svg viewBox="0 0 300 160" width="100%" height="100%" aria-hidden="true">
        <defs>
          <linearGradient id="lp-tool-image" x1="0" x2="1">
            <stop offset="0" stopColor="var(--lp-acc)" />
            <stop offset="1" stopColor="var(--lp-acc-2)" />
          </linearGradient>
        </defs>
        <rect x="60" y="28" width="180" height="104" rx="8" fill="none" stroke="url(#lp-tool-image)" strokeDasharray="4 4" />
        <circle cx="60" cy="28" r="5" fill="var(--lp-acc)" />
        <circle cx="240" cy="28" r="5" fill="var(--lp-acc)" />
        <circle cx="60" cy="132" r="5" fill="var(--lp-acc)" />
        <circle cx="240" cy="132" r="5" fill="var(--lp-acc)" />
        <path d="M80 115 L125 70 L155 100 L180 80 L220 115 Z" fill="url(#lp-tool-image)" opacity=".35" />
      </svg>
    );
  }

  if (kind === "cards") {
    return (
      <svg viewBox="0 0 300 160" width="100%" height="100%" aria-hidden="true">
        <g fill="var(--lp-panel)" stroke="var(--lp-line-2)">
          <rect x="40" y="40" width="80" height="60" rx="6" transform="rotate(-6 80 70)" />
          <rect x="115" y="30" width="80" height="60" rx="6" />
          <rect x="185" y="55" width="80" height="60" rx="6" transform="rotate(5 225 85)" stroke="var(--lp-acc)" />
        </g>
        <path d="M120 60 C140 90, 170 95, 190 85" stroke="var(--lp-acc-2)" fill="none" strokeDasharray="3 3" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 300 160" width="100%" height="100%" aria-hidden="true">
      <g fill="var(--lp-muted)">
        <rect x="50" y="36" width="150" height="10" rx="3" fill="var(--lp-ink)" opacity=".7" />
        <rect x="50" y="60" width="200" height="6" rx="3" opacity=".35" />
        <rect x="50" y="74" width="180" height="6" rx="3" opacity=".35" />
        <rect x="50" y="88" width="120" height="6" rx="3" opacity=".35" />
        <rect x="50" y="108" width="200" height="26" rx="4" fill="var(--lp-acc-soft)" />
      </g>
      <rect x="171" y="86" width="2" height="12" fill="var(--lp-acc)" />
    </svg>
  );
}

/** 工具区：与页脚工具入口保持一致，全部在浏览器里独立运行 */
function Tools() {
  return (
    <section className="pb-12 pt-28" id="tools" aria-labelledby="lp-tools-title">
      <div className="mb-10 flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="lp-label m-0">// 02 — toolbox</p>
          <h2 id="lp-tools-title" className="m-0 mt-3 text-[clamp(2rem,4vw,2.875rem)] font-bold leading-tight tracking-[-0.02em]">
            顺手做的小工具
          </h2>
        </div>
        <p className="lp-muted m-0 max-w-sm text-[15px] leading-7">都在浏览器里跑，独立加载，不打扰阅读。</p>
      </div>

      <div className="lp-tools">
        {TOOLS.map((tool) => (
          <Link key={tool.path} className="lp-tool" to={tool.path}>
            <div className="lp-tool-vis">
              <ToolVisual kind={tool.visual} />
            </div>
            <div className="lp-tool-body">
              <h3 className="m-0 mb-1.5 text-lg font-semibold">{tool.title}</h3>
              <p className="lp-muted m-0 text-sm leading-7">{tool.description}</p>
              <code className="lp-tool-path">{tool.path}</code>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function LandingPage() {
  const { hero } = siteConfig;
  const posts = usePostSummaries();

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

          <ShineCard />
        </section>

        <RecentPosts posts={posts} />

        <Tools />

        <p className="lp-watermark" aria-hidden="true">
          技术与日常
        </p>
      </main>

      <Footer />
    </div>
  );
}
