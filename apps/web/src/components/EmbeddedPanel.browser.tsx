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
import { initialState } from "../storeState";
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

const infinityMounts = vi.hoisted(() => vi.fn());
vi.mock("./infinity/InfinityAnnouncement", () => ({
  InfinityAnnouncement: () => {
    infinityMounts("announcement");
    return null;
  },
}));
vi.mock("./infinity/InfinityChildPlacement", () => ({
  InfinityChildPlacement: () => {
    infinityMounts("child placement");
    return null;
  },
}));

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

function messageElement(panel: EmbeddedPanel, index: number) {
  return panel.host.querySelector<HTMLElement>(`[data-message-id="message-${index}"]`);
}

function restartServer(changes: Partial<typeof panelServer>) {
  Object.assign(panelServer, { instanceId: "restarted", threadSubscriptions: 0, ...changes });
  dropPanelConnections();
}

function sidebarTitle() {
  return useStore.getState().sidebarThreadSummaryById[ALPHA_THREAD_ID]?.title;
}

/** Longer than the timeline's delayed scrolls to the end. */
function settleScroll() {
  return new Promise((resolve) => setTimeout(resolve, 400));
}

it.each([
  { theme: "light", fill: "rgb(78, 92, 29)", ink: "rgb(250, 250, 250)" },
  { theme: "dark", fill: "rgb(233, 233, 231)", ink: "rgb(20, 20, 22)" },
] as const)(
  "paints Send, Stop and Resume with the $theme embed's primary action color",
  async ({ theme, fill, ink }) => {
    await resetEmbeddedPanel(theme);
    const settled = withSettledTurn(
      thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Tighten the experiments section"),
      TURN_ID,
      "Rewrote the opening paragraph.",
    );
    const states = [
      { name: "Send message", thread: settled },
      {
        name: "Stop generation",
        thread: {
          ...settled,
          latestTurn: { ...settled.latestTurn!, state: "running" as const, completedAt: null },
          session: { ...settled.session!, status: "running" as const, activeTurnId: TURN_ID },
        },
      },
      {
        name: "Resume task",
        thread: {
          ...settled,
          latestTurn: { ...settled.latestTurn!, state: "interrupted" as const },
          session: { ...settled.session!, status: "interrupted" as const },
        },
      },
    ];
    for (const state of states) {
      panelServer.snapshot = buildSnapshot([state.thread]);
      useStore.setState(initialState);
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
      try {
        await vi.waitFor(() => {
          const button = panel.host.querySelector(`button[aria-label="${state.name}"]`);
          expect(button).not.toBeNull();
          const style = getComputedStyle(button!);
          expect([style.backgroundColor, style.color]).toEqual([fill, ink]);
        }, WAIT);
      } finally {
        await panel.cleanup();
      }
    }
  },
);

it("mounts neither Infinity's announcement nor its child placement in the embedded panel", async () => {
  panelServer.snapshot = buildSnapshot([
    withSettledTurn(
      thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Tighten the experiments section"),
      TURN_ID,
      "Updated one file.",
      ["main.tex"],
    ),
  ]);
  const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
  try {
    await vi.waitFor(() => expect(fileRows(panel)).toHaveLength(1), WAIT);
    expect(infinityMounts).not.toHaveBeenCalled();
  } finally {
    await panel.cleanup();
  }
});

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
  const requestIdOf = (command: string) => ApprovalRequestId.makeUnsafe(`approval-${command}`);

  function snapshotAwaitingApproval(snapshotSequence: number, title: string, command: string) {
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
              id: EventId.makeUnsafe(`requested-${command}`),
              createdAt: NOW_ISO,
              kind: "approval.requested",
              summary: "Command approval requested",
              tone: "approval" as const,
              turnId: TURN_ID,
              sequence: 1,
              payload: {
                requestId: requestIdOf(command),
                requestKind: "command",
                detail: `Command: ${command}`,
              },
            },
          ],
          pendingInteractions: [
            {
              interactionKind: "approval" as const,
              requestId: requestIdOf(command),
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
    {
      server: "the same server",
      instanceId: "browser-test-server",
      snapshotSequence: 5,
      command: "git status",
    },
    {
      server: "the same server, which has moved on to another approval",
      instanceId: "browser-test-server",
      snapshotSequence: 7,
      command: "git diff",
    },
    {
      server: "a server restored at the same point",
      instanceId: "restored",
      snapshotSequence: 5,
      command: "git status",
    },
    {
      server: "a server restored further on, at another approval",
      instanceId: "restored",
      snapshotSequence: 9,
      command: "git diff",
    },
  ])(
    "stays answerable after the panel closes and reconnects to $server",
    async ({ instanceId, snapshotSequence, command }) => {
      panelServer.snapshot = snapshotAwaitingApproval(5, "Check the repository", "git status");
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
      try {
        await expect.element(approve(), WAIT).toBeVisible();
        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: true });

        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: false });
        restartServer({
          instanceId,
          snapshot: snapshotAwaitingApproval(
            snapshotSequence,
            "Check the repository again",
            command,
          ),
          holdShellSnapshot: true,
        });
        // The conversation's detail lands before the sidebar snapshot that replaces the old server's.
        await vi.waitFor(() => expect(panelServer.threadSubscriptions).toBeGreaterThan(0), WAIT);
        panelServer.sendShellSnapshot();
        await vi.waitFor(() => expect(sidebarTitle()).toBe("Check the repository again"), WAIT);
        sendFromHost({ type: LATTICE_AGENT_PANEL_VISIBILITY, visible: true });

        // The page rereads a running conversation about every 4.5 s, which would hide a lost approval.
        await expect.element(page.getByText(command).first(), { timeout: 3_000 }).toBeVisible();
        await approve().click({ timeout: 3_000 });
        await vi.waitFor(() => expect(panelServer.commands).toHaveLength(1), WAIT);
        expect(panelServer.commands[0]).toMatchObject({
          type: "thread.approval.respond",
          threadId: ALPHA_THREAD_ID,
          requestId: requestIdOf(command),
          decision: "accept",
        });
      } finally {
        await panel.cleanup();
      }
    },
  );
});

describe("an open conversation in the embedded panel", () => {
  function snapshotWithMessages(
    snapshotSequence: number,
    title: string,
    count: number,
    streamingIndex?: number,
  ) {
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
            streaming: index === streamingIndex,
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
  ])("keeps a reader's text and place when the server restarts $point", async (restarted) => {
    await page.viewport(420, 800);
    panelServer.snapshot = snapshotWithMessages(5, "Explain the ablation", 20);
    const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
    try {
      const readPlace = () => messageElement(panel, 10)?.getBoundingClientRect().top ?? Number.NaN;
      await vi.waitFor(() => expect(messageElement(panel, 19)).not.toBeNull(), WAIT);
      const transcript = panel.host.querySelector<HTMLElement>(
        '[data-chat-scroll-container="true"]',
      )!;
      await vi.waitFor(async () => {
        await userEvent.wheel(transcript, { delta: { y: -300 } });
        expect(readPlace()).toBeGreaterThan(transcript.getBoundingClientRect().top);
      }, WAIT);
      await settleScroll();
      const place = readPlace();
      expect(place).toBeLessThan(transcript.getBoundingClientRect().bottom);

      restartServer({
        snapshot: snapshotWithMessages(
          restarted.snapshotSequence,
          "Explain the ablation again",
          22,
        ),
        holdThreadDetail: true,
      });
      await vi.waitFor(() => expect(sidebarTitle()).toBe("Explain the ablation again"), WAIT);
      await settleScroll();
      expect(readPlace(), "before the conversation is read again").toBeCloseTo(place, 0);

      panelServer.sendThreadDetail();
      await vi.waitFor(
        () =>
          expect(useStore.getState().messageIdsByThreadId?.[ALPHA_THREAD_ID]).toContain(
            "message-21",
          ),
        WAIT,
      );
      await settleScroll();
      expect(readPlace(), "after the conversation is read again").toBeCloseTo(place, 0);
    } finally {
      await panel.cleanup();
    }
  });

  it("drops a half-written reply that the server restored from a backup never had", async () => {
    panelServer.snapshot = snapshotWithMessages(5, "Explain the ablation", 4, 3);
    const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
    try {
      await vi.waitFor(() => expect(messageElement(panel, 3)).not.toBeNull(), WAIT);
      restartServer({
        snapshot: snapshotWithMessages(9, "Explain the ablation again", 3),
        holdShellSnapshot: true,
      });
      // The conversation's detail lands before the sidebar snapshot that replaces the old server's.
      await vi.waitFor(() => expect(panelServer.threadSubscriptions).toBeGreaterThan(0), WAIT);
      panelServer.sendShellSnapshot();
      await vi.waitFor(() => expect(sidebarTitle()).toBe("Explain the ablation again"), WAIT);
      await vi.waitFor(() => expect(messageElement(panel, 3)).toBeNull(), {
        timeout: 3_000,
        interval: 16,
      });
      expect(messageElement(panel, 2)).not.toBeNull();
    } finally {
      await panel.cleanup();
    }
  });
});
