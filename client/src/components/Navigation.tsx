import { useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { useScrollHide } from "../hooks/useScrollHide";
import { useTheme } from "../hooks/useTheme";
import { siteConfig } from "../config/site";

const navLinks = [
  { name: "知识库", to: "/spaces" },
  { name: "文章", to: "/posts" },
  { name: "时间线", to: "/timeline" },
  { name: "笔记", to: "/notes" },
  { name: "管理", to: "/admin" },
] as const;

function ThemeIcon({ theme }: { theme: "light" | "dark" }) {
  if (theme === "dark") {
    return (
      <svg className="h-[17px] w-[17px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <circle cx="12" cy="12" r="4" />
        <path strokeLinecap="round" d="M12 2v2m0 18v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2m18 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
      </svg>
    );
  }

  return (
    <svg className="h-[17px] w-[17px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

/**
 * 全站统一深场悬浮顶栏（样式由 tailwind.css .site-nav* 控制）：
 * - variant="landing"：首屏顶部通透无硬边界，滚动后显露磨砂细线；
 * - variant="default"：子页面默认带极细底线与磨砂底衬，几何尺寸与排版同首页完全一致。
 */
export function Navigation({ variant = "default" }: { variant?: "default" | "landing" } = {}) {
  const { hidden } = useScrollHide();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { theme, toggle } = useTheme();

  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (variant !== "landing") return;
    const onScroll = () => setScrolled(window.scrollY > 36);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [variant]);

  const headerClass = [
    "site-nav",
    variant === "landing" ? "site-nav--landing" : "",
    variant === "landing" && (scrolled || isMobileMenuOpen) ? "is-scrolled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <header
      className={headerClass}
      style={{
        transform: hidden && !isMobileMenuOpen ? "translateY(-100%)" : "translateY(0)",
      }}
    >
      <div className="site-nav-inner">
        <Link className="site-nav-brand" to="/">
          <span className="site-nav-mark" aria-hidden="true" />
          <span>{siteConfig.name}</span>
        </Link>

        <nav className="site-nav-links" aria-label="主导航">
          {navLinks.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              className={({ isActive }) => `site-nav-link${isActive ? " is-active" : ""}`}
            >
              {link.name}
            </NavLink>
          ))}
        </nav>

        <div className="site-nav-actions">
          <button
            type="button"
            aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
            title={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
            onClick={toggle}
            className="site-nav-icon"
          >
            <ThemeIcon theme={theme} />
          </button>

          <button
            type="button"
            aria-label={isMobileMenuOpen ? "关闭菜单" : "打开菜单"}
            title={isMobileMenuOpen ? "关闭菜单" : "打开菜单"}
            onClick={() => setIsMobileMenuOpen((open) => !open)}
            className="site-nav-icon site-nav-burger"
          >
            {isMobileMenuOpen ? (
              <svg className="h-[17px] w-[17px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg className="h-[17px] w-[17px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            )}
          </button>
        </div>
      </div>

      <div className={`site-nav-drawer${isMobileMenuOpen ? " is-open" : ""}`}>
        <nav className="site-nav-drawer-list" aria-label="移动端导航">
          {navLinks.map((link, idx) => (
            <NavLink
              key={link.to}
              to={link.to}
              onClick={() => setIsMobileMenuOpen(false)}
              className={({ isActive }) => `site-nav-drawer-link${isActive ? " is-active" : ""}`}
            >
              <span className="site-nav-drawer-idx">0{idx + 1}</span>
              <span>{link.name}</span>
              <span className="site-nav-drawer-path">{link.to}</span>
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
}
