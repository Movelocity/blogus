import { Outlet } from "react-router";
import { Navigation } from "../Navigation";
import { Footer } from "../Footer";

export function BlogLayout() {
  return (
    <div className="site-canvas flex min-h-dvh flex-col text-foreground">
      <Navigation />
      <main className="mx-auto w-full min-w-0 max-w-[1180px] flex-1 px-6 pb-24 pt-28 md:pt-32 lg:px-12">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}
