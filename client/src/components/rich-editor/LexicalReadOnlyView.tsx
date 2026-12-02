import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { registerCodeHighlighting } from "@lexical/code";
import { useCallback, useEffect, useMemo, type MouseEvent } from "react";
import { useNavigate } from "react-router";
import type { SerializedEditorState } from "lexical";
import { richEditorNodes } from "../../features/rich-editor/schema";
import { richEditorTheme } from "../../features/rich-editor/theme";
import { ensureNonEmptyEditorState } from "../../features/rich-editor/storage";
import { resolveClientHref } from "../../lib/space-links";
import { RichEditorContext } from "./context";
import "../../features/rich-editor/rich-editor.css";

function ReadOnlyCodeHighlightPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => registerCodeHighlighting(editor), [editor]);
  return null;
}

const noopContext = {
  notify: () => {},
  addAsset: () => {}
};

export function LexicalReadOnlyView({
  editorState,
  currentPath
}: {
  editorState: SerializedEditorState;
  currentPath?: string;
}) {
  const navigate = useNavigate();
  const serialized = useMemo(
    () => JSON.stringify(ensureNonEmptyEditorState(editorState)),
    [editorState]
  );

  const handleContainerClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest("a");
      if (!anchor) return;
      const rawHref = anchor.getAttribute("href");
      if (!rawHref) return;
      const resolved = resolveClientHref(rawHref, currentPath);
      if (resolved?.isSpaRoute) {
        e.preventDefault();
        navigate(resolved.href);
      }
    },
    [currentPath, navigate]
  );

  const initialConfig = useMemo(
    () => ({
      namespace: "BlogusRichReadOnly",
      editable: false,
      theme: richEditorTheme,
      nodes: richEditorNodes,
      editorState: serialized,
      onError(error: Error) {
        console.error("[LexicalReadOnlyView]", error);
      }
    }),
    [serialized]
  );

  return (
    <RichEditorContext.Provider value={noopContext}>
      <LexicalComposer key={serialized} initialConfig={initialConfig}>
        <div className="re-editor-root" onClick={handleContainerClick}>
          <RichTextPlugin
            contentEditable={<ContentEditable className="outline-none" />}
            placeholder={null}
            ErrorBoundary={LexicalErrorBoundary}
          />
          <ReadOnlyCodeHighlightPlugin />
        </div>
      </LexicalComposer>
    </RichEditorContext.Provider>
  );
}
