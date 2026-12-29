import { boxOf, neighbourBox, textLineBoxes } from "./selection-shape/measure";
import { selectionPath, within, type Rect, type SelectedBox } from "./selection-shape/shape";

const SVG = "http://www.w3.org/2000/svg";
const MESSAGE = "[data-chat-find-document-id] .chat-markdown, [data-user-message-clamp]";

function outline(root: HTMLElement, range: Range) {
  const boxes: SelectedBox[] = [];
  const excluded: Rect[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const formulas = new Set<Element>();
  const viewport = root.isContentEditable ? root.getBoundingClientRect() : null;
  // The editor scrolls vertically but its side padding lives outside the editable box.
  const verticalClip = viewport && {
    top: viewport.top,
    bottom: viewport.bottom,
    left: -Infinity,
    right: Infinity,
  };
  const em = parseFloat(getComputedStyle(root).fontSize);
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text;
    if (!node.length || !range.intersectsNode(node)) continue;
    const parent = node.parentElement!;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    if (to <= from) continue;
    const formula = parent.closest(".katex");
    if (formula && formulas.has(formula)) continue;
    if (formula) formulas.add(formula);
    const block = parent.closest("p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote") ?? root;
    const style = getComputedStyle(block);
    const font = parseFloat(style.fontSize);
    const pitch = parseFloat(style.lineHeight) || font * 1.5;
    const clip =
      verticalClip ??
      parent.closest("pre, .chat-markdown-table__scroll, .katex-display")?.getBoundingClientRect();
    const locked = getComputedStyle(formula ?? parent).userSelect === "none";
    const rects = formula
      ? [boxOf(formula.getBoundingClientRect())]
      : textLineBoxes(node, from, to, font, block.tagName === "PRE");
    for (const rect of rects) {
      const visible = within(rect, clip);
      if (!visible) continue;
      if (locked) excluded.push(visible);
      else boxes.push({ ...visible, block, em: font, pitch, whole: !!formula, clip: clip ?? null });
    }
  }
  for (const step of [-1, 1] as const) {
    const end = step === -1 ? range.startContainer : range.endContainer;
    if (!root.contains(end)) continue;
    const neighbour = neighbourBox(root, range, step);
    if (neighbour) excluded.push(neighbour);
  }
  return selectionPath(boxes, excluded, { em, lineGap: 3.5 });
}

export function watchEmbedSelection(root: HTMLElement) {
  if (document.documentElement.dataset.synaraEmbed !== "true") return;
  const editor = !root.hasAttribute("data-chat-scroll-container");
  const layers = new Map<HTMLElement, SVGSVGElement>();
  let composing = false;
  let frame = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const changes = new MutationObserver(schedule);
  const size = new ResizeObserver(schedule);
  function remove(node: HTMLElement, svg: SVGSVGElement) {
    const host = svg.parentElement;
    svg.remove();
    if (!host?.querySelector(":scope > .embed-selection"))
      host?.removeAttribute("data-selection-host");
    node.removeAttribute("data-drawn-selection");
    size.unobserve(node);
    layers.delete(node);
  }
  function paint() {
    frame = 0;
    changes.disconnect();
    const selection = document.getSelection();
    const range =
      !composing && selection?.rangeCount && !selection.isCollapsed
        ? selection.getRangeAt(0)
        : null;
    const active = new Set<HTMLElement>();
    if (range?.intersectsNode(root) && document.documentElement.dataset.synaraEmbed === "true") {
      const targets = editor ? [root] : root.querySelectorAll<HTMLElement>(MESSAGE);
      for (const target of targets) {
        if (!range.intersectsNode(target) || target.parentElement?.closest(MESSAGE)) continue;
        const d = outline(target, range);
        if (!d) continue;
        active.add(target);
        let svg = layers.get(target);
        if (!svg?.isConnected) {
          svg = document.createElementNS(SVG, "svg");
          svg.setAttribute("aria-hidden", "true");
          svg.classList.add("embed-selection");
          svg.append(document.createElementNS(SVG, "path"));
          // Lexical owns the editable children, and Markdown uses :last-child for spacing.
          target.parentElement!.append(svg);
          if (!editor) target.parentElement!.setAttribute("data-selection-host", "");
          target.setAttribute("data-drawn-selection", "");
          layers.set(target, svg);
          size.observe(target);
        }
        const { left, top } = svg.getBoundingClientRect();
        svg.firstElementChild!.setAttribute("transform", `translate(${-left} ${-top})`);
        svg.firstElementChild!.setAttribute("d", d);
      }
      changes.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
    for (const [target, svg] of layers) if (!active.has(target)) remove(target, svg);
  }
  const start = () => {
    cancelAnimationFrame(frame);
    composing = true;
    paint();
  };
  const end = () => {
    composing = false;
    schedule();
  };
  const events = new AbortController();
  const { signal } = events;
  root.addEventListener("compositionstart", start, { signal });
  root.addEventListener("compositionend", end, { signal });
  root.addEventListener(
    "scroll",
    (event) => {
      // The layer rides its row. Only nested scrollers and the editor move text inside it.
      if (layers.size && (editor || event.target !== root)) schedule();
    },
    { capture: true, signal },
  );
  document.addEventListener("selectionchange", schedule, { signal });
  document.fonts?.addEventListener("loadingdone", schedule, { signal });
  schedule();
  return () => {
    events.abort();
    cancelAnimationFrame(frame);
    changes.disconnect();
    size.disconnect();
    for (const [target, svg] of layers) remove(target, svg);
  };
}
