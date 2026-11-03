import { StrictMode, Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router";
import { BlogLayout } from "./components/layouts/BlogLayout";
import { PostLayout } from "./components/layouts/PostLayout";
import { WikiDocLayout } from "./components/layouts/WikiDocLayout";
import { ScrollToTop } from "./components/ScrollToTop";
import { SessionWatcher } from "./components/SessionWatcher";
import { useTheme } from "./hooks/useTheme";
import "./tailwind.css";

// 把每个页面拆成独立 chunk，访问时才下载。
const LandingPage = lazy(() =>
  import("./pages/LandingPage").then((m) => ({ default: m.LandingPage })),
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
const LoginPage = lazy(() =>
  import("./pages/LoginPage").then((m) => ({ default: m.LoginPage })),
);
const PostPage = lazy(() =>
  import("./pages/PostPage").then((m) => ({ default: m.PostPage })),
);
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
const WikiDocPostPage = lazy(() =>
  import("./pages/WikiDocPostPage").then((m) => ({ default: m.WikiDocPostPage })),
);
const CliAuthPage = lazy(() =>
  import("./pages/CliAuthPage").then((m) => ({ default: m.CliAuthPage })),
);

function LegacyLayoutTestRedirect() {
  const { slug } = useParams();
  if (!slug) {
    return <Navigate replace to="/" />;
  }
  return <Navigate replace to={`/posts/${slug}`} />;
}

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
            <Route element={<LoginPage />} path="/login" />
          </Route>
          <Route element={<WikiDocLayout />}>
            <Route element={<WikiDocPostPage />} path="/posts/:slug" />
          </Route>
          <Route element={<PostLayout />}>
            <Route element={<PostPage />} path="/legacy/posts/:slug" />
          </Route>
          <Route element={<LegacyLayoutTestRedirect />} path="/layout-test/:slug" />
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
