// Lattice binds each embedded Synara frame to one workspace project, but every
// frame's store holds every project's threads, so a toast, a task card or a
// fork link can send the frame to another project's thread. The thread route
// must leave such a thread every time, not only the first time in a document,
// and must never leave the panel empty.
import "../index.css";

import { EventId, ThreadId, TurnId } from "@synara/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useComposerDraftStore } from "../composerDraftStore";
import { getRouter } from "../router";
import {
  ALPHA_PROJECT_ID,
  ALPHA_THREAD_ID,
  BETA_THREAD_1,
  BETA_THREAD_2,
  buildSnapshot,
  COMPOSER_SELECTOR,
  type EmbeddedPanel,
  mountEmbeddedPanel,
  NOW_ISO,
  panelServer,
  resetEmbeddedPanel,
  startPanelServer,
  stopPanelServer,
  thread,
  withSettledTurn,
} from "../test/embeddedPanelHarness";
// A cold React Compiler pass over ChatView's graph takes 95-148 s on a hosted runner
// (.github/CI.md), about this file's whole 150 s hook deadline. Importing it here compiles it
// while the file loads, where no hook or test deadline runs.
import "./ChatView";

const OLDER_ALPHA_THREAD_ID = ThreadId.makeUnsafe("thread-alpha-0");
const FOREIGN_FALLBACK_TEXT = "This conversation belongs to another project.";

function routeThreadId(router: ReturnType<typeof getRouter>): ThreadId {
  return ThreadId.makeUnsafe(router.state.location.pathname.slice(1));
}

function panelText(host: HTMLElement): string {
  return host.innerText.trim();
}

async function expectComposerOnOwnThread(panel: EmbeddedPanel, expectedThreadId?: ThreadId) {
  await vi.waitFor(
    () => {
      const current = routeThreadId(panel.router);
      expect(current, "the frame stayed on another project's thread").not.toMatch(/^thread-beta/);
      if (expectedThreadId) expect(current).toBe(expectedThreadId);
      expect(panel.host.querySelector(COMPOSER_SELECTOR), "the panel has no composer").not.toBe(
        null,
      );
    },
    { timeout: 20_000, interval: 16 },
  );
  // The shipped bug left the panel empty for good: still rendered a moment later.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(panel.host.querySelector(COMPOSER_SELECTOR)).not.toBe(null);
  expect(panelText(panel.host).length).toBeGreaterThan(0);
}

// The Open action of a toast or task card: an in-frame `/$threadId` navigation.
async function openThread(panel: EmbeddedPanel, threadId: ThreadId) {
  await panel.router.navigate({
    to: "/$threadId",
    params: { threadId },
    search: (previous: Record<string, unknown>) => ({ ...previous, splitViewId: undefined }),
  });
}

vi.setConfig({ hookTimeout: 150_000 });

describe("embedded thread route on another project's thread", () => {
  beforeAll(() => startPanelServer("/_chat/$threadId"));
  afterAll(stopPanelServer);
  beforeEach(() => resetEmbeddedPanel());

  const orders: Array<{ name: string; visits: ThreadId[] }> = [
    {
      name: "two different foreign threads",
      visits: [BETA_THREAD_1, BETA_THREAD_2, BETA_THREAD_1],
    },
    {
      name: "the same foreign thread twice",
      visits: [BETA_THREAD_1, BETA_THREAD_1, BETA_THREAD_1],
    },
  ];

  for (const order of orders) {
    it(`returns to the frame's own conversation every time (${order.name})`, async () => {
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
      try {
        await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
        for (const visit of order.visits) {
          await openThread(panel, visit);
          await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
        }
        // Leaving never minted an empty thread for Lattice to persist over the conversation.
        expect(useComposerDraftStore.getState().draftThreadsByThreadId).toEqual({});
      } finally {
        await panel.cleanup();
      }
    });
  }

  it("opens the project's most recent thread when the frame starts on a foreign thread", async () => {
    panelServer.snapshot = buildSnapshot([
      thread(OLDER_ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Older alpha", "2026-03-01T12:00:00.000Z"),
      thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Alpha conversation", "2026-03-04T12:00:00.000Z"),
    ]);
    const panel = await mountEmbeddedPanel(`/${BETA_THREAD_1}`);
    try {
      await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
      await openThread(panel, BETA_THREAD_2);
      await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
    } finally {
      await panel.cleanup();
    }
  });

  it("reuses one chat draft when the frame's project has no thread yet", async () => {
    panelServer.snapshot = buildSnapshot([]);
    const panel = await mountEmbeddedPanel(`/${BETA_THREAD_1}`);
    try {
      await expectComposerOnOwnThread(panel);
      const draftThreadId = routeThreadId(panel.router);
      expect(useComposerDraftStore.getState().draftThreadsByThreadId[draftThreadId]).toMatchObject({
        projectId: ALPHA_PROJECT_ID,
      });
      await openThread(panel, BETA_THREAD_2);
      await expectComposerOnOwnThread(panel);
      expect(routeThreadId(panel.router)).toBe(draftThreadId);
      expect(Object.keys(useComposerDraftStore.getState().draftThreadsByThreadId)).toEqual([
        draftThreadId,
      ]);
    } finally {
      await panel.cleanup();
    }
  });

  it.each([
    { name: "plain", strict: false },
    { name: "StrictMode, as main.tsx mounts it", strict: true },
  ])(
    "shows a way back instead of an empty panel when leaving is blocked ($name)",
    async ({ strict }) => {
      const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`, { strict });
      let unblock: (() => void) | null = null;
      try {
        await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
        // A route blocker (an unsaved editor whose save failed) refuses to leave the thread.
        unblock = panel.router.history.block({
          // True blocks the navigation.
          blockerFn: ({ currentLocation }) => currentLocation.pathname.startsWith("/thread-beta"),
        });
        await openThread(panel, BETA_THREAD_1);
        await vi.waitFor(
          () => {
            expect(routeThreadId(panel.router)).toBe(BETA_THREAD_1);
            expect(panelText(panel.host)).toContain(FOREIGN_FALLBACK_TEXT);
          },
          { timeout: 20_000, interval: 16 },
        );
        unblock?.();
        const back = Array.from(panel.host.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === "Back",
        );
        expect(back, "the fallback has no Back button").toBeDefined();
        back!.click();
        await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
      } finally {
        unblock?.();
        await panel.cleanup();
      }
    },
  );

  // create_task can target another project; the card's Open must not take the frame there.
  it("refuses to open another project's task from the transcript", async () => {
    const turnId = TurnId.makeUnsafe("turn-create-task");
    panelServer.snapshot = buildSnapshot([
      {
        // The card shows under the settled turn's answer.
        ...withSettledTurn(
          thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Alpha conversation"),
          turnId,
          "Created the task in Beta.",
        ),
        activities: [
          {
            id: EventId.makeUnsafe("activity-create-beta-task"),
            tone: "info",
            kind: "synara.threads.created",
            summary: "Task created",
            payload: {
              operationId: "create:beta",
              threads: [
                {
                  threadId: BETA_THREAD_1,
                  title: "Beta task",
                  provider: "codex",
                  model: "gpt-5",
                  environment: "local",
                },
              ],
            },
            turnId,
            createdAt: NOW_ISO,
          },
        ],
      },
    ]);
    const panel = await mountEmbeddedPanel(`/${ALPHA_THREAD_ID}`);
    const visited: string[] = [];
    // Every history entry, including one the route replaces at once when it leaves a thread.
    const unsubscribe = panel.router.history.subscribe(({ location }) => {
      visited.push(location.pathname);
    });
    try {
      await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
      const open = await vi.waitFor(
        () => {
          const button = panel.host.querySelector<HTMLButtonElement>(
            '[data-synara-thread-creation-card="true"] button',
          );
          expect(button, "the task card did not render").not.toBe(null);
          return button!;
        },
        { timeout: 20_000, interval: 16 },
      );
      open.click();
      await expectComposerOnOwnThread(panel, ALPHA_THREAD_ID);
      expect(visited.filter((pathname) => pathname.startsWith("/thread-beta"))).toEqual([]);
    } finally {
      unsubscribe();
      await panel.cleanup();
    }
  });
});
