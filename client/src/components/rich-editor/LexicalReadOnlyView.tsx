import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { registerCodeHighlighting } from "@lexical/code";
import { useEffect, useMemo } from "react";
import type { SerializedEditorState } from "lexical";
import { richEditorNodes } from "../../features/rich-editor/schema";
import { richEditorTheme } from "../../features/rich-editor/theme";
import { ensureNonEmptyEditorState } from "../../features/rich-editor/storage";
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

export function LexicalReadOnlyView({ editorState }: { editorState: SerializedEditorState }) {
  const serialized = useMemo(
    () => JSON.stringify(ensureNonEmptyEditorState(editorState)),
    [editorState]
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
        <div className="re-editor-root">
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
