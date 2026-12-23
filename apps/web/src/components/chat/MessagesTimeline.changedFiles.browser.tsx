import "../../index.css";

import { CheckpointRef, MessageId, TurnId } from "@synara/contracts";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { TimelineEntry } from "../../session-logic";
import { MessagesTimeline } from "./MessagesTimeline";

const ASSISTANT_MESSAGE_ID = MessageId.makeUnsafe("changed-files-assistant");
const VISIBLE_FILE_PATHS = Array.from(
  { length: 3 },
  (_, index) => `apps/web/src/visible-${index + 1}.tsx`,
);
const OVERFLOW_FILE_PATHS = ["apps/web/src/overflow-1.tsx"];
const TURN_ID = TurnId.makeUnsafe("changed-files-turn");

const TIMELINE_ENTRIES: TimelineEntry[] = [
  {
    id: "changed-files-entry",
    kind: "message",
    createdAt: "2026-03-17T19:12:29.000Z",
    message: {
      id: ASSISTANT_MESSAGE_ID,
      role: "assistant",
      text: "done",
      createdAt: "2026-03-17T19:12:29.000Z",
      completedAt: "2026-03-17T19:12:30.000Z",
      streaming: false,
    },
  },
];

function ChangedFilesTimeline({
  filePaths = [...VISIBLE_FILE_PATHS, ...OVERFLOW_FILE_PATHS],
  overflowFilePaths,
  onOpenTurnDiff = () => {},
  onUndoTurnFiles,
  checkpointTurnCount,
}: {
  filePaths?: readonly string[];
  overflowFilePaths?: readonly string[];
  onOpenTurnDiff?: (turnId: TurnId, filePath?: string) => void;
  onUndoTurnFiles?: (turnCounts: readonly number[]) => void;
  checkpointTurnCount?: number;
}) {
  const paths = overflowFilePaths ? [...VISIBLE_FILE_PATHS, ...overflowFilePaths] : filePaths;
  const files = paths.map((path) => ({
    path,
    additions: 1,
    deletions: 0,
  }));

  return (
    <MessagesTimeline
      hasMessages
      isWorking={false}
      activeTurnInProgress={false}
      activeTurnStartedAt={null}
      timelineEntries={TIMELINE_ENTRIES}
      turnDiffSummaryByAssistantMessageId={
        new Map([
          [
            ASSISTANT_MESSAGE_ID,
            {
              turnId: TURN_ID,
              completedAt: "2026-03-17T19:12:30.000Z",
              assistantMessageId: ASSISTANT_MESSAGE_ID,
              files,
              ...(checkpointTurnCount === undefined
                ? {}
                : {
                    status: "ready",
                    checkpointRef: CheckpointRef.makeUnsafe(
                      `refs/synara/checkpoints/changed-files/turn/${checkpointTurnCount}`,
                    ),
                    checkpointTurnCount,
                  }),
            },
          ],
        ])
      }
      nowIso="2026-03-17T19:12:30.000Z"
      expandedWorkGroups={{}}
      onToggleWorkGroup={() => {}}
      onOpenTurnDiff={onOpenTurnDiff}
      {...(onUndoTurnFiles ? { onUndoTurnFiles } : {})}
      revertTurnCountByUserMessageId={new Map()}
      onRevertUserMessage={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      markdownCwd={undefined}
      resolvedTheme="dark"
      timestampFormat="locale"
      workspaceRoot={undefined}
    />
  );
}

function createTimelineHost(width = 700): HTMLDivElement {
  const host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:${width}px;height:520px;overflow:hidden;`;
  document.body.append(host);
  return host;
}

function editedFileRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-edited-file-row="true"]')];
}

describe("MessagesTimeline changed files", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("does not mount overflow rows until the user expands them", async () => {
    const host = createTimelineHost();
    const screen = await render(<ChangedFilesTimeline />, { container: host });

    try {
      await expect
        .poll(() => document.querySelectorAll('[data-edited-file-row="true"]').length)
        .toBe(VISIBLE_FILE_PATHS.length);
      for (const path of OVERFLOW_FILE_PATHS) {
        expect(document.body.textContent ?? "").not.toContain(path);
      }

      const expandButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => (button.textContent ?? "").includes("Show 1 more file"),
      );
      expect(expandButton).toBeDefined();
      expect(expandButton?.getAttribute("aria-expanded")).toBe("false");
      expandButton?.click();

      await expect
        .poll(() => document.querySelectorAll('[data-edited-file-row="true"]').length)
        .toBe(VISIBLE_FILE_PATHS.length + OVERFLOW_FILE_PATHS.length);
      for (const path of OVERFLOW_FILE_PATHS) {
        expect(document.body.textContent ?? "").toContain(path);
      }
      await expect.poll(() => expandButton?.getAttribute("aria-expanded")).toBe("true");
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("shows up to three files without an expansion control", async () => {
    const host = createTimelineHost();
    const screen = await render(<ChangedFilesTimeline overflowFilePaths={[]} />, {
      container: host,
    });

    try {
      await expect
        .poll(() => document.querySelectorAll('[data-edited-file-row="true"]').length)
        .toBe(VISIBLE_FILE_PATHS.length);
      expect(
        [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
          (button.textContent ?? "").includes("more file"),
        ),
      ).toBeUndefined();
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("fits three rows and the header actions inside a narrow side panel", async () => {
    const longPath = "apps/web/src/components/settings/providers/LatticeProvidersSettingsPanel.tsx";
    const host = createTimelineHost(360);
    const screen = await render(
      <ChangedFilesTimeline
        filePaths={[longPath, ...VISIBLE_FILE_PATHS.slice(1), ...OVERFLOW_FILE_PATHS]}
        checkpointTurnCount={2}
        onUndoTurnFiles={vi.fn()}
      />,
      { container: host },
    );

    try {
      await expect.poll(() => editedFileRows().length).toBe(VISIBLE_FILE_PATHS.length);
      const hostRight = host.getBoundingClientRect().right;
      for (const row of editedFileRows()) {
        expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(hostRight);
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
        const stat = row.querySelector<HTMLElement>("[data-edited-file-stat='true']")!;
        expect(stat.getBoundingClientRect().right).toBeLessThanOrEqual(hostRight);
      }
      for (const name of ["Undo", "View changes", "Show 1 more file"]) {
        const button = page.getByRole("button", { name, exact: true }).element();
        const rect = button.getBoundingClientRect();
        expect(rect.width, name).toBeGreaterThan(0);
        expect(rect.right, name).toBeLessThanOrEqual(hostRight);
      }
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  // Bug: at Lattice's narrowest Agent panel the card title vanished and Undo covered the totals.
  it("keeps the title whole and clear of Undo at the narrowest panel width", async () => {
    const host = createTimelineHost(220);
    const screen = await render(
      <ChangedFilesTimeline checkpointTurnCount={2} onUndoTurnFiles={vi.fn()} />,
      { container: host },
    );

    try {
      const title = page.getByText("Edited 4 files").element();
      const titleBlock = title.parentElement!.getBoundingClientRect();
      const undo = page.getByRole("button", { name: "Undo" }).element().getBoundingClientRect();
      expect(title.clientWidth).toBeGreaterThan(0);
      expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
      expect(undo.top).toBeGreaterThanOrEqual(titleBlock.bottom);
      const view = page.getByRole("button", { name: "View changes", exact: true }).element();
      expect(view.getBoundingClientRect().right).toBeLessThanOrEqual(
        host.getBoundingClientRect().right,
      );
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("expands and collapses the remaining files from the keyboard", async () => {
    const host = createTimelineHost();
    const screen = await render(
      <ChangedFilesTimeline overflowFilePaths={["apps/web/src/overflow-1.tsx", "README.md"]} />,
      { container: host },
    );

    try {
      const toggle = page.getByRole("button", { name: "Show 2 more files" }).element();
      toggle.focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => editedFileRows().length).toBe(VISIBLE_FILE_PATHS.length + 2);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.textContent).toBe("Show less");
      expect(document.activeElement).toBe(toggle);

      await userEvent.keyboard(" ");
      await expect.poll(() => toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.textContent).toBe("Show 2 more files");
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("opens the whole turn's diff from the header and one file's diff from its row", async () => {
    const onOpenTurnDiff = vi.fn();
    const host = createTimelineHost();
    const screen = await render(<ChangedFilesTimeline onOpenTurnDiff={onOpenTurnDiff} />, {
      container: host,
    });

    try {
      await page.getByRole("button", { name: "View changes", exact: true }).click();
      expect(onOpenTurnDiff).toHaveBeenLastCalledWith(TURN_ID);

      await page
        .getByRole("button", { name: `Review changes to ${VISIBLE_FILE_PATHS[1]}` })
        .click();
      expect(onOpenTurnDiff).toHaveBeenLastCalledWith(TURN_ID, VISIBLE_FILE_PATHS[1]);
      expect(onOpenTurnDiff).toHaveBeenCalledTimes(2);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("undoes the turn's files from the card header", async () => {
    const onUndoTurnFiles = vi.fn();
    const host = createTimelineHost();
    const screen = await render(
      <ChangedFilesTimeline checkpointTurnCount={4} onUndoTurnFiles={onUndoTurnFiles} />,
      { container: host },
    );

    try {
      await page.getByRole("button", { name: "Undo" }).click();
      expect(onUndoTurnFiles).toHaveBeenCalledExactlyOnceWith([4]);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("hides Undo when the turn has no checkpoint to restore", async () => {
    const host = createTimelineHost();
    const screen = await render(<ChangedFilesTimeline onUndoTurnFiles={vi.fn()} />, {
      container: host,
    });

    try {
      await expect.poll(() => editedFileRows().length).toBe(VISIBLE_FILE_PATHS.length);
      expect(document.body.textContent ?? "").not.toContain("Undo");
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("shows a Chinese path as its folder and file name and reviews the full path", async () => {
    const chinesePath = "文档/设计稿/说明.md";
    const onOpenTurnDiff = vi.fn();
    const host = createTimelineHost(360);
    const screen = await render(
      <ChangedFilesTimeline filePaths={[chinesePath]} onOpenTurnDiff={onOpenTurnDiff} />,
      { container: host },
    );

    try {
      const row = page.getByRole("button", { name: `Review changes to ${chinesePath}` });
      const labels = [...row.element().querySelectorAll("span span")].map(
        (span) => span.textContent,
      );
      expect(labels).toEqual(["文档/设计稿/", "说明.md"]);
      await row.click();
      expect(onOpenTurnDiff).toHaveBeenCalledExactlyOnceWith(TURN_ID, chinesePath);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });
});
