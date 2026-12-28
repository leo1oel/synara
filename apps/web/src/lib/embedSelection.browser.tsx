import "../index.css";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import ChatMarkdown from "../components/ChatMarkdown";
import { watchEmbedSelection } from "./embedSelection";

// The embedded reader must keep the same text selected as the panel narrows.
it("follows a rewrapped reply without changing its height or extending the range", async () => {
  document.documentElement.dataset.synaraEmbed = "true";
  const view = await render(
    <div data-chat-scroll-container="true" style={{ width: 478 }}>
      <div data-chat-find-document-id="reply">
        <ChatMarkdown
          text="向量的维度越高，点积的数值就越大，softmax 会变得很尖，梯度几乎为零。"
          cwd={undefined}
          isStreaming={false}
        />
      </div>
    </div>,
  );
  const root = document.querySelector<HTMLElement>("[data-chat-scroll-container]")!;
  const detach = watchEmbedSelection(root);
  const selection = document.getSelection()!;
  try {
    const text = root.querySelector("p")!.firstChild!;
    const height = root.offsetHeight;
    selection.setBaseAndExtent(text, 3, text, 24);
    const covers = (offset: number) => {
      const path = root.querySelector<SVGPathElement>(".embed-selection path");
      if (!path) return null;
      const glyph = document.createRange();
      glyph.setStart(text, offset);
      glyph.setEnd(text, offset + 1);
      const rect = glyph.getBoundingClientRect();
      const centre = new DOMPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return path.isPointInFill(centre.matrixTransform(path.getScreenCTM()!.inverse()));
    };
    await expect.poll(() => covers(23)).toBe(true);
    expect(root.offsetHeight).toBe(height);
    root.style.width = "220px";
    expect(root.offsetHeight).toBeGreaterThan(height);
    await expect.poll(() => covers(23)).toBe(true);
    expect(covers(25)).toBe(false);
    expect(selection.toString()).toBe("维度越高，点积的数值就越大，softmax");
    selection.removeAllRanges();
    await expect.poll(() => covers(23)).toBeNull();
  } finally {
    detach?.();
    selection.removeAllRanges();
    delete document.documentElement.dataset.synaraEmbed;
    await view.unmount();
  }
});
