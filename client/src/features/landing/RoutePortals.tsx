import { type PointerEvent } from "react";
import { Link } from "react-router";

interface PortalItem {
  index: string;
  title: string;
  en: string;
  caption: string;
  to: string;
  tone: "cosmos" | "tide" | "signal";
}

const PORTALS: readonly PortalItem[] = [
  {
    index: "01 · ARCHIVE",
    title: "文章",
    en: "POSTS",
    caption: "长文、归档与完整索引。",
    to: "/posts",
    tone: "cosmos",
  },
  {
    index: "02 · CHRONICLE",
    title: "时间线",
    en: "TIMELINE",
    caption: "按日期回望每一次落笔。",
    to: "/timeline",
    tone: "tide",
  },
  {
    index: "03 · FRAGMENTS",
    title: "笔记",
    en: "NOTES",
    caption: "散落在日常里的片刻摘记。",
    to: "/notes",
    tone: "signal",
  },
];

/**
 * 参考 index.html 的三列全宽路由入口与径向背光：
 * 悬停时点亮独立色相背光 + 随指针微动的聚光 + 桌面端轻微展开列宽。
 */
export function RoutePortals() {
  const handlePointerMove = (e: PointerEvent<HTMLAnchorElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    e.currentTarget.style.setProperty("--px", `${x.toFixed(1)}%`);
    e.currentTarget.style.setProperty("--py", `${y.toFixed(1)}%`);
  };

  return (
    <section className="lp-portals-section" aria-label="站点入口">
      <div className="lp-portals">
        {PORTALS.map((portal) => (
          <Link
            key={portal.to}
            to={portal.to}
            className={`lp-portal lp-portal--${portal.tone}`}
            onPointerMove={handlePointerMove}
          >
            <span className="lp-portal-backlight" aria-hidden="true" />
            <span className="lp-portal-spot" aria-hidden="true" />

            <div className="lp-portal-content">
              <span className="lp-portal-index">{portal.index}</span>
              <h2 className="lp-portal-title">
                <span>{portal.title}</span>
                <small>{portal.en}</small>
              </h2>
              <p className="lp-portal-caption">{portal.caption}</p>
              <div className="lp-portal-route">
                <code>{portal.to}</code>
                <span className="lp-portal-arrow" aria-hidden="true">
                  →
                </span>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
