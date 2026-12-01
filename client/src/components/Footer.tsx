import { useEffect, useState } from "react";
import { Link } from "react-router";
import { IcpLink } from "./IcpLink";
import { siteConfig } from "../config/site";
import { refreshSession } from "../lib/api";

/**
 * 全站共享极简页脚：仅承载工具台入口（遵循 AGENTS.md 工具入口约束）与站点落款。
 */
export function Footer({
  compact = false,
  variant = "default",
}: {
  compact?: boolean;
  variant?: "default" | "landing";
} = {}) {
  void compact;
  void variant;
  const [loggedIn, setLoggedIn] = useState(false);

  useEffect(() => {
    void refreshSession().then(setLoggedIn);
  }, []);

  const toolLinks = [
    { name: "图片编辑器", to: "/tools/image-editor" },
    { name: "富文本编辑器", to: "/tools/rich-editor" },
    ...(loggedIn ? [{ name: "卡片笔记", to: "/tools/text-cards" }] : []),
    { name: "编辑文章", to: "/admin" },
  ];

  return (
    <div className="site-footer-shell">
      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="site-footer-row site-footer-tools">
            <span className="site-footer-kicker">UTILITIES · WORKBENCH</span>
            <nav className="site-footer-links" aria-label="工具与管理">
              {toolLinks.map((link) => (
                <Link key={link.to} to={link.to} className="site-footer-link">
                  <span>{link.name}</span>
                  <span className="site-footer-ext" aria-hidden="true">
                    ↗
                  </span>
                </Link>
              ))}
            </nav>
          </div>

          <div className="site-footer-row site-footer-meta">
            <span className="site-footer-copy">
              &copy; {new Date().getFullYear()} {siteConfig.name}
            </span>

            <IcpLink className="site-footer-icp" />

            <div className="site-footer-right">
              <span className="site-footer-sign">
                <span className="site-footer-dot" aria-hidden="true" />
                LOOK UP.
              </span>
              <button
                type="button"
                className="site-footer-top"
                onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                aria-label="回到顶部"
              >
                TOP ↑
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
