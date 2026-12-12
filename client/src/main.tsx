import { StrictMode, Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Route, Routes } from "react-router";
import { BlogLayout } from "./components/layouts/BlogLayout";
import { usePageTitle } from "./hooks/useDocumentTitle";
import { ScrollToTop } from "./components/ScrollToTop";
import { SessionWatcher } from "./components/SessionWatcher";
import { useTheme } from "./hooks/useTheme";
import "./tailwind.css";

// 把每个页面拆成独立 chunk，访问时才下载。
const LandingPage = lazy(() =>
  import("./pages/LandingPage").then((m) => ({ default: m.LandingPage })),
);
const SpaceWorkspacePage = lazy(() =>
  import("./pages/SpaceWorkspacePage").then((m) => ({ default: m.SpaceWorkspacePage })),
);
const NodeLocatePage = lazy(() =>
  import("./pages/NodeLocatePage").then((m) => ({ default: m.NodeLocatePage })),
);
const ArchivePage = lazy(() =>
  import("./pages/ArchivePage").then((m) => ({ default: m.ArchivePage })),
);
const CalendarPage = lazy(() =>
  import("./pages/CalendarPage").then((m) => ({ default: m.CalendarPage })),
);
const NotesPage = lazy(() =>
  import("./pages/NotesPage").then((m) => ({ default: m.NotesPage })),
);
import { LoginPage } from "./pages/LoginPage";
const AdminPage = lazy(() =>
  import("./pages/AdminPage").then((m) => ({ default: m.AdminPage })),
);
const ImageEditorPage = lazy(() =>
  import("./pages/ImageEditorPage").then((m) => ({ default: m.ImageEditorPage })),
);
const TextCardsPage = lazy(() =>
  import("./pages/TextCardsPage").then((m) => ({ default: m.TextCardsPage })),
);
const RichEditorPage = lazy(() =>
  import("./pages/RichEditorPage").then((m) => ({ default: m.RichEditorPage })),
);
const CliAuthPage = lazy(() =>
  import("./pages/CliAuthPage").then((m) => ({ default: m.CliAuthPage })),
);

// 延迟显示加载提示：chunk 在 250ms 内就绪则不显示任何 fallback，
// 避免「加载中」一闪而过造成的视觉跳动（本地开发按需编译时尤其明显）。
// 超过阈值才出现。fallback 一旦卸载直接消失，不做最小停留——
// 需要它出现的场景（慢网络）本身加载就慢，再闪一次的概率很低。
function PageLoader() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 250);
    return () => clearTimeout(t);
  }, []);

  if (!visible) return null;

  return (
    <div
      aria-label="页面加载中"
      className="grid min-h-[60vh] place-items-center"
    >
      <div className="flex items-center gap-3 font-mono text-sm text-muted-foreground">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
        加载中...
      </div>
    </div>
  );
}

function NotFoundPage() {
  usePageTitle("页面未找到");
  return (
    <section className="py-24 text-center">
      <p className="font-mono tracking-widest text-accent">404</p>
      <h1 className="my-4 text-3xl font-light">找不到这个页面</h1>
      <p className="mb-8 text-muted-foreground">链接可能已失效，或地址输入有误。</p>
      <Link className="mr-6 underline underline-offset-4" to="/">返回首页</Link>
      <Link className="text-accent" to="/posts">浏览文章 →</Link>
    </section>
  );
}

function App() {
  useTheme();
  return (
    <BrowserRouter>
      <SessionWatcher />
      <ScrollToTop />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route element={<LandingPage />} path="/" />
          <Route element={<BlogLayout />}>
            <Route element={<ArchivePage />} path="/posts" />
            <Route element={<CalendarPage />} path="/timeline" />
            <Route element={<NotesPage />} path="/notes" />
            <Route element={<NotFoundPage />} path="*" />
            <Route element={<LoginPage />} path="/login" />
          </Route>
          <Route element={<Navigate replace to="/admin" />} path="/spaces" />
          <Route element={<SpaceWorkspacePage />} path="/spaces/:spaceSlug" />
          <Route element={<SpaceWorkspacePage />} path="/spaces/:spaceSlug/*" />
          <Route element={<NodeLocatePage />} path="/n/:nodeId" />
          <Route element={<AdminPage />} path="/admin" />
          <Route element={<ImageEditorPage />} path="/tools/image-editor" />
          <Route element={<TextCardsPage />} path="/tools/text-cards" />
          <Route element={<RichEditorPage />} path="/tools/rich-editor" />
          <Route element={<CliAuthPage />} path="/cli-auth" />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
