import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect } from "react";
import { watchEmbedSelection } from "../lib/embedSelection";

export function ComposerDrawnSelectionPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    if (document.documentElement.dataset.synaraEmbed !== "true") return;
    let detach: (() => void) | undefined;
    return editor.registerRootListener((root) => {
      detach?.();
      detach = root ? watchEmbedSelection(root) : undefined;
    });
  }, [editor]);
  return null;
}
