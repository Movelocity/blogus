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
      </main>

      <Footer />
    </div>
  );
}
