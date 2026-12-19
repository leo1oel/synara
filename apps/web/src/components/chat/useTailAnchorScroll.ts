import { type MessageId } from "@synara/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { useLayoutEffect, useRef, type RefObject } from "react";

import { ANCHOR_SLIDE_DURATION_MS, anchorSlideOffsetPx } from "./transcriptScroll";

const ANCHOR_SLIDE_MAX_MS = 3_000;
// Releasing on "landed" is not enough: rows above keep settling for a few hundred ms and would shove the message off its coordinate.
const ANCHOR_HOLD_QUIET_MS = 450;
const STEER_ANCHOR_MIN_SETTLE_MS = 500;
const ANCHOR_MOUNT_MAX_WAIT_MS = 1_000;
// The response must overflow the reserve for consecutive frames before hand-off, so a one-frame reserve recompute cannot end the hold early.
const ANCHOR_OVERFLOW_HANDOFF_FRAMES = 3;
// How far past the viewport bottom the transcript may sit while the anchor is
// held before that counts as overflow. While the reserve is doing its job the
// tail sits exactly at the viewport bottom, so one transcript inset covers
// reserve-recompute and layout rounding without delaying a real handoff.
const ANCHOR_OVERFLOW_SLACK_PX = 16;
// A freshly committed row can report a transient position for one frame before
// the list assigns its real offset. The first move of the slide waits for the
// row's content position to repeat, but no longer than this.
const ANCHOR_POSITION_CONFIRM_MAX_MS = 150;

type ScrollableListRef = RefObject<Pick<LegendListRef, "getScrollableNode"> | null>;

interface UseTailAnchorScrollOptions {
  listRef: ScrollableListRef;
  timelineRootRef: RefObject<HTMLElement | null>;
  anchorMessageId: MessageId | null;
  anchorScrollInFlightRef?: RefObject<boolean> | undefined;
  onAnchorSlideFinished?: ((messageId: MessageId) => void) | undefined;
  /** Changes whenever transcript content may have moved the anchor row. */
  contentChangeSignal?: unknown;
  messageChangeSignal?: unknown;
  animateAnchorSlide?: boolean | undefined;
  /** Keep correcting the anchor while its turn is active, until the response outgrows the reserve. */
  holdWhileTurnInProgress?: boolean | undefined;
}

/**
 * The list's scroll container. The transcript can be drawn in another window (the mini
 * chat), whose elements are not this window's `HTMLElement`, so the check is made against
 * the node's own window.
 */
export function getScrollContainer(listRef: ScrollableListRef): HTMLElement | null {
  const node: unknown = listRef.current?.getScrollableNode?.();
  const view =
    typeof node === "object" && node !== null && "ownerDocument" in node
      ? (node.ownerDocument as Document | null)?.defaultView
      : null;
  return view && node instanceof view.HTMLElement ? (node as HTMLElement) : null;
}

function anchoredScrollTargetPx(
  container: HTMLElement,
  anchorElement: HTMLElement | null,
  topInsetPx: number,
): {
  desired: number;
  clamped: number;
  maxScrollTopPx: number;
  offsetFromViewportTop: number;
} | null {
  if (!anchorElement || anchorElement.getClientRects().length === 0) {
    return null;
  }
  const offsetFromViewportTop =
    anchorElement.getBoundingClientRect().top - container.getBoundingClientRect().top;
  const maxScrollTopPx = Math.max(0, container.scrollHeight - container.clientHeight);
  const desired = Math.max(0, container.scrollTop + offsetFromViewportTop - topInsetPx);
  return {
    desired,
    clamped: Math.min(maxScrollTopPx, desired),
    maxScrollTopPx,
    offsetFromViewportTop,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useTailAnchorScroll({
  listRef,
  timelineRootRef,
  anchorMessageId,
  anchorScrollInFlightRef,
  onAnchorSlideFinished,
  contentChangeSignal,
  messageChangeSignal,
  animateAnchorSlide = true,
  holdWhileTurnInProgress = false,
}: UseTailAnchorScrollOptions): void {
  const anchorSlideCorrectionRef = useRef<(() => void) | null>(null);
  const lastContentChangeAtRef = useRef(0);
  const animateAnchorSlideRef = useRef(animateAnchorSlide);
  const holdWhileTurnInProgressRef = useRef(holdWhileTurnInProgress);

  useLayoutEffect(() => {
    animateAnchorSlideRef.current = animateAnchorSlide;
  }, [anchorMessageId, animateAnchorSlide]);

  useLayoutEffect(() => {
    holdWhileTurnInProgressRef.current = holdWhileTurnInProgress;
  }, [holdWhileTurnInProgress]);

  useLayoutEffect(() => {
    if (anchorMessageId === null) {
      if (anchorScrollInFlightRef) {
        anchorScrollInFlightRef.current = false;
      }
      return;
    }

    const anchorId = anchorMessageId;
    const easeToAnchor = animateAnchorSlideRef.current && !prefersReducedMotion();
    if (anchorScrollInFlightRef) {
      anchorScrollInFlightRef.current = true;
    }

    let disposed = false;
    let frameId: number | null = null;
    let layoutObserver: MutationObserver | null = null;
    let topInsetPx: number | null = null;
    const startedAt = performance.now();
    let hasLanded = false;
    let lastCorrectionAt = startedAt;
    let overflowFrames = 0;
    let frameCount = 0;
    let overflowCountedFrame = -1;
    let confirmedDesired: number | null = null;
    let glideStartedAt: number | null = null;
    let glideFromOffsetPx = 0;

    function stopFrameLoop(): void {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
        frameId = null;
      }
      anchorSlideCorrectionRef.current = null;
      layoutObserver?.disconnect();
      layoutObserver = null;
    }

    function finishAnchorSlide(): void {
      stopFrameLoop();
      if (anchorScrollInFlightRef) {
        anchorScrollInFlightRef.current = false;
      }
      onAnchorSlideFinished?.(anchorId);
    }

    function findAnchorElement(): HTMLElement | null {
      return (
        timelineRootRef.current?.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(anchorId)}"]`,
        ) ?? null
      );
    }

    function advanceAnchorSlide(now: number): boolean {
      if (disposed) {
        return true;
      }
      if (anchorScrollInFlightRef && !anchorScrollInFlightRef.current) {
        finishAnchorSlide();
        return true;
      }
      const elapsedMs = now - startedAt;

      const container = getScrollContainer(listRef);
      if (container && topInsetPx === null) {
        topInsetPx = Number.parseFloat(window.getComputedStyle(container).paddingTop) || 0;
      }
      const target = container
        ? anchoredScrollTargetPx(container, findAnchorElement(), topInsetPx ?? 0)
        : null;
      if (!container || target === null) {
        if (elapsedMs < ANCHOR_MOUNT_MAX_WAIT_MS) {
          return false;
        }
        finishAnchorSlide();
        return true;
      }

      // A non-repeating `desired` before the first move means the row was measured mid-layout; acting on it would snap to a coordinate it never had.
      if (!easeToAnchor && !hasLanded && elapsedMs < ANCHOR_POSITION_CONFIRM_MAX_MS) {
        const settled =
          confirmedDesired !== null && Math.abs(target.desired - confirmedDesired) <= 1;
        confirmedDesired = target.desired;
        if (!settled) {
          return false;
        }
      }

      const reachable = target.desired <= target.clamped + 1;
      // The mirror image: holding the anchor at the top leaves the live tail
      // below the viewport bottom, so the response has outgrown its reserve.
      // That is the hand-off to the list's own follow-the-tail — from here the
      // anchor is meant to scroll up and out of view.
      if (hasLanded && target.maxScrollTopPx - target.desired > ANCHOR_OVERFLOW_SLACK_PX) {
        if (overflowCountedFrame !== frameCount) {
          overflowCountedFrame = frameCount;
          overflowFrames += 1;
        }
        if (overflowFrames >= ANCHOR_OVERFLOW_HANDOFF_FRAMES) {
          // Scroll to the tail on hand-off: the list only re-sticks on its next content change, so releasing here strands short of the live edge.
          container.scrollTop = target.maxScrollTopPx;
          finishAnchorSlide();
          return true;
        }
      } else {
        overflowFrames = 0;
        overflowCountedFrame = -1;
      }

      // Start the glide from where the message is painted on the first measurable frame, not when the reserve is ready.
      const restOffsetPx = topInsetPx ?? 0;
      if (easeToAnchor && !hasLanded) {
        const scheduledOffsetPx =
          glideStartedAt === null
            ? Number.POSITIVE_INFINITY
            : anchorSlideOffsetPx({
                fromPx: glideFromOffsetPx,
                toPx: restOffsetPx,
                elapsedMs: now - glideStartedAt,
              });
        // Only re-seed during initial layout. Before applying this frame's
        // movement, the row naturally lags behind the scheduled offset. Letting
        // an unreachable target extend this window restarts the clock every
        // frame, even when the reserve is only two pixels short. After the
        // window, advance toward the reachable target and keep correcting it
        // as the reserve catches up.
        const belowSchedule = target.offsetFromViewportTop > scheduledOffsetPx + 1;
        if (
          glideStartedAt === null ||
          (belowSchedule && elapsedMs < ANCHOR_POSITION_CONFIRM_MAX_MS)
        ) {
          glideFromOffsetPx = Math.min(
            Math.max(target.offsetFromViewportTop, restOffsetPx),
            container.clientHeight,
          );
          glideStartedAt = now;
        }
      }

      // The landing frame takes the absolute coordinate because relative placement accumulates sub-pixel error and the hold must be exact.
      const glideElapsedMs = glideStartedAt === null ? 0 : now - glideStartedAt;
      const gliding =
        glideStartedAt !== null &&
        !hasLanded &&
        glideElapsedMs < ANCHOR_SLIDE_DURATION_MS &&
        elapsedMs < ANCHOR_SLIDE_MAX_MS;
      // While it does run, positioning the anchor relative to where it was just
      // measured keeps the motion on schedule even as the content above it
      // resizes: the scroll coordinate that holds a given visible offset moves,
      // the visible offset does not.
      const nextScrollTopPx = gliding
        ? Math.min(
            target.maxScrollTopPx,
            Math.max(
              0,
              container.scrollTop +
                target.offsetFromViewportTop -
                anchorSlideOffsetPx({
                  fromPx: glideFromOffsetPx,
                  toPx: restOffsetPx,
                  elapsedMs: glideElapsedMs,
                }),
            ),
          )
        : target.clamped;

      if (Math.abs(nextScrollTopPx - container.scrollTop) > 0.5) {
        lastCorrectionAt = now;
        container.scrollTop = nextScrollTopPx;
      }

      if (gliding) {
        return false;
      }

      if (reachable && Math.abs(target.clamped - container.scrollTop) <= 1) {
        hasLanded = true;
      } else {
        lastCorrectionAt = now;
      }

      const minHoldMs = easeToAnchor ? 0 : STEER_ANCHOR_MIN_SETTLE_MS;
      const quiet =
        hasLanded &&
        !holdWhileTurnInProgressRef.current &&
        now - Math.max(lastCorrectionAt, lastContentChangeAtRef.current) >= ANCHOR_HOLD_QUIET_MS;
      if ((!quiet || elapsedMs < minHoldMs) && elapsedMs < ANCHOR_SLIDE_MAX_MS) {
        return false;
      }
      finishAnchorSlide();
      return true;
    }

    anchorSlideCorrectionRef.current = () => {
      advanceAnchorSlide(performance.now());
    };
    const timelineRoot = timelineRootRef.current;
    if (timelineRoot && typeof MutationObserver !== "undefined") {
      layoutObserver = new MutationObserver(() => {
        anchorSlideCorrectionRef.current?.();
      });
      // LegendList mutates inline styles after the rAF step; correcting from the mutation avoids one frame with the anchor displaced.
      layoutObserver.observe(timelineRoot, {
        attributes: true,
        attributeFilter: ["style"],
        subtree: true,
      });
    }

    // Ignores the frame callback timestamp: it has a different origin than performance.now(), and mixing them makes eased progress jump backwards.
    const step = () => {
      frameId = null;
      frameCount += 1;
      if (!advanceAnchorSlide(performance.now())) {
        frameId = window.requestAnimationFrame(step);
      }
    };
    frameId = window.requestAnimationFrame(step);

    return () => {
      disposed = true;
      stopFrameLoop();
      if (anchorScrollInFlightRef) {
        anchorScrollInFlightRef.current = false;
      }
    };
  }, [anchorMessageId, anchorScrollInFlightRef, listRef, onAnchorSlideFinished, timelineRootRef]);

  // Only real message changes should restart the quiet-period hold. Tool and
  // work activity also update the full timeline, but they must not extend the
  // live-output anchor past the message-stream settle window.
  useLayoutEffect(() => {
    lastContentChangeAtRef.current = performance.now();
  }, [messageChangeSignal]);

  // React commits streamed text before paint; re-apply the slide coordinate in that layout window so no frame shows the anchor displaced.
  useLayoutEffect(() => {
    anchorSlideCorrectionRef.current?.();
  }, [contentChangeSignal]);
}
