import { useEffect, useMemo, useState } from "react";
import {
  ArrowsOutSimpleIcon,
  CodeIcon,
  CopyIcon,
  EyeIcon,
  FileIcon,
  LinkSimpleIcon,
  TableIcon
} from "@phosphor-icons/react";
import type { SpaceAsset } from "@blogus/shared";
import hljs from "highlight.js/lib/common";
import { analyzeMarkdown, MarkdownView, preloadKaTeX } from "../../lib/markdown";
import { copyText } from "../../lib/clipboard";

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_CSV_PREVIEW_ROWS = 500;

type PreviewSpec =
  | { kind: "image" }
  | { kind: "markdown" }
  | { kind: "html" }
  | { kind: "csv" }
  | { kind: "json" }
  | { kind: "code"; lang: string; label: string }
  | { kind: "text" }
  | { kind: "unsupported" };

function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

function detectPreviewSpec(asset: SpaceAsset): PreviewSpec {
  const ext = getFileExtension(asset.filename);
  const mime = (asset.mimeType || "").toLowerCase();

  if (
    mime.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".ico", ".bmp"].includes(ext)
  ) {
    return { kind: "image" };
  }
  if (ext === ".md" || ext === ".markdown" || mime === "text/markdown") {
    return { kind: "markdown" };
  }
  if (ext === ".html" || ext === ".htm" || mime === "text/html") {
    return { kind: "html" };
  }
  if (ext === ".csv" || mime === "text/csv") {
    return { kind: "csv" };
  }
  if (ext === ".json" || mime === "application/json") {
    return { kind: "json" };
  }

  const codeMap: Record<string, { lang: string; label: string }> = {
    ".js": { lang: "javascript", label: "JavaScript" },
    ".mjs": { lang: "javascript", label: "JavaScript" },
    ".cjs": { lang: "javascript", label: "JavaScript" },
    ".jsx": { lang: "javascript", label: "JSX" },
    ".ts": { lang: "typescript", label: "TypeScript" },
    ".tsx": { lang: "typescript", label: "TSX" },
    ".py": { lang: "python", label: "Python" },
    ".css": { lang: "css", label: "CSS" },
    ".xml": { lang: "xml", label: "XML" },
    ".yaml": { lang: "yaml", label: "YAML" },
    ".yml": { lang: "yaml", label: "YAML" },
    ".sh": { lang: "bash", label: "Shell" },
    ".sql": { lang: "sql", label: "SQL" }
  };
  if (codeMap[ext]) {
    return { kind: "code", ...codeMap[ext] };
  }
  if (mime.includes("javascript")) {
    return { kind: "code", lang: "javascript", label: "JavaScript" };
  }
  if (mime.includes("python")) {
    return { kind: "code", lang: "python", label: "Python" };
  }
  if (ext === ".txt" || ext === ".log" || mime.startsWith("text/plain")) {
    return { kind: "text" };
  }

  return { kind: "unsupported" };
}

/** 轻量 RFC 4180 CSV 解析器：支持引号包裹、双引号转义与字段内换行 */
function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const text = input.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // 过滤末尾纯空行
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === "")) {
    rows.pop();
  }
  return rows;
}

function HighlightedCode({ code, language }: { code: string; language: string }) {
  const html = useMemo(() => {
    try {
      if (hljs.getLanguage(language)) {
        return hljs.highlight(code, { language }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return null;
    }
  }, [code, language]);

  return (
    <pre className="m-0 max-h-[72vh] overflow-auto rounded-xl border border-border bg-muted/25 p-4 font-mono text-[13px] leading-relaxed text-foreground">
      {html !== null ? (
        <code className={`hljs language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{code}</code>
      )}
    </pre>
  );
}

const SRCDOC_HASH_ANCHOR_SHIM = `<script data-blogus-srcdoc-shim="1">(function(){document.addEventListener("click",function(e){if(e.defaultPrevented)return;var t=e.target;var a=t&&t.closest?t.closest('a[href^="#"]'):null;if(!a)return;var raw=a.getAttribute("href")||"";if(raw==="#"){e.preventDefault();window.scrollTo({top:0,behavior:"smooth"});return;}var id=raw.slice(1);try{id=decodeURIComponent(id);}catch(_){}var el=document.getElementById(id)||document.getElementsByName(id)[0];if(el){e.preventDefault();el.scrollIntoView({behavior:"smooth"});}},false);})();</script>`;

/**
 * 为沙箱 srcDoc HTML 注入轻量页内 #hash 锚点平滑滚动拦截，避免 about:srcdoc 将 #anchor 解析回父级 SPA URL 造成套娃加载。
 */
function prepareSandboxedHtmlSrcDoc(rawHtml: string): string {
  if (!rawHtml || rawHtml.includes("data-blogus-srcdoc-shim")) {
    return rawHtml;
  }
  const headCloseIdx = rawHtml.search(/<\/head\s*>/i);
  if (headCloseIdx >= 0) {
    return `${rawHtml.slice(0, headCloseIdx)}${SRCDOC_HASH_ANCHOR_SHIM}${rawHtml.slice(headCloseIdx)}`;
  }
  const bodyCloseIdx = rawHtml.search(/<\/body\s*>/i);
  if (bodyCloseIdx >= 0) {
    return `${rawHtml.slice(0, bodyCloseIdx)}${SRCDOC_HASH_ANCHOR_SHIM}${rawHtml.slice(bodyCloseIdx)}`;
  }
  return `${SRCDOC_HASH_ANCHOR_SHIM}${rawHtml}`;
}

export function AssetPreview({
  asset,
  onNotify,
  fullscreen = false,
  fullscreenHref
}: {
  asset: SpaceAsset;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
  fullscreen?: boolean;
  fullscreenHref?: string;
}) {
  const spec = useMemo(() => detectPreviewSpec(asset), [asset]);
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [wrapText, setWrapText] = useState(true);

  const needsTextFetch = spec.kind !== "image" && spec.kind !== "unsupported";

  useEffect(() => {
    setViewMode("rendered");
    setText(null);
    setError(null);

    if (!needsTextFetch) {
      setLoading(false);
      return;
    }

    if (asset.sizeBytes > MAX_TEXT_PREVIEW_BYTES) {
      setError("文件超过 2 MB，暂不支持在线文本预览，请点击右上角「下载文件」查看。");
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    fetch(asset.url, { credentials: "include", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`加载文件内容失败（HTTP ${res.status}）`);
        }
        return res.text();
      })
      .then((content) => {
        setText(content);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "加载文件内容失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [asset.id, asset.url, asset.sizeBytes, needsTextFetch]);

  const mdAnalysis = useMemo(
    () => (spec.kind === "markdown" && text ? analyzeMarkdown(text) : null),
    [spec.kind, text]
  );

  useEffect(() => {
    if (mdAnalysis?.hasMath) preloadKaTeX();
  }, [mdAnalysis]);

  const csvRows = useMemo(
    () => (spec.kind === "csv" && text !== null ? parseCsv(text) : []),
    [spec.kind, text]
  );

  const formattedJson = useMemo(() => {
    if (spec.kind !== "json" || text === null) return null;
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return null;
    }
  }, [spec.kind, text]);

  const handleCopyContent = async () => {
    if (text === null) return;
    const ok = await copyText(text);
    onNotify(ok ? "已复制文件内容" : "复制失败", ok ? "success" : "error");
  };

  const handleCopyFullscreenUrl = async () => {
    if (!fullscreenHref) return;
    const url =
      typeof window !== "undefined" ? new URL(fullscreenHref, window.location.origin).toString() : fullscreenHref;
    const ok = await copyText(url);
    onNotify(ok ? "已复制全屏分享链接" : "复制失败", ok ? "success" : "error");
  };

  if (spec.kind === "image") {
    if (fullscreen) {
      return (
        <div className="fixed inset-0 flex items-center justify-center bg-black p-4">
          <img src={asset.url} alt={asset.filename} className="max-h-full max-w-full object-contain" />
        </div>
      );
    }
    return (
      <div className="mt-6 flex items-center justify-center rounded-2xl border border-border bg-muted/20 p-6">
        <img
          src={asset.url}
          alt={asset.filename}
          className="max-h-[70vh] max-w-full rounded-lg object-contain"
        />
      </div>
    );
  }

  if (spec.kind === "unsupported") {
    return (
      <div className="mt-6 flex items-center justify-center rounded-2xl border border-border bg-muted/20 p-6">
        <div className="py-12 text-center">
          <FileIcon className="mx-auto h-12 w-12 text-muted-foreground" />
          <p className="mt-3 text-sm text-foreground">{asset.filename}</p>
          <p className="mt-1 text-xs text-muted-foreground">当前文件类型暂不支持在线预览，请点击右上角「下载文件」</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div
        className={
          fullscreen
            ? "fixed inset-0 flex items-center justify-center bg-background font-mono text-xs text-muted-foreground"
            : "mt-6 rounded-2xl border border-border bg-muted/20 py-16 text-center font-mono text-xs text-muted-foreground"
        }
      >
        正在加载文件预览...
      </div>
    );
  }

  if (error || text === null) {
    return (
      <div
        className={
          fullscreen
            ? "fixed inset-0 flex items-center justify-center bg-background px-6 text-center text-sm text-muted-foreground"
            : "mt-6 rounded-2xl border border-border bg-muted/20 px-6 py-12 text-center text-sm text-muted-foreground"
        }
      >
        {error || "无法读取文件内容"}
      </div>
    );
  }

  const sandboxedHtml = useMemo(
    () => (spec.kind === "html" && text !== null ? prepareSandboxedHtmlSrcDoc(text) : ""),
    [spec.kind, text]
  );

  if (fullscreen && spec.kind === "html") {
    return (
      <iframe
        srcDoc={sandboxedHtml}
        sandbox="allow-scripts allow-forms allow-popups"
        title={asset.filename}
        className="fixed inset-0 block h-[100dvh] w-screen border-0 bg-white"
      />
    );
  }

  const lineCount = text === "" ? 0 : text.split(/\r?\n/).length;

  return (
    <div className="mt-6 space-y-3">
      {/* 预览工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {spec.kind === "markdown" && <span className="font-mono uppercase">Markdown</span>}
          {spec.kind === "html" && <span className="font-mono uppercase">HTML · 沙箱预览</span>}
          {spec.kind === "csv" && (
            <span className="font-mono">
              CSV · {csvRows.length} 行 × {csvRows[0]?.length ?? 0} 列
            </span>
          )}
          {spec.kind === "json" && <span className="font-mono">JSON · {lineCount} 行</span>}
          {spec.kind === "code" && (
            <span className="font-mono">
              {spec.label} · {lineCount} 行
            </span>
          )}
          {spec.kind === "text" && <span className="font-mono">TXT · {lineCount} 行</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(spec.kind === "markdown" || spec.kind === "html" || spec.kind === "csv" || (spec.kind === "json" && formattedJson !== null)) && (
            <div className="flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("rendered")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  viewMode === "rendered"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {spec.kind === "csv" ? (
                  <TableIcon className="h-3.5 w-3.5" />
                ) : (
                  <EyeIcon className="h-3.5 w-3.5" />
                )}
                {spec.kind === "json" ? "格式化" : spec.kind === "csv" ? "表格" : "预览"}
              </button>
              <button
                type="button"
                onClick={() => setViewMode("source")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  viewMode === "source"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <CodeIcon className="h-3.5 w-3.5" />
                源码
              </button>
            </div>
          )}

          {spec.kind === "text" && (
            <button
              type="button"
              onClick={() => setWrapText((v) => !v)}
              className="inline-flex h-7 items-center rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              {wrapText ? "取消换行" : "自动换行"}
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopyContent()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <CopyIcon className="h-3.5 w-3.5" />
            复制内容
          </button>

          {spec.kind === "html" && fullscreenHref && (
            <>
              <button
                type="button"
                onClick={() => void handleCopyFullscreenUrl()}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <LinkSimpleIcon className="h-3.5 w-3.5" />
                复制全屏链接
              </button>
              <a
                href={fullscreenHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-accent/50 bg-accent/10 px-2.5 text-xs font-medium text-foreground transition hover:bg-accent/20"
              >
                <ArrowsOutSimpleIcon className="h-3.5 w-3.5" />
                全屏打开
              </a>
            </>
          )}
        </div>
      </div>

      {/* 各格式内容区 */}
      {spec.kind === "markdown" &&
        (viewMode === "rendered" ? (
          <div className="rounded-2xl border border-border bg-card/40 p-5 md:p-8">
            <MarkdownView content={text || "*空文件*"} />
          </div>
        ) : (
          <HighlightedCode code={text} language="markdown" />
        ))}

      {spec.kind === "html" &&
        (viewMode === "rendered" ? (
          <div className="overflow-hidden rounded-2xl border border-border bg-white shadow-xs">
            <iframe
              srcDoc={sandboxedHtml}
              sandbox="allow-scripts allow-forms allow-popups"
              title={asset.filename}
              className="block h-[72vh] w-full border-0 bg-white"
            />
          </div>
        ) : (
          <HighlightedCode code={text} language="xml" />
        ))}

      {spec.kind === "csv" &&
        (viewMode === "rendered" ? (
          csvRows.length === 0 ? (
            <div className="rounded-2xl border border-border bg-muted/20 py-12 text-center text-sm text-muted-foreground">
              空 CSV 文件
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-border bg-card/40">
              <div className="max-h-[70vh] overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs">
                    <tr>
                      <th className="w-10 border-b border-r border-border px-2.5 py-2 font-mono text-[11px] font-normal text-muted-foreground">
                        #
                      </th>
                      {csvRows[0].map((cell, colIdx) => (
                        <th
                          key={colIdx}
                          className="border-b border-r border-border px-3 py-2 font-medium text-foreground last:border-r-0"
                        >
                          {cell}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {csvRows.slice(1, MAX_CSV_PREVIEW_ROWS + 1).map((row, rowIdx) => (
                      <tr key={rowIdx} className="hover:bg-muted/30">
                        <td className="border-r border-border/70 px-2.5 py-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                          {rowIdx + 1}
                        </td>
                        {csvRows[0].map((_, colIdx) => (
                          <td
                            key={colIdx}
                            className="max-w-[320px] truncate border-r border-border/70 px-3 py-2 text-foreground/90 last:border-r-0"
                            title={row[colIdx] ?? ""}
                          >
                            {row[colIdx] ?? ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {csvRows.length - 1 > MAX_CSV_PREVIEW_ROWS && (
                <div className="border-t border-border bg-muted/30 px-4 py-2 text-center text-xs text-muted-foreground">
                  仅预览前 {MAX_CSV_PREVIEW_ROWS} 行（共 {csvRows.length - 1} 行数据），完整内容请下载查看
                </div>
              )}
            </div>
          )
        ) : (
          <pre className="m-0 max-h-[72vh] overflow-auto rounded-xl border border-border bg-muted/25 p-4 font-mono text-[13px] leading-relaxed text-foreground">
            {text}
          </pre>
        ))}

      {spec.kind === "json" && (
        <HighlightedCode
          code={viewMode === "rendered" && formattedJson !== null ? formattedJson : text}
          language="json"
        />
      )}

      {spec.kind === "code" && <HighlightedCode code={text} language={spec.lang} />}

      {spec.kind === "text" && (
        <pre
          className={`m-0 max-h-[72vh] overflow-auto rounded-xl border border-border bg-muted/25 p-4 font-mono text-[13px] leading-relaxed text-foreground ${
            wrapText ? "whitespace-pre-wrap break-words" : "whitespace-pre"
          }`}
        >
          {text}
        </pre>
      )}
    </div>
  );
}
