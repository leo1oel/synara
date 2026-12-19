// Intent (lattice-writer/lattice#1899, part C): "Refresh from Antigravity" appends to a chat
// the turns its agy conversation gained in the agy CLI, after what the chat shows; a second
// refresh adds nothing, and a running turn makes it refuse.

import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationMessage,
  type OrchestrationThread,
  ProjectId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { acpReplayTurns, type AcpReplayMessage } from "../provider/acp/AcpConversationReplay";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ServerSettingsShape } from "../serverSettings";
import { makeRefreshThreadFromProviderHandler } from "./refreshThreadFromProviderRoute";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";

const threadId = ThreadId.makeUnsafe("thread-agy");
const projectId = ProjectId.makeUnsafe("project-paper");
const conversationId = "0b6f7d1e-5f0c-4a43-9d1b-7c2e9a4d1f00";
const workspaceRoot = "/papers/draft";
const createdAt = "2026-12-18T17:00:00.000Z";
const shownAt = "2026-12-18T17:05:00.000Z";
const refreshedAt = Date.parse("2026-12-18T18:00:00.000Z");

function message(role: "user" | "assistant", text: string, index: number): OrchestrationMessage {
  return {
    id: MessageId.makeUnsafe(`message-${index}`),
    role,
    text,
    turnId: TurnId.makeUnsafe(`turn-${Math.floor(index / 2)}`),
    streaming: false,
    source: "native",
    createdAt: shownAt,
    updatedAt: shownAt,
  };
}

function makeThread(messages: ReadonlyArray<OrchestrationMessage>): OrchestrationThread {
  return {
    id: threadId,
    projectId,
    title: "Abstract edits",
    modelSelection: { provider: "antigravity", model: "gemini-4-neon-high" },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
    workingDirectory: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: false,
    parentThreadId: null,
    creationSource: null,
    sourceThreadId: null,
    sourceTurnId: null,
    gatewayOperationId: null,
    gatewayOperationIndex: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    lastKnownPr: null,
    latestTurn: null,
    createdAt,
    updatedAt: shownAt,
    archivedAt: null,
    settledAt: null,
    deletedAt: null,
    handoff: null,
    messages: [...messages],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
  };
}

const conversation: ReadonlyArray<AcpReplayMessage> = [
  { role: "user", text: "Tighten the abstract to 150 words." },
  {
    role: "assistant",
    text: "The abstract is 148 words now; the three contributions kept their order.",
  },
  { role: "user", text: "Make the title shorter too." },
  { role: "assistant", text: "The title has seven words now." },
];

function makeHarness(initialThread: OrchestrationThread) {
  let thread = initialThread;
  const calls: string[] = [];
  const dispatched: OrchestrationCommand[] = [];
  const reads: unknown[] = [];
  const handler = makeRefreshThreadFromProviderHandler({
    now: () => refreshedAt,
    orchestrationEngine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          calls.push("dispatch");
          dispatched.push(command);
          if (command.type === "thread.messages.import") {
            thread = makeThread([
              ...thread.messages,
              ...command.messages.map(
                (imported): OrchestrationMessage => ({
                  id: imported.messageId,
                  role: imported.role,
                  text: imported.text,
                  turnId: null,
                  streaming: false,
                  source: "native",
                  createdAt: imported.createdAt,
                  updatedAt: imported.updatedAt,
                }),
              ),
            ]);
          }
          return { sequence: dispatched.length };
        }),
    } as unknown as OrchestrationEngineShape,
    projectionSnapshotQuery: {
      getThreadDetailWithoutActivitiesById: () => Effect.sync(() => Option.some(thread)),
      getProjectShellById: () =>
        Effect.succeed(Option.some({ id: projectId, kind: "project", workspaceRoot })),
    } as unknown as ProjectionSnapshotQueryShape,
    providerAdapterRegistry: {
      getByProvider: () =>
        Effect.succeed({
          readExternalThread: (input: unknown) =>
            Effect.sync(() => {
              calls.push("read");
              reads.push(input);
              return { threadId, turns: acpReplayTurns(conversation) };
            }),
        }),
    } as unknown as ProviderAdapterRegistryShape,
    providerService: {
      stopRuntimeSession: (input: unknown) =>
        Effect.sync(() => {
          calls.push(`stop ${JSON.stringify(input)}`);
        }),
    } as unknown as ProviderServiceShape,
    repository: {
      findNativeBinding: () =>
        Effect.succeed({
          provider: "antigravity",
          providerInstanceId: "antigravity",
          cursor: JSON.stringify(conversationId),
        }),
    },
    serverSettings: {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    } as unknown as ServerSettingsShape,
  });
  return { handler, calls, dispatched, reads, thread: () => thread };
}

describe("refreshThreadFromProvider", () => {
  it("appends the CLI turns after the chat's messages, then finds nothing more", async () => {
    const harness = makeHarness(
      makeThread([
        message("user", "Tighten the abstract to 150 words.", 0),
        message(
          "assistant",
          "The abstract is 148 words now; the three contributions kept their order.",
          1,
        ),
      ]),
    );

    const first = await Effect.runPromise(harness.handler({ threadId }));

    expect(first).toEqual({ status: "updated", addedMessageCount: 2 });
    // The idle agy stops before the read, so the next turn reopens what the CLI saved.
    expect(harness.calls).toEqual([
      `stop ${JSON.stringify({ threadId, onlyIfNoActiveTurn: true })}`,
      "read",
      "dispatch",
    ]);
    expect(harness.reads[0]).toMatchObject({
      externalThreadId: conversationId,
      cwd: workspaceRoot,
    });
    expect(harness.thread().messages.map(({ role, text }) => ({ role, text }))).toEqual(
      conversation,
    );
    const added = harness.thread().messages.slice(2);
    expect(added.map((entry) => entry.createdAt)).toEqual([
      "2026-12-18T18:00:00.000Z",
      "2026-12-18T18:00:00.001Z",
    ]);

    const second = await Effect.runPromise(harness.handler({ threadId }));

    expect(second).toEqual({ status: "up-to-date", addedMessageCount: 0 });
    expect(harness.dispatched).toHaveLength(1);
  });

  it("refuses while a turn runs, without stopping or reading agy", async () => {
    const harness = makeHarness({
      ...makeThread([message("user", "Tighten the abstract to 150 words.", 0)]),
      session: {
        threadId,
        status: "running",
        providerName: "antigravity",
        runtimeMode: "full-access",
        activeTurnId: TurnId.makeUnsafe("turn-1"),
        lastError: null,
        updatedAt: shownAt,
      },
    });

    const failure = await Effect.runPromise(Effect.flip(harness.handler({ threadId })));

    expect(failure).toMatchObject({
      message: "Wait for the current turn to finish, then refresh.",
    });
    expect(harness.calls).toEqual([]);
  });
});
