// FILE: refreshThreadFromProviderRoute.ts
// Purpose: "Refresh from Antigravity": append to a chat the turns its agy conversation gained
//          outside Synara, such as in the agy CLI under the same conversation id.
// Layer: Orchestration command handler
// Depends on: the adapter's readExternalThread (agy's session/load replay) and
//             providerThreadRefresh.ts, which decides which replayed messages are new.

import { createHash } from "node:crypto";

import {
  CommandId,
  MessageId,
  type OrchestrationRefreshThreadFromProviderInput,
  type OrchestrationRefreshThreadFromProviderResult,
  type ProviderInstanceId,
  type ThreadHandoffImportedMessage,
  type ThreadId,
} from "@synara/contracts";
import {
  providerStartOptionsFromInstance,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { Data, Effect, Option } from "effect";

import { resolveThreadWorkspaceCwd } from "../checkpointing/Utils";
import { readAcpReplayTurnMessages } from "../provider/acp/AcpConversationReplay.ts";
import { readAntigravityResumeSessionId } from "../provider/antigravityCli.ts";
import { makeKeyedLock } from "../provider/keyedLock";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ProjectImportRepository } from "../persistence/projectImportRepository";
import type { ServerSettingsShape } from "../serverSettings";
import { MAX_THREAD_MESSAGES } from "./Layers/ProjectionSnapshotQuery";
import { planProviderThreadRefresh, type RefreshMessage } from "./providerThreadRefresh";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";

export class RefreshThreadFromProviderError extends Data.TaggedError(
  "RefreshThreadFromProviderError",
)<{
  readonly message: string;
}> {}

const refusal = (message: string) => new RefreshThreadFromProviderError({ message });

export interface RefreshThreadFromProviderHandlerOptions {
  readonly orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly projectionSnapshotQuery: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadDetailWithoutActivitiesById" | "getProjectShellById"
  >;
  readonly providerAdapterRegistry: Pick<ProviderAdapterRegistryShape, "getByProvider">;
  readonly providerService: Pick<ProviderServiceShape, "stopRuntimeSession">;
  readonly serverSettings: Pick<ServerSettingsShape, "getSettings">;
  readonly repository: Pick<ProjectImportRepository, "findNativeBinding">;
  readonly now?: () => number;
}

function parseCursor(cursor: string | null): unknown {
  if (cursor === null) return null;
  try {
    return JSON.parse(cursor);
  } catch {
    return null;
  }
}

/** Same index and text give the same id, so a refresh repeated before it lands adds nothing twice. */
function importedMessageId(threadId: ThreadId, index: number, text: string): MessageId {
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return MessageId.makeUnsafe(`import:${threadId}:antigravity:${index}:${digest}`);
}

export function makeRefreshThreadFromProviderHandler(
  options: RefreshThreadFromProviderHandlerOptions,
) {
  const refreshes = makeKeyedLock<ThreadId>();
  const now = options.now ?? Date.now;

  const refresh = Effect.fn(function* (input: OrchestrationRefreshThreadFromProviderInput) {
    const thread = Option.getOrUndefined(
      yield* options.projectionSnapshotQuery.getThreadDetailWithoutActivitiesById(input.threadId),
    );
    if (!thread || thread.deletedAt !== null) {
      return yield* refusal("This chat is no longer open.");
    }
    // The plan needs the chat from its start; a full detail may have dropped the oldest messages.
    if (thread.messages.length >= MAX_THREAD_MESSAGES) {
      return yield* refusal("This chat is too long to refresh from Antigravity.");
    }
    const binding = yield* options.repository.findNativeBinding(thread.id);
    // A chat switched to another agent keeps its last binding until the new one starts.
    const provider = binding?.provider ?? thread.modelSelection.provider;
    if (provider !== "antigravity") {
      return yield* refusal("Only Antigravity chats can be refreshed from their agent.");
    }
    const conversationId = readAntigravityResumeSessionId(parseCursor(binding?.cursor ?? null));
    if (!conversationId) {
      return yield* refusal("This chat has no Antigravity conversation yet. Send a message first.");
    }
    if (
      thread.session?.activeTurnId != null ||
      thread.session?.status === "starting" ||
      thread.session?.status === "running" ||
      thread.latestTurn?.state === "running"
    ) {
      return yield* refusal("Wait for the current turn to finish, then refresh.");
    }

    const settings = yield* options.serverSettings.getSettings;
    const instance = resolveProviderInstance(settings, {
      provider: "antigravity",
      instanceId: (binding?.providerInstanceId ?? undefined) as ProviderInstanceId | undefined,
    });
    if (!instance?.enabled) {
      return yield* refusal("The Antigravity account this chat ran on is not enabled.");
    }
    const adapter = yield* options.providerAdapterRegistry.getByProvider("antigravity");
    if (!adapter.readExternalThread) {
      return yield* refusal("Reading Antigravity conversations is unavailable.");
    }

    // A live agy keeps its own copy of the conversation and would answer the next turn
    // without what was said in the CLI, then save over it. Stopping it makes the next turn
    // reopen the saved conversation, and leaves the read below the only agy loading it.
    if (options.providerService.stopRuntimeSession) {
      yield* options.providerService.stopRuntimeSession({
        threadId: thread.id,
        onlyIfNoActiveTurn: true,
      });
    }

    const project = Option.getOrUndefined(
      yield* options.projectionSnapshotQuery.getProjectShellById(thread.projectId),
    );
    const cwd = resolveThreadWorkspaceCwd({
      thread,
      projects: project
        ? [{ id: project.id, kind: project.kind, workspaceRoot: project.workspaceRoot }]
        : [],
    });
    const providerOptions = providerStartOptionsFromInstance(instance);
    const snapshot = yield* adapter.readExternalThread({
      externalThreadId: conversationId,
      providerInstanceId: instance.instanceId,
      ...(cwd ? { cwd } : {}),
      ...(providerOptions ? { providerOptions } : {}),
    });

    const providerMessages = readAcpReplayTurnMessages(snapshot.turns);
    const threadMessages = thread.messages.flatMap((message): RefreshMessage[] =>
      message.role === "user" || message.role === "assistant"
        ? [{ role: message.role, text: message.text }]
        : [],
    );
    const plan = planProviderThreadRefresh({ threadMessages, providerMessages });
    if (plan.kind === "unaligned") {
      return yield* refusal(
        "This chat's messages could not be found in its Antigravity conversation, so nothing was added.",
      );
    }
    const added = providerMessages.slice(plan.fromIndex);
    if (added.length === 0) {
      return { status: "up-to-date", addedMessageCount: 0 } as const;
    }

    // New messages follow everything the chat shows, one millisecond apart, in replay order.
    const latestShownAt = thread.messages.reduce(
      (latest, message) => Math.max(latest, Date.parse(message.createdAt) || 0),
      0,
    );
    const firstAt = Math.max(now(), latestShownAt + 1);
    const messages = added.map((message, offset): ThreadHandoffImportedMessage => {
      const at = new Date(firstAt + offset).toISOString();
      return {
        messageId: importedMessageId(thread.id, plan.fromIndex + offset, message.text),
        role: message.role,
        text: message.text,
        createdAt: at,
        updatedAt: at,
      };
    });
    yield* options.orchestrationEngine.dispatch({
      type: "thread.messages.import",
      commandId: CommandId.makeUnsafe(crypto.randomUUID()),
      threadId: thread.id,
      messages,
      createdAt: new Date(firstAt).toISOString(),
    });
    return { status: "updated", addedMessageCount: messages.length } as const;
  });

  return (
    input: OrchestrationRefreshThreadFromProviderInput,
  ): Effect.Effect<OrchestrationRefreshThreadFromProviderResult, unknown> =>
    refreshes.withLock(input.threadId, refresh(input));
}
