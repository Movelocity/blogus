import { type Dispatch, type SetStateAction, useEffect, useId, useRef, useState } from "react";
import { SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";

export function parseTags(tags: string[], input: string) {
  const added = input.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean);
  return [...new Set([...tags, ...added])];
}

interface Props {
  tags: string[];
  input: string;
  excerpt: string;
  onTags: Dispatch<SetStateAction<string[]>>;
  onInput: (value: string) => void;
  onExcerpt: (value: string) => void;
}

export function DocumentProperties({ tags, input, excerpt, onTags, onInput, onExcerpt }: Props) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const next = parseTags(tags, input);
  const error = next.length > 20 ? "最多 20 个标签" : next.some((tag) => tag.length > 60) ? "标签最多 60 个字符" : "";

  function commit() {
    if (!input || error) return;
    onTags(next);
    onInput("");
  }

  // 手机键盘弹起时，抽屉跟随可视区底部。
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = panel.current;
    if (!open || !viewport || !element) return;
    const update = () => {
      element.style.setProperty("--panel-h", viewport.height + "px");
      element.style.setProperty("--panel-bottom", Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + "px");
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [open]);

  return (
    <>
      <button type="button" popoverTarget={id} aria-label="文档属性" title="文档属性"
        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-accent"
        aria-expanded={open}>
        <SlidersHorizontalIcon size={18} />
        <span className="hidden lg:inline">属性</span>
      </button>
      <div ref={panel} id={id} popover="auto" role="dialog" aria-label="文档属性"
        onToggle={(e) => setOpen(e.currentTarget.matches(":popover-open"))}
        className="fixed inset-auto right-0 bottom-[var(--panel-bottom,0px)] m-0 max-h-[calc(var(--panel-h,100dvh)-1rem)] w-full overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-background p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-foreground shadow-xl backdrop:bg-black/30 sm:top-14 sm:right-4 sm:bottom-auto sm:max-h-[calc(100dvh-4rem)] sm:w-96 sm:rounded-xl sm:backdrop:bg-transparent">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-medium">文档属性</h2>
          <button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="关闭属性"
            className="-mr-2 grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
            <XIcon size={16} />
          </button>
        </div>
        <label className="text-xs text-muted-foreground" htmlFor={id + "-tag"}>标签</label>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-border p-2 focus-within:border-accent">
          {tags.map((tag, index) => (
            <button key={index} type="button" aria-label={"移除标签 " + tag}
              onClick={() => onTags((current) => current.filter((_, i) => i !== index))}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs hover:text-accent">
              <span className="truncate">{tag}</span><XIcon size={12} className="shrink-0" />
            </button>
          ))}
          <input id={id + "-tag"} value={input} placeholder="添加标签" aria-label="添加标签" title="回车或逗号分隔"
            className="h-7 min-w-24 flex-1 bg-transparent px-1 text-base outline-none sm:text-sm"
            onChange={(e) => onInput(e.target.value)} onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (["Enter", ",", "，"].includes(e.key)) {
                e.preventDefault();
                commit();
              }
            }} />
        </div>
        {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
        <label className="mt-5 block text-xs text-muted-foreground">
          摘要
          <textarea value={excerpt} onChange={(e) => onExcerpt(e.target.value)} rows={4} maxLength={2000}
            className="mt-2 block w-full resize-y rounded-lg border border-border bg-transparent p-3 text-base leading-relaxed text-foreground outline-none focus:border-accent sm:text-sm" />
        </label>
      </div>
    </>
  );
}
