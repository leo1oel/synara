import assert from "node:assert/strict";
import path from "node:path";
import {
  DEFAULT_SERVER_SETTINGS,
  type OrchestrationThread,
  ProjectId,
  type ProviderInstanceId,
  ThreadId,
} from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect, FileSystem, Option, Path } from "effect";

import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ServerSettingsShape } from "../serverSettings";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";
import {
  makeImportThreadHandler,
  resolveImportedThreadProviderOptionsForSettings,
} from "./importThreadRoute";

// A UUID, as ClaudeAdapter accepts only UUID session ids as a resume target.
const CLAUDE_SESSION_ID = vi.hoisted(() => "0b6a4d6e-3f7c-4e57-9d3e-6f1a2c8b9e10");

vi.mock("../provider/claudeSessionStore.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../provider/claudeSessionStore.ts")>()),
  readClaudeSessionInfoInEnvironment: vi.fn(async () => ({ sessionId: CLAUDE_SESSION_ID })),
  readClaudeSessionMessagesInEnvironment: vi.fn(async () => [
    {
      type: "user",
      uuid: "m1",
      session_id: CLAUDE_SESSION_ID,
      parent_tool_use_id: null,
      message: { role: "user", content: "hello from claude" },
    },
  ]),
}));

const threadId = ThreadId.makeUnsafe("thread-import");
const projectId = ProjectId.makeUnsafe("project-import");
const importedAt = "2026-08-09T12:00:00.000Z";

function makeCodexThread(): OrchestrationThread {
  return {
    id: threadId,
    projectId,
    title: "Imported thread",
    modelSelection: { provider: "codex", model: "gpt-5.5" },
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
    createdAt: importedAt,
    updatedAt: importedAt,
    archivedAt: null,
    settledAt: null,
    deletedAt: null,
    handoff: null,
    messages: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
  };
}

it.effect.each(["codex", "claudeAgent"] as const)(
  "refuses %s imports that did not ask to continue in place",
  (provider) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const thread = {
        ...makeCodexThread(),
        modelSelection:
          provider === "codex"
            ? ({ provider: "codex", model: "gpt-5.5" } as const)
            : ({ provider: "claudeAgent", model: "claude-sonnet-5" } as const),
      };
      const startSession = vi.fn(() => Effect.die("the original must not be resumed"));
      const dispatch = vi.fn(() => Effect.die("a refused import must not dispatch"));

      const handler = makeImportThreadHandler({
        fileSystem,
        path,
        platform: process.platform,
        orchestrationEngine: { dispatch } as unknown as OrchestrationEngineShape,
        projectionSnapshotQuery: {
          getThreadDetailById: () => Effect.succeed(Option.some(thread)),
          getProjectShellById: () => Effect.succeed(Option.none()),
        } as unknown as ProjectionSnapshotQueryShape,
        providerAdapterRegistry: {
          getByProvider: () => Effect.die("no provider adapter is read"),
        } as unknown as ProviderAdapterRegistryShape,
        providerService: { startSession } as unknown as ProviderServiceShape,
        serverConfig: { homeDir: "/home/tester", stateDir: "/home/tester/.state" },
        serverSettings: {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        } as unknown as ServerSettingsShape,
      });

      const failure = yield* Effect.flip(
        handler({ threadId, externalId: "019fbe83-572e-7092-a84e-5ba7285ca2c5" }),
      );

      assert.match(failure.message, /imported through project import/);
      assert.equal(startSession.mock.calls.length, 0);
      assert.equal(dispatch.mock.calls.length, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
);

// Lattice's folder-session list opens a session of the other editor and keeps it bound to the
// original (folderSessionsRoute.ts passes continueInPlace).
it.effect("resumes a Codex session in place when asked to continue in place", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const externalId = "019fbe83-572e-7092-a84e-5ba7285ca2c5";
    const startSession = vi.fn((_threadId: ThreadId, _input: unknown) =>
      Effect.succeed({
        provider: "codex",
        status: "ready",
        updatedAt: importedAt,
      } as never),
    );
    const dispatch = vi.fn((_command: unknown) => Effect.succeed({ sequence: 1 } as never));
    const handler = makeImportThreadHandler({
      fileSystem,
      path,
      platform: process.platform,
      orchestrationEngine: { dispatch } as unknown as OrchestrationEngineShape,
      projectionSnapshotQuery: {
        getThreadDetailById: () => Effect.succeed(Option.some(makeCodexThread())),
        getProjectShellById: () => Effect.succeed(Option.none()),
      } as unknown as ProjectionSnapshotQueryShape,
      providerAdapterRegistry: {
        getByProvider: () =>
          Effect.succeed({
            readThread: () =>
              Effect.succeed({
                threadId: externalId,
                turns: [
                  {
                    id: "turn-1",
                    items: [
                      {
                        type: "userMessage",
                        content: [{ type: "text", text: "hello from codex" }],
                      },
                    ],
                  },
                ],
              }),
          }),
      } as unknown as ProviderAdapterRegistryShape,
      providerService: { startSession } as unknown as ProviderServiceShape,
      serverConfig: { homeDir: "/home/tester", stateDir: "/home/tester/.state" },
      serverSettings: {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettingsShape,
    });

    const result = yield* handler({ threadId, externalId }, { continueInPlace: true });

    assert.equal(result.threadId, threadId);
    assert.equal(startSession.mock.calls.length, 1);
    const started = startSession.mock.calls[0]?.[1] as Record<string, unknown>;
    assert.deepEqual(started.resumeCursor, { threadId: externalId });
    assert.equal("forkSourceResumeCursor" in started, false);
    const dispatched = dispatch.mock.calls.map((call) => (call[0] as { type: string }).type);
    assert.equal(dispatched.at(-1), "thread.session.set");
    assert.equal(dispatched.includes("thread.messages.import"), true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("resumes a Claude Code session in place when asked to continue in place", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const externalId = CLAUDE_SESSION_ID;
    const startSession = vi.fn((_threadId: ThreadId, _input: unknown) =>
      Effect.succeed({ provider: "claudeAgent", status: "ready", updatedAt: importedAt } as never),
    );
    const dispatch = vi.fn((_command: unknown) => Effect.succeed({ sequence: 1 } as never));
    const handler = makeImportThreadHandler({
      fileSystem,
      path,
      platform: process.platform,
      orchestrationEngine: { dispatch } as unknown as OrchestrationEngineShape,
      projectionSnapshotQuery: {
        getThreadDetailById: () =>
          Effect.succeed(
            Option.some({
              ...makeCodexThread(),
              modelSelection: { provider: "claudeAgent", model: "claude-sonnet-5" },
            } as OrchestrationThread),
          ),
        getProjectShellById: () => Effect.succeed(Option.none()),
      } as unknown as ProjectionSnapshotQueryShape,
      providerAdapterRegistry: {
        getByProvider: () => Effect.die("Claude history is read from its session store"),
      } as unknown as ProviderAdapterRegistryShape,
      providerService: { startSession } as unknown as ProviderServiceShape,
      serverConfig: { homeDir: "/home/tester", stateDir: "/home/tester/.state" },
      serverSettings: {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettingsShape,
    });

    yield* handler({ threadId, externalId }, { continueInPlace: true });

    const started = startSession.mock.calls[0]?.[1] as Record<string, unknown>;
    assert.deepEqual(started.resumeCursor, { resume: externalId });
    const dispatched = dispatch.mock.calls.map((call) => (call[0] as { type: string }).type);
    assert.equal(dispatched.at(-1), "thread.session.set");
    assert.equal(dispatched.includes("thread.messages.import"), true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("rejects disabled provider instances before import preflight can materialize options", () => {
  assert.throws(
    () =>
      resolveImportedThreadProviderOptionsForSettings(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            opencode_disabled: {
              driver: "opencode",
              enabled: false,
              config: {
                serverUrl: "http://127.0.0.1:4096",
                serverPassword: "must-not-be-used",
              },
            },
          },
        },
        { provider: "opencode", instanceId: "opencode_disabled", model: "opencode/model" },
      ),
    /disabled for thread import/,
  );
});

it("passes the resolved OpenCode instance into external-thread preflight", async () => {
  const importThreadId = ThreadId.makeUnsafe("thread-import-opencode");
  const importProjectId = ProjectId.makeUnsafe("project-import-opencode");
  const instanceId = "opencode_work" as ProviderInstanceId;
  const workspaceRoot = "/repo/opencode";
  const externalReadInputs: Array<Record<string, unknown>> = [];
  const now = new Date().toISOString();
  const adapter = {
    readExternalThread: (input: Record<string, unknown>) => {
      externalReadInputs.push(input);
      return Effect.succeed({
        threadId: importThreadId,
        turns: [],
        cwd: workspaceRoot,
      });
    },
    readThread: () => Effect.succeed({ threadId: importThreadId, turns: [], cwd: workspaceRoot }),
  };
  const handler = makeImportThreadHandler({
    fileSystem: {} as never,
    orchestrationEngine: {
      dispatch: () => Effect.void,
    } as never,
    path: path as never,
    platform: process.platform,
    serverConfig: { homeDir: "/home/tester", stateDir: "/home/tester/.state" },
    projectionSnapshotQuery: {
      getThreadDetailById: () =>
        Effect.succeed(
          Option.some({
            id: importThreadId,
            projectId: importProjectId,
            title: "Imported thread",
            modelSelection: {
              provider: "opencode",
              instanceId,
              model: "opencode/test-model",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            envMode: "local",
            branch: null,
            worktreePath: null,
            associatedWorktreePath: null,
            associatedWorktreeBranch: null,
            associatedWorktreeRef: null,
            session: null,
          } as never),
        ),
      getProjectShellById: () =>
        Effect.succeed(
          Option.some({
            id: importProjectId,
            kind: "git",
            workspaceRoot,
          } as never),
        ),
    } as never,
    providerAdapterRegistry: {
      getByProvider: () => Effect.succeed(adapter as never),
    } as never,
    providerService: {
      startSession: () =>
        Effect.succeed({
          provider: "opencode",
          providerInstanceId: instanceId,
          status: "ready",
          runtimeMode: "full-access",
          cwd: workspaceRoot,
          threadId: importThreadId,
          createdAt: now,
          updatedAt: now,
        }),
    } as never,
    serverSettings: {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver: "opencode",
            enabled: true,
            config: {},
          },
        },
      }),
    } as never,
  });

  await Effect.runPromise(handler({ threadId: importThreadId, externalId: "external-session" }));

  assert.equal(externalReadInputs.length, 1);
  assert.equal(externalReadInputs[0]?.externalThreadId, "external-session");
  assert.equal(externalReadInputs[0]?.providerInstanceId, instanceId);
  assert.equal(externalReadInputs[0]?.cwd, workspaceRoot);
});
