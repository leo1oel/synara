// FILE: mcpTransportTestHarness.ts
// Purpose: One in-memory MCP transport with real session leases, shared by the transport tests
//          (default host profile) and the Lattice host-profile boundary test.

import {
  ProjectId,
  type ProviderKind,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@synara/contracts";
import { Effect, Option } from "effect";

import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeAgentGatewayKanbanTools } from "./kanbanTools.ts";
import { makeAgentGatewaySessionRegistry } from "./Layers/AgentGatewaySessionRegistry.ts";
import type { AgentGatewayCredentialsShape } from "./Services/AgentGatewayCredentials.ts";
import { makeAgentGatewayInFlightRequestRegistry } from "./inFlightRequestRegistry.ts";
import { makeAgentGatewayMcpTransport } from "./mcpTransport.ts";
import {
  acquireAgentGatewaySessionLease,
  AGENT_GATEWAY_NO_CAPABILITIES,
  type AgentGatewayCapabilityInput,
  type AgentGatewaySessionLease,
  type AgentGatewaySessionLeaseOptions,
} from "./sessionLease.ts";
import type { ToolEntry } from "./toolRuntime.ts";

export const NOW = "2026-07-22T03:00:00.000Z";

export const WORKSPACE_PATHS = { homeDir: "/home/tester", chatWorkspaceRoot: "/home/tester/chats" };

/** Minimal ordinary-project row for the board snapshot fixtures. */
export const projectRow = (projectId: string) => ({
  id: ProjectId.makeUnsafe(projectId),
  title: "Project A",
  kind: "project" as const,
  workspaceRoot: "/repos/Project A",
});

/**
 * Wire a kanban tool against the transport harness with the standard test
 * helpers; `helpers` overrides only what a scenario needs to observe.
 */
export function makeKanbanTool(
  name: string,
  threads: ReadonlyArray<OrchestrationThreadShell>,
  helpers: Partial<Parameters<typeof makeAgentGatewayKanbanTools>[0]["helpers"]> = {},
): ToolEntry {
  return makeAgentGatewayKanbanTools({
    snapshotQuery: {
      getShellSnapshot: () =>
        Effect.succeed({ projects: [projectRow("project-a")], threads: [...threads] }),
    } as unknown as ProjectionSnapshotQueryShape,
    workspacePaths: WORKSPACE_PATHS,
    now: () => Date.parse(NOW),
    helpers: {
      requireThreadShell: (threadId) =>
        Effect.succeed(threads.find((thread) => String(thread.id) === threadId) ?? threads[0]!),
      assertCallerMayDriveThread: () => Effect.void,
      runCreateThreads: (() => Effect.succeed({ content: [] })) as never,
      startTurn: (() => Effect.succeed({})) as never,
      interruptTurn: (() => Effect.succeed({ sequence: 7 })) as never,
      ...helpers,
    },
  }).find((entry) => entry.definition.name === name)!;
}

export function makeThread(
  threadId: string,
  provider: ProviderKind = "codex",
): OrchestrationThreadShell {
  return {
    id: ThreadId.makeUnsafe(threadId),
    projectId: ProjectId.makeUnsafe("project-mcp-cancellation"),
    title: threadId,
    modelSelection: {
      provider,
      model: "gpt-5.6-sol",
    } as OrchestrationThreadShell["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: false,
    parentThreadId: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    lastKnownPr: null,
    latestTurn: {
      turnId: TurnId.makeUnsafe(`turn-${threadId}`),
      state: "running",
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: null,
      assistantMessageId: null,
    },
    latestUserMessageAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    handoff: null,
    session: null,
  };
}

export interface McpTransportTestDenial {
  readonly toolName: string;
  readonly requiredCapability: string;
  readonly callerThreadId: string;
  readonly callerTurnId: string | null;
}

export function makeTransport(input: {
  readonly tools?: ReadonlyArray<ToolEntry>;
  readonly tool?: ToolEntry;
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
  readonly deviceControlEnabled?: boolean;
  readonly leaseCapabilities?: AgentGatewayCapabilityInput;
  /** Thread ids that hold a session lease but no longer exist in the snapshot. */
  readonly ghostThreads?: ReadonlyArray<string>;
  /**
   * Thread ids a panel pre-warmed before their first send: they hold a session
   * lease and a draft registration, but the snapshot has no thread yet.
   */
  readonly draftThreads?: ReadonlyArray<string>;
  /** Computer family names threaded to the transport (absent from tools). */
  readonly computerToolNames?: ReadonlyArray<string>;
  readonly onCapabilityDenied?: (denial: McpTransportTestDenial) => Effect.Effect<void>;
  readonly provider?: ProviderKind;
}) {
  const threads = new Map(input.threads.map((thread) => [String(thread.id), thread]));
  let nextSession = 0;
  let nextRandomPartIsSession = true;
  const sessionRegistry = makeAgentGatewaySessionRegistry({
    ...(input.deviceControlEnabled === undefined
      ? {}
      : { deviceControlEnabled: input.deviceControlEnabled }),
    randomId: () => {
      if (nextRandomPartIsSession) {
        nextSession += 1;
        nextRandomPartIsSession = false;
        return `session-${nextSession}`;
      }
      nextRandomPartIsSession = true;
      return `token-${nextSession}`;
    },
  });
  const inFlightRequests = makeAgentGatewayInFlightRequestRegistry();
  const draftThreadIds = new Set(input.draftThreads ?? []);
  const credentials = {
    registerDraftThread: (threadId: ThreadId) => {
      draftThreadIds.add(String(threadId));
    },
    releaseDraftThread: (threadId: ThreadId) => {
      draftThreadIds.delete(String(threadId));
    },
    isDraftThread: (threadId: string) => draftThreadIds.has(threadId),
    verifySession: sessionRegistry.verify,
    bindWriteAuthority: sessionRegistry.bindWriteAuthority,
    verifyWriteAuthority: sessionRegistry.verifyWriteAuthority,
    registerInFlightRequest: inFlightRequests.register,
    cancelInFlightRequests: inFlightRequests.cancel,
    cancelSessionTurnRequests: (token: string, turnId: string) => {
      const session = sessionRegistry.verify(token);
      return session
        ? inFlightRequests.cancelTurn(session.sessionKey, turnId).settled
        : Promise.resolve();
    },
    retireSessionTurn: (token: string, turnId: string) => {
      const session = sessionRegistry.verify(token);
      if (!session) return Promise.resolve();
      sessionRegistry.retireWriteAuthority(token, turnId);
      return inFlightRequests.cancelTurn(session.sessionKey, turnId).settled;
    },
    revokeSessionToken: (token: string) => {
      const session = sessionRegistry.verify(token);
      sessionRegistry.revoke(token);
      if (session) inFlightRequests.revokeSession(session.sessionKey);
    },
    connectionForThread: (
      threadId: ThreadId,
      _provider: unknown,
      options?: AgentGatewaySessionLeaseOptions,
    ) => {
      const issued = sessionRegistry.issue(threadId, input.provider ?? "codex", options);
      return {
        url: "http://127.0.0.1:48123/mcp",
        bearerToken: issued.token,
      };
    },
  } as unknown as AgentGatewayCredentialsShape;
  const tokenAliases = new Map<string, string>();
  const sessionKeyAliases = new Map<string, string>();
  const leases = new Map<string, AgentGatewaySessionLease>();
  const startRuntime = (threadId: string, tokenAlias: string): AgentGatewaySessionLease => {
    const lease = acquireAgentGatewaySessionLease(
      credentials,
      ThreadId.makeUnsafe(threadId),
      input.provider ?? "codex",
      input.leaseCapabilities ?? AGENT_GATEWAY_NO_CAPABILITIES,
    );
    if (!lease) throw new Error("Expected gateway session lease");
    tokenAliases.set(tokenAlias, lease.connection.bearerToken);
    const session = sessionRegistry.verify(lease.connection.bearerToken);
    if (!session) throw new Error("Expected registered gateway session");
    sessionKeyAliases.set(`session-${leases.size + 1}`, session.sessionKey);
    leases.set(threadId, lease);
    return lease;
  };
  input.threads.forEach((thread, index) => {
    startRuntime(String(thread.id), `token-${index + 1}`);
  });
  (input.ghostThreads ?? []).forEach((threadId, index) => {
    startRuntime(threadId, `token-ghost-${index + 1}`);
  });
  (input.draftThreads ?? []).forEach((threadId, index) => {
    startRuntime(threadId, `token-draft-${index + 1}`);
  });
  const snapshotQuery = {
    getThreadShellById: (threadId: ThreadId) =>
      Effect.succeed(Option.fromNullishOr(threads.get(String(threadId)))),
  } as unknown as ProjectionSnapshotQueryShape;

  const transport = makeAgentGatewayMcpTransport({
    credentials,
    snapshotQuery,
    tools: input.tools ?? (input.tool ? [input.tool] : []),
    instructions: "test",
    requireThreadShell: (threadId) => {
      const thread = threads.get(threadId);
      return thread ? Effect.succeed(thread) : Effect.fail(new Error("missing thread"));
    },
    ...(input.onCapabilityDenied ? { onCapabilityDenied: input.onCapabilityDenied } : {}),
    ...(input.computerToolNames
      ? {
          isComputerToolName: (toolName: string) => input.computerToolNames!.includes(toolName),
          computerControlCapability: "computer:control" as const,
        }
      : {}),
  });
  return Object.assign(transport, {
    /** The first send's thread.create: the projection now has the thread. */
    createThread: (thread: OrchestrationThreadShell) => {
      threads.set(String(thread.id), thread);
    },
    releaseDraftThread: (threadId: string) => {
      draftThreadIds.delete(threadId);
    },
    resolveToken: (token: string) => tokenAliases.get(token) ?? token,
    cancelTurn: (sessionKey: string, turnId: string) =>
      inFlightRequests.cancelTurn(sessionKeyAliases.get(sessionKey) ?? sessionKey, turnId),
    setThreadTurnState: (
      threadId: string,
      state: "running" | "completed" | "error" | "interrupted",
    ) => {
      const thread = threads.get(threadId);
      if (!thread?.latestTurn) return;
      threads.set(threadId, {
        ...thread,
        latestTurn: {
          ...thread.latestTurn,
          state,
          completedAt: state === "running" ? null : NOW,
        },
      });
    },
    completeTurnAndRestartRuntime: async (
      threadId: string,
      completedTurnId: string,
      replacementTokenAlias: string,
    ) => {
      const outgoing = leases.get(threadId);
      if (!outgoing) throw new Error("Expected outgoing gateway session lease");
      await outgoing.retireTurn(completedTurnId);
      outgoing.release();
      startRuntime(threadId, replacementTokenAlias);
    },
    setThreadTurn: (threadId: string, turnId: string) => {
      const thread = threads.get(threadId);
      if (!thread?.latestTurn) return;
      threads.set(threadId, {
        ...thread,
        latestTurn: {
          ...thread.latestTurn,
          turnId: TurnId.makeUnsafe(turnId),
          state: "running",
          completedAt: null,
        },
      });
    },
  });
}

export const post = (transport: ReturnType<typeof makeTransport>, token: string, body: unknown) =>
  transport({ authorizationHeader: `Bearer ${transport.resolveToken(token)}`, body });
