import type { LegendListRef } from "@legendapp/list/react";
import { ThreadId } from "@synara/contracts";
import { createRef, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useChatTranscriptScroll } from "./useChatTranscriptScroll";
import type { TimelineEntry } from "../../session-logic";

const EMPTY_TIMELINE: [] = [];
const waitForFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

describe("transcript follow after switching threads", () => {
  it("anchors a clicked row in the transcript as its pane moves and zooms", async () => {
    const scroller = createRef<HTMLDivElement>();
    const spacer = createRef<HTMLDivElement>();
    const listRef = {
      current: {
        getScrollableNode: () => scroller.current,
        scrollToEnd: async () => {},
      } as unknown as LegendListRef,
    };
    function Harness() {
      const controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("zoom-anchor"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return (
        <div
          ref={scroller}
          onClickCapture={controls.onMessagesClickCaptureBase}
          style={{
            height: 200,
            width: 400,
            overflow: "auto",
            overflowAnchor: "none",
            transformOrigin: "top left",
          }}
        >
          <div ref={spacer} style={{ height: 350 }} />
          <button type="button">Details</button>
          <div style={{ height: 900 }} />
        </div>
      );
    }
    const screen = await render(<Harness />);
    try {
      const node = scroller.current!;
      node.scrollTop = 300;
      node.querySelector("button")!.click();
      spacer.current!.style.height = "390px";
      node.style.transform = "translateY(60px) scale(1.5)";
      await waitForFrames();
      expect(node.scrollTop).toBe(340);
    } finally {
      await screen.unmount();
    }
  });

  it("follows an idle destination after leaving a detached transcript", async () => {
    const node = document.createElement("div");
    Object.defineProperties(node, {
      scrollHeight: { value: 1_000 },
      clientHeight: { value: 200 },
      scrollTop: { value: 300, writable: true },
    });
    const scrollToEnd = vi.fn(async () => {
      node.scrollTop = 800;
    });
    const listRef = {
      current: {
        scrollToEnd,
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness({
      threadId,
      timelineEntries = EMPTY_TIMELINE,
    }: {
      threadId: string;
      timelineEntries?: TimelineEntry[];
    }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe(threadId),
        legendListRef: listRef,
        timelineEntries,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const screen = await render(<Harness threadId="first" />);
    try {
      await waitForFrames();
      controls!.onTranscriptNavigate();
      await screen.rerender(<Harness threadId="first" />);
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(true);

      for (const threadId of ["second", "first"]) {
        node.scrollTop = 300;
        scrollToEnd.mockClear();
        await screen.rerender(<Harness threadId={threadId} />);
        await waitForFrames();
        expect(controls!.isUserScrollDetached).toBe(false);
        expect(scrollToEnd).toHaveBeenCalledTimes(1);
        expect(node.scrollTop).toBe(800);
        scrollToEnd.mockClear();
        for (const detail of ["Inspecting the boundary", "Verifying cancellation"]) {
          await screen.rerender(
            <Harness
              threadId={threadId}
              timelineEntries={[
                {
                  kind: "work",
                  id: "live-reasoning",
                  createdAt: "2026-03-17T19:12:28.000Z",
                  entry: {
                    id: "live-reasoning",
                    createdAt: "2026-03-17T19:12:28.000Z",
                    tone: "tool",
                    label: "Reasoning trace",
                    toolCallId: "reasoning-item",
                    toolStatus: "running",
                    detail,
                  },
                },
              ]}
            />,
          );
          await waitForFrames();
          expect(scrollToEnd).not.toHaveBeenCalled();
        }
        controls!.onTranscriptNavigate();
        await screen.rerender(<Harness threadId={threadId} />);
      }
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])(
    "keeps live follow during the scroll guard (switch while pending: %s)",
    async (switchWhilePending) => {
      let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
      const node = document.createElement("div");
      node.style.cssText = "height: 200px; overflow: auto";
      const content = document.createElement("div");
      content.style.height = "1000px";
      node.append(content);
      document.body.append(node);
      let lastEndScrollTime = 0;
      const listRef = {
        current: {
          scrollToEnd: async () => {
            lastEndScrollTime = performance.now();
            node.scrollTop = node.scrollHeight;
          },
          getScrollableNode: () => node,
        } as unknown as LegendListRef,
      };
      function Harness({ threadId }: { threadId: string }) {
        controls = useChatTranscriptScroll({
          activeThreadId: ThreadId.makeUnsafe(threadId),
          legendListRef: listRef,
          timelineEntries: EMPTY_TIMELINE,
          hasStreamingAssistantText: true,
          composerTranscriptInsetPx: 0,
          isInactiveSplitPane: false,
        });
        return null;
      }
      const screen = await render(<Harness threadId="first" />);
      try {
        await waitForFrames();
        await screen.rerender(<Harness threadId="second" />);
        await waitForFrames();
        expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(0);
        content.style.height = "1600px";
        const notifyLayoutChange = () => {
          const clock = vi.spyOn(performance, "now").mockReturnValue(lastEndScrollTime);
          try {
            controls!.onIsAtEndChange(false);
          } finally {
            clock.mockRestore();
          }
        };
        notifyLayoutChange();
        if (switchWhilePending) {
          await screen.rerender(<Harness threadId="third" />);
          await waitForFrames();
          content.style.height = "2000px";
          notifyLayoutChange();
        }
        await vi.waitFor(() =>
          expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(0),
        );
        expect(controls!.isUserScrollDetached).toBe(false);
      } finally {
        await screen.unmount();
        node.remove();
      }
    },
  );

  it("preserves send-anchor ownership when an idle destination starts streaming", async () => {
    const node = document.createElement("div");
    const scrollToEnd = vi.fn(async () => {});
    const listRef = {
      current: {
        scrollToEnd,
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness({ threadId, streaming }: { threadId: string; streaming: boolean }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe(threadId),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: streaming,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const screen = await render(<Harness threadId="first" streaming={false} />);
    try {
      await waitForFrames();
      await screen.rerender(<Harness threadId="second" streaming={false} />);
      await waitForFrames();
      scrollToEnd.mockClear();

      controls!.tailAnchorScrollInFlightRef.current = true;
      await screen.rerender(<Harness threadId="second" streaming />);
      await waitForFrames();
      expect(scrollToEnd).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });
});

function createOverflowingList(owner = document) {
  // Detached nodes have no layout, so model an overflowing viewport directly.
  const node = owner.createElement("div");
  Object.defineProperties(node, {
    scrollHeight: { value: 1_000 },
    clientHeight: { value: 200 },
    scrollTop: { value: 800, writable: true },
  });
  return {
    current: {
      scrollToEnd: vi.fn(async () => {}),
      getScrollableNode: () => node,
      getState: () => ({ isAtEnd: false }),
    } as unknown as LegendListRef,
  };
}

describe("transcript detach on reader gestures", () => {
  it.each([false, true])("detaches before the queued frame (child window %s)", async (child) => {
    const frame = child ? document.body.appendChild(document.createElement("iframe")) : null;
    const listRef = createOverflowingList(frame?.contentDocument ?? document);
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    const committedFollow = { current: true };
    function List({ followLiveOutput }: { followLiveOutput: boolean }) {
      useLayoutEffect(() => {
        committedFollow.current = followLiveOutput;
      }, [followLiveOutput]);
      return null;
    }
    function Harness() {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("detach-frame"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: true,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return <List followLiveOutput={!controls.isUserScrollDetached} />;
    }
    const screen = await render(<Harness />);
    try {
      await waitForFrames();
      expect(committedFollow.current).toBe(true);
      // Wheel input arrives in the same frame as animation callbacks, so the queued maintain-at-end callback runs before any deferred React render.
      requestAnimationFrame(() => {
        controls!.onMessagesWheelBase({ ctrlKey: false, deltaY: -120 } as never);
      });
      const followSeenByQueuedFrame = new Promise<boolean>((resolve) => {
        requestAnimationFrame(() => resolve(committedFollow.current));
      });
      expect(await followSeenByQueuedFrame).toBe(false);
    } finally {
      await screen.unmount();
      frame?.remove();
    }
  });

  // The browser delivers an end-scroll's event a frame later, so a gesture can land before it.
  it("stays detached when the list's own end-scroll is reported after a wheel up", async () => {
    const node = document.createElement("div");
    node.style.cssText = "height: 200px; overflow: auto";
    const content = document.createElement("div");
    content.style.height = "1000px";
    node.append(content);
    document.body.append(node);
    const isAtEnd = () => node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
    const listRef = {
      current: {
        scrollToEnd: async () => {
          node.scrollTop = node.scrollHeight;
        },
        getScrollableNode: () => node,
        getState: () => ({ isAtEnd: isAtEnd() }),
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness() {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("late-end-scroll"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: true,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const screen = await render(<Harness />);
    node.addEventListener("scroll", () => {
      controls!.onMessagesScrollBase();
      controls!.onIsAtEndChange(isAtEnd());
    });
    try {
      await waitForFrames();
      content.style.height = "1100px";
      node.scrollTop = node.scrollHeight;
      const endScrollReported = new Promise((resolve) =>
        node.addEventListener("scroll", resolve, { once: true }),
      );
      controls!.onMessagesWheelBase({ ctrlKey: false, deltaY: -120 } as never);
      await endScrollReported;
      node.scrollTop -= 120;
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(true);

      node.scrollTop = node.scrollHeight;
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(false);
    } finally {
      await screen.unmount();
      node.remove();
    }
  });

  // The list here is a stand-in that scrolls by the hook's state, and no event is a wheel; MessagesTimeline.inlineVisual.browser.tsx checks the real list's viewport.
  it("keeps the detached state through a press until the reader moves or lets go, in every order of five events", async () => {
    const threadId = ThreadId.makeUnsafe("press-orders");
    let scrollHeight = 0;
    let scrollTop = 0;
    let scrollReportPending = false;
    const node = document.createElement("div");
    Object.defineProperties(node, {
      clientHeight: { value: 200 },
      scrollHeight: { get: () => scrollHeight },
      scrollTop: { get: () => scrollTop },
    });
    document.body.append(node);
    const isAtEnd = () => scrollHeight - 200 - scrollTop <= 1;
    const scrollTo = (top: number) => {
      if (top !== scrollTop) scrollReportPending = true;
      scrollTop = top;
    };
    const scrollToEnd = async () => scrollTo(scrollHeight - 200);
    const listRef = {
      current: {
        scrollToEnd,
        getScrollableNode: () => node,
        getState: () => ({ isAtEnd: isAtEnd() }),
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness() {
      controls = useChatTranscriptScroll({
        activeThreadId: threadId,
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    node.addEventListener("pointerdown", ({ type, pointerId }) =>
      controls!.onMessagesPointerDownBase({ type, target: node, pointerId }),
    );
    node.addEventListener("pointerup", () => controls!.onMessagesPointerUpBase());
    const pointer = (target: HTMLElement, type: string) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 }));
    const events = {
      grow: () => {
        scrollHeight += 100;
        if (!controls!.isUserScrollDetached) void scrollToEnd();
      },
      report: () => {
        if (!scrollReportPending) return;
        scrollReportPending = false;
        controls!.onMessagesScrollBase();
        controls!.onIsAtEndChange(isAtEnd());
      },
      press: () => pointer(node, "pointerdown"),
      release: () => pointer(node, "pointerup"),
      releaseOutside: () => pointer(document.body, "pointerup"),
      leaveEnd: () => scrollTo(scrollTop - 50),
      returnToEnd: () => void scrollToEnd(),
    };
    const names = Object.keys(events) as (keyof typeof events)[];
    const screen = await render(<Harness />);
    try {
      await waitForFrames();
      const broken: string[] = [];
      for (let order = 0; order < names.length ** 5; order += 1) {
        const sequence = Array.from(
          { length: 5 },
          (_, step) => names[Math.floor(order / names.length ** step) % names.length]!,
        );
        scrollHeight = 1_000;
        scrollTop = 800;
        scrollReportPending = false;
        flushSync(() => controls!.armTranscriptAutoFollow(threadId));
        let held = false;
        let awayReported = false;
        for (const [step, name] of sequence.entries()) {
          const top = scrollTop;
          const reported = name === "report" && scrollReportPending;
          const released = name === "release" || name === "releaseOutside";
          const releasedAtEnd = released && held && isAtEnd();
          flushSync(() => void events[name]());
          held = name === "press" || (held && !released && scrollTop === top);
          const returned = reported && awayReported && isAtEnd();
          awayReported = name !== "press" && (awayReported || (reported && !isAtEnd()));
          const detached = controls!.isUserScrollDetached;
          if (detached ? releasedAtEnd || returned : held) {
            broken.push(sequence.slice(0, step + 1).join(" > "));
          }
        }
      }
      expect([...new Set(broken)]).toEqual([]);
    } finally {
      await screen.unmount();
      node.remove();
    }
  });

  it("detaches without a flushSync warning when a gesture lands inside a commit", async () => {
    const listRef = createOverflowingList();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function GestureDuringCommit({ fire }: { fire: boolean }) {
      useLayoutEffect(() => {
        if (fire) controls!.onMessagesPointerDownBase();
      }, [fire]);
      return null;
    }
    function Harness({ fire }: { fire: boolean }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("detach-commit"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return <GestureDuringCommit fire={fire} />;
    }
    const screen = await render(<Harness fire={false} />);
    try {
      await waitForFrames();
      await screen.rerender(<Harness fire />);
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(true);
      expect(consoleError.mock.calls.some((call) => String(call[0]).includes("flushSync"))).toBe(
        false,
      );
    } finally {
      consoleError.mockRestore();
      await screen.unmount();
    }
  });
});

describe("transcript follow when the composer changes height", () => {
  it("keeps a reader at the end as it grows and leaves a reader who scrolled up in place", async () => {
    const node = document.createElement("div");
    node.style.cssText = "height: 200px; overflow: auto";
    const content = document.createElement("div");
    content.style.height = "1000px";
    node.append(content);
    document.body.append(node);
    const listRef = {
      current: {
        scrollToEnd: async () => {
          node.scrollTop = node.scrollHeight;
        },
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    function Harness({ insetPx }: { insetPx: number }) {
      useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("thread"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: insetPx,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const setInset = async (insetPx: number) => {
      content.style.paddingBottom = `${insetPx}px`;
      await screen.rerender(<Harness insetPx={insetPx} />);
      await waitForFrames();
    };
    const distanceFromEnd = () => node.scrollHeight - node.clientHeight - node.scrollTop;
    const screen = await render(<Harness insetPx={0} />);
    try {
      node.scrollTop = node.scrollHeight;
      await waitForFrames();

      for (const insetPx of [48, 96]) {
        await setInset(insetPx);
        expect(distanceFromEnd()).toBeLessThan(1);
      }

      node.scrollTop = 300;
      await waitForFrames();
      for (const insetPx of [144, 48, 0]) {
        await setInset(insetPx);
        expect(node.scrollTop).toBe(300);
      }
    } finally {
      await screen.unmount();
      node.remove();
    }
  });
});
