import "../../index.css";

import { MessageId } from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import type { TimelineEntry } from "../../session-logic";
import { MessagesTimeline } from "./MessagesTimeline";

const AT = "2026-03-17T19:12:28.000Z";

const ENTRIES: TimelineEntry[] = [
  ...["bun run lint", "bun run typecheck"].map((command, index) => ({
    id: `entry-command-${index}`,
    kind: "work" as const,
    createdAt: AT,
    entry: {
      id: `command-${index}`,
      createdAt: AT,
      label: "Ran command",
      tone: "tool" as const,
      itemType: "command_execution" as const,
      toolStatus: "completed" as const,
      command,
    },
  })),
  {
    id: "entry-reply",
    kind: "message",
    createdAt: AT,
    message: {
      id: MessageId.makeUnsafe("reply"),
      role: "assistant",
      text: "Both checks pass.\n\n| Check | Seconds |\n| --- | ---: |\n| lint | 8 |\n\n```bash\nbun run lint\n```",
      createdAt: AT,
      streaming: false,
    },
  },
];

function textMetrics(element: Element | null | undefined): [string, string] | null {
  if (!element) return null;
  const style = getComputedStyle(element);
  return [style.fontSize, style.lineHeight];
}

async function renderTimeline() {
  return render(
    <div style={{ display: "flex", flexDirection: "column", width: 420, height: 600 }}>
      <MessagesTimeline
        hasMessages
        isWorking={false}
        activeTurnInProgress
        activeTurnStartedAt={AT}
        timelineEntries={ENTRIES}
        turnDiffSummaryByAssistantMessageId={new Map()}
        nowIso={AT}
        expandedWorkGroups={{}}
        onToggleWorkGroup={() => {}}
        onOpenTurnDiff={() => {}}
        revertTurnCountByUserMessageId={new Map()}
        onRevertUserMessage={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
      />
    </div>,
  );
}

function transcriptMetrics() {
  const reply = document.querySelector("[data-assistant-message-id='reply'] .chat-markdown");
  const summary = [...document.querySelectorAll("button[aria-expanded]")].find((button) =>
    button.textContent?.includes("2 commands"),
  );
  return {
    reply: textMetrics(reply?.querySelector("p")),
    tableCell: textMetrics(reply?.querySelector("td")),
    codeBlock: textMetrics(reply?.querySelector("pre")),
    toolSummary: textMetrics(summary),
  };
}

afterEach(() => {
  sessionStorage.removeItem("synara.poc.embed-mode");
});

// Intent: only Lattice's panel gets the two-step type scale; code, tables and Synara keep theirs.
describe("MessagesTimeline type scale", () => {
  it("separates replies from tool summaries inside Lattice, leaving code and tables", async () => {
    sessionStorage.setItem(
      "synara.poc.embed-mode",
      JSON.stringify({ workspaceRoot: "/repo/project" }),
    );
    await renderTimeline();

    await expect.poll(transcriptMetrics).toEqual({
      reply: ["14px", "24px"],
      tableCell: ["13px", "21.125px"],
      codeBlock: ["13px", "21.125px"],
      toolSummary: ["12px", "18px"],
    });
  });

  it("keeps Synara's own type scale outside Lattice", async () => {
    await renderTimeline();

    await expect.poll(transcriptMetrics).toEqual({
      reply: ["13px", "21.125px"],
      tableCell: ["13px", "21.125px"],
      codeBlock: ["13px", "21.125px"],
      toolSummary: ["13px", "20px"],
    });
  });
});
