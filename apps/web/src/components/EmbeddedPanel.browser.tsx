import "../index.css";

import { ApprovalRequestId, EventId, MessageId, TurnId } from "@synara/contracts";
import { page, userEvent } from "vitest/browser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LATTICE_AGENT_PANEL_VISIBILITY,
  LATTICE_SETTINGS_SECTION_SET,
  SYNARA_OPEN_REVIEW,
  SYNARA_SETTINGS_SECTION_READY,
} from "../embedMode";
import { useStore } from "../store";
import {
  ALPHA_PROJECT_ID,
  ALPHA_THREAD_ID,
  buildSnapshot,
  COMPOSER_SELECTOR,
  dropPanelConnections,
  type EmbeddedPanel,
  mountEmbeddedPanel,
  NOW_ISO,
  panelServer,
  recordHostMessages,
  resetEmbeddedPanel,
  sendFromHost,
  startPanelServer,
  stopPanelServer,
  thread,
  withSettledTurn,
} from "../test/embeddedPanelHarness";
// Importing ChatView here compiles its graph while the file loads, where no hook deadline runs.
import "./ChatView";

const TURN_ID = TurnId.makeUnsafe("turn-edits");
const WAIT = { timeout: 10_000, interval: 16 };

vi.setConfig({ hookTimeout: 150_000 });

beforeAll(() => startPanelServer("/_chat/$threadId", "/_chat/settings"));
afterAll(stopPanelServer);
beforeEach(() => resetEmbeddedPanel());
afterEach(async () => {
  vi.restoreAllMocks();
  await page.viewport(1280, 720);
});

function fileRows(panel: EmbeddedPanel): HTMLElement[] {
  return [...panel.host.querySelectorAll<HTMLElement>('[data-edited-file-row="true"]')];
}

describe("changed files in the embedded panel", () => {
  const FILES = [
    "sections/experiments/ablation-studies/attention-kernel-ablation-results.tex",
    "sections/introduction.tex",
    "图表/结果对比.tex",
    "references.bib",
    "main.tex",
  ];

  it.each(["light", "dark"] as const)(
    "shows three of five files, fits all five once expanded and hands each to the host (%s)",
    async (theme) => {
      await page.viewport(360, 800);
      await resetEmbeddedPanel(theme);
      panelServer.snapshot = buildSnapshot([
        withSettledTurn(
          thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Tighten the experiments section"),
          TURN_ID,
          "Updated five files.",
          FILES,
        ),
      ]);
      const messages = recordHostMessages(SYNARA_OPEN_REVIEW);
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
      try {
        await vi.waitFor(() => expect(fileRows(panel)).toHaveLength(3), WAIT);
        expect(document.documentElement.classList.contains("dark")).toBe(theme === "dark");

        await page.getByRole("button", { name: "Show 2 more files" }).click();
        await vi.waitFor(() => expect(fileRows(panel)).toHaveLength(5), WAIT);
        const composer = panel.host.querySelector(COMPOSER_SELECTOR)!;
        for (const [index, path] of FILES.entries()) {
          const row = page.getByRole("button", { name: `Review changes to ${path}` });
          const element = row.element() as HTMLElement;
          element.scrollIntoView({ block: "nearest" });
          const rect = element.getBoundingClientRect();
          expect(rect.left, path).toBeGreaterThanOrEqual(0);
          expect(rect.right, path).toBeLessThanOrEqual(window.innerWidth);
          expect(rect.bottom, path).toBeLessThanOrEqual(composer.getBoundingClientRect().top);
          expect(element.scrollWidth, path).toBeLessThanOrEqual(element.clientWidth);
          await row.click();
          expect(messages, path).toHaveLength(index + 1);
          expect(messages.at(-1)).toEqual({
            type: SYNARA_OPEN_REVIEW,
            threadId: ALPHA_THREAD_ID,
            turnId: TURN_ID,
            filePath: path,
          });
        }

        await page.getByRole("button", { name: "View changes", exact: true }).click();
        expect(messages.at(-1)).toEqual({
          type: SYNARA_OPEN_REVIEW,
          threadId: ALPHA_THREAD_ID,
          turnId: TURN_ID,
        });
      } finally {
        await panel.cleanup();
      }
    },
  );
});

describe("settings in the embedding host", () => {
  // The pages Lattice's Settings tabs ask for, by the heading each shows here.
  const HOST_PAGES = [
    ["providers", "Agent providers"],
    ["skills", "Agent skills"],
    ["integrations", "MCP connections"],
    ["usage", "Usage & limits"],
    ["archived", "Archive"],
  ] as const;

  const heading = (panel: EmbeddedPanel) => panel.host.querySelector("h1")?.textContent;

  it("opens the Worktrees page from its old link and ignores a request for Storage", async () => {
    const messages = recordHostMessages(SYNARA_SETTINGS_SECTION_READY);
    const panel = await mountEmbeddedPanel("/settings?section=worktrees");
    try {
      await vi.waitFor(() => expect(heading(panel)).toBe("Worktrees"), WAIT);
      sendFromHost({ type: LATTICE_SETTINGS_SECTION_SET, section: "storage", request: 1 });
      sendFromHost({ type: LATTICE_SETTINGS_SECTION_SET, section: "worktrees", request: 2 });
      await vi.waitFor(() => expect(messages.map((message) => message.request)).toContain(2), WAIT);
      expect(messages.map((message) => message.request)).not.toContain(1);
      expect(heading(panel)).toBe("Worktrees");
    } finally {
      await panel.cleanup();
    }
  });

  it("shows each page the host asks for with no way to the pairing or desktop pages", async () => {
    const messages = recordHostMessages(SYNARA_SETTINGS_SECTION_READY);
    const panel = await mountEmbeddedPanel("/settings?section=providers");
    try {
      for (const [index, [section, title]] of HOST_PAGES.entries()) {
        sendFromHost({ type: LATTICE_SETTINGS_SECTION_SET, section, request: index + 1 });
        await vi.waitFor(() => {
          expect(messages.at(-1)).toMatchObject({ section, request: index + 1 });
          expect(heading(panel)).toBe(title);
        }, WAIT);
        const names = [...panel.host.querySelectorAll<HTMLElement>("a, button, input")].map(
          (control) => control.getAttribute("aria-label") ?? control.textContent?.trim(),
        );
        for (const name of ["Search settings", "Devices", "Advanced", "About", "Storage"]) {
          expect(names, section).not.toContain(name);
        }
      }
    } finally {
      await panel.cleanup();
    }
  });
});

describe("an approval waiting in the embedded panel", () => {
  const REQUEST_ID = ApprovalRequestId.makeUnsafe("approval-waiting");

  function snapshotAwaitingApproval(snapshotSequence: number, title: string) {
    const base = thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, title);
    return {
      ...buildSnapshot([
        {
          ...base,
          hasPendingApprovals: true,
          latestTurn: {
            turnId: TURN_ID,
            state: "running" as const,
            requestedAt: NOW_ISO,
            startedAt: NOW_ISO,
            completedAt: null,
            assistantMessageId: null,
          },
          session: { ...base.session!, status: "running" as const, activeTurnId: TURN_ID },
          activities: [
            {
              id: EventId.makeUnsafe("approval-waiting-request"),
              createdAt: NOW_ISO,
              kind: "approval.requested",
              summary: "Command approval requested",
              tone: "approval" as const,
              turnId: TURN_ID,
              sequence: 1,
              payload: {
                requestId: REQUEST_ID,
                requestKind: "command",
                detail: "Command: git status",
              },
            },
          ],
          pendingInteractions: [
            {
              interactionKind: "approval" as const,
              requestId: REQUEST_ID,
              threadId: ALPHA_THREAD_ID,
              turnId: TURN_ID,
              lifecycleGeneration: null,
              status: "pending" as const,
              decision: null,
              responseCommandId: null,
              responseRequestedAt: null,
              createdAt: NOW_ISO,
              resolvedAt: null,
            },
          ],
        },
      ]),
      snapshotSequence,
    };
  }

  const approve = () => page.getByRole("button", { name: /Approve once/ });

  it.each([
    { server: "the same server", instanceId: "browser-test-server", snapshotSequence: 5 },
    { server: "a server restored at the same point", instanceId: "restored", snapshotSequence: 5 },
    { server: "a server restored further on", instanceId: "restored", snapshotSequence: 9 },
  ])(
    "stays answerable after the panel closes and reconnects to $server",
    async ({ instanceId, snapshotSequence }) => {
      panelServer.snapshot = snapshotAwaitingApproval(5, "Check the repository");
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
      try {
        await expect.element(approve(), WAIT).toBeVisible();
        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: true });

        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: false });
        Object.assign(panelServer, {
          instanceId,
          snapshot: snapshotAwaitingApproval(snapshotSequence, "Check the repository again"),
          holdShellSnapshot: true,
          threadSubscriptions: 0,
        });
        dropPanelConnections();
        // The conversation's detail lands before the sidebar snapshot that replaces the old server's.
        await vi.waitFor(() => expect(panelServer.threadSubscriptions).toBeGreaterThan(0), WAIT);
        panelServer.sendShellSnapshot();
        await vi.waitFor(
          () =>
            expect(useStore.getState().sidebarThreadSummaryById[ALPHA_THREAD_ID]?.title).toBe(
              "Check the repository again",
            ),
          WAIT,
        );
        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: true });

        // The page rereads a running conversation about every 4.5 s, which would hide a lost approval.
        await approve().click({ timeout: 3_000 });
        await vi.waitFor(() => expect(panelServer.commands).toHaveLength(1), WAIT);
        expect(panelServer.commands[0]).toMatchObject({
          type: "thread.approval.respond",
          threadId: ALPHA_THREAD_ID,
          requestId: REQUEST_ID,
          decision: "accept",
        });
      } finally {
        await panel.cleanup();
      }
    },
  );
});

describe("reading back through a conversation in the embedded panel", () => {
  function snapshotWithMessages(snapshotSequence: number, title: string, count: number) {
    const base = thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, title);
    const prompt = base.messages[0]!;
    return {
      ...buildSnapshot([
        {
          ...base,
          messages: Array.from({ length: count }, (_, index) => ({
            ...prompt,
            id: MessageId.makeUnsafe(`message-${index}`),
            role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
            text: `Message ${index}. ${"The ablation keeps every kernel but the last. ".repeat(4)}`,
          })),
        },
      ]),
      snapshotSequence,
    };
  }

  // A new server is a new instance even after a plain restart, whose journal goes on where it stopped.
  it.each([
    { point: "at the same point", snapshotSequence: 5 },
    { point: "further on", snapshotSequence: 9 },
  ])("keeps the text and the place when the server restarts $point", async (restarted) => {
    await page.viewport(420, 800);
    panelServer.snapshot = snapshotWithMessages(5, "Explain the ablation", 20);
    const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
    try {
      const message = (index: number) =>
        panel.host.querySelector<HTMLElement>(`[data-message-id="message-${index}"]`);
      const placeOf = (index: number) => message(index)?.getBoundingClientRect().top ?? Number.NaN;
      await vi.waitFor(() => expect(message(19)).not.toBeNull(), WAIT);
      const transcript = panel.host.querySelector<HTMLElement>(
        '[data-chat-scroll-container="true"]',
      )!;
      await vi.waitFor(async () => {
        await userEvent.wheel(transcript, { delta: { y: -300 } });
        expect(placeOf(10)).toBeGreaterThan(transcript.getBoundingClientRect().top);
      }, WAIT);
      // Longer than the timeline's delayed scrolls to the end.
      const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
      await settle();
      const place = placeOf(10);
      expect(place).toBeLessThan(transcript.getBoundingClientRect().bottom);

      Object.assign(panelServer, {
        instanceId: "restarted",
        snapshot: snapshotWithMessages(
          restarted.snapshotSequence,
          "Explain the ablation again",
          22,
        ),
        holdThreadDetail: true,
      });
      dropPanelConnections();
      await vi.waitFor(
        () =>
          expect(useStore.getState().sidebarThreadSummaryById[ALPHA_THREAD_ID]?.title).toBe(
            "Explain the ablation again",
          ),
        WAIT,
      );
      await settle();
      expect(placeOf(10), "before the conversation is read again").toBeCloseTo(place, 0);

      panelServer.sendThreadDetail();
      await vi.waitFor(
        () =>
          expect(useStore.getState().messageIdsByThreadId?.[ALPHA_THREAD_ID]).toContain(
            "message-21",
          ),
        WAIT,
      );
      await settle();
      expect(placeOf(10), "after the conversation is read again").toBeCloseTo(place, 0);
    } finally {
      await panel.cleanup();
    }
  });
});
