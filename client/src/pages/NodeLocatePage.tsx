import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { buildSpaceDocHref, locateSpaceNode } from "../lib/spaces-api";

export function NodeLocatePage() {
  const { nodeId } = useParams<{ nodeId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!nodeId) {
      setError("缺少节点 ID");
      return;
    }
    let cancelled = false;
    locateSpaceNode(nodeId)
      .then((res) => {
        if (!cancelled) {
          navigate(`${buildSpaceDocHref(res.path, res.spaceSlug)}${location.search}${location.hash}`, {
            replace: true
          });
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "目标内容不存在或无访问权限");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nodeId, location.search, location.hash, navigate]);

  if (error) {
    return (
      <div className="grid min-h-[70vh] place-items-center px-6">
        <div className="max-w-md space-y-4 text-center">
          <p className="m-0 text-sm text-muted-foreground">{error}</p>
          <Link
            to="/posts"
            className="inline-flex h-9 items-center rounded-lg border border-border px-4 text-xs text-foreground hover:border-accent"
          >
            返回文章列表
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-[60vh] place-items-center">
      <div className="flex items-center gap-3 font-mono text-sm text-muted-foreground">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
        正在定位文档最新位置...
      </div>
    </div>
  );
}
