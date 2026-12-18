import type { CodexImportSource } from "../codexImportRollout";
import type {
  ApprovalRequestId,
  ClaudeCacheObservation,
  ProviderComposerCapabilities,
  ProviderApprovalDecision,
  ProviderForkThreadInput,
  ProviderForkThreadResult,
  ProviderKind,
  ProviderListAgentsInput,
  ProviderListAgentsResult,
  ProviderListCommandsInput,
  ProviderListCommandsResult,
  ProviderListMcpServersInput,
  ProviderListMcpServersResult,
  ProviderMcpServerAction,
  ProviderMcpServerActionResult,
  ProviderListModelsInput,
  ProviderListModelsResult,
  ProviderListPluginsInput,
  ProviderListPluginsResult,
  ProviderReadPluginInput,
  ProviderReadPluginResult,
  ProviderListSkillsResult,
  ProviderListSkillsInput,
  ProviderInstanceId,
  ProviderStartReviewInput,
  ProviderUserInputAnswers,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSteerTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderStartOptions,
  ServerVoicePrewarmInput,
  ServerVoicePrewarmResult,
  ServerVoiceTranscriptionInput,
  ServerVoiceTranscriptionResult,
  ThreadId,
  ProviderTurnStartResult,
  TurnId,
} from "@synara/contracts";
import type { Deferred, Effect } from "effect";
import type { Stream } from "effect";

export function resolveProviderSessionInstanceId(
  input: Pick<ProviderSessionStartInput, "providerInstanceId" | "modelSelection">,
): ProviderInstanceId | undefined {
  return input.providerInstanceId ?? input.modelSelection?.instanceId;
}
import type { CodexGeneratedImageHomeCandidate } from "../../codexGeneratedImages.ts";

export type ProviderSessionModelSwitchMode = "in-session" | "restart-session" | "unsupported";

export const PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY = 2_048;

export interface ProviderSteerSubagentPayload {
  readonly input: string;
  readonly attachments?: ProviderSendTurnInput["attachments"];
  readonly skills?: ProviderSendTurnInput["skills"];
  readonly mentions?: ProviderSendTurnInput["mentions"];
}
export interface ProviderInteractiveChat {
  readonly projectRoot?: string;
}

export interface ProviderTurnDispatchOptions {
  readonly interactiveChat?: ProviderInteractiveChat;
  /** Only an ordinary chat send that passed the cache review gate. */
  readonly usePreparedClaudeCompaction?: true;
  readonly claudeCompactionCancellation?: Deferred.Deferred<void>;
  readonly expectedTurnId?: TurnId;
  readonly onSteerDeliveryFailure?: (detail: string) => Effect.Effect<void>;
}

export type ProviderConversationRollbackMode = "native" | "restart-session";

export interface ProviderAdapterCapabilities {
  readonly sessionModelSwitch: ProviderSessionModelSwitchMode;
  readonly conversationRollback?: ProviderConversationRollbackMode;
  readonly supportsSkillMentions?: boolean;
  readonly supportsSkillDiscovery?: boolean;
  readonly supportsNativeSlashCommandDiscovery?: boolean;
  readonly supportsPluginMentions?: boolean;
  readonly supportsPluginDiscovery?: boolean;
  readonly supportsRuntimeModelList?: boolean;
  readonly supportsTurnSteering?: boolean;
  readonly supportsForkThroughTurn?: boolean;
  readonly supportsLiveTurnDiffPatch?: boolean;
  /**
   * True when a live session without a resume cursor holds nothing worth
   * keeping, so idle cleanup may stop it. Other adapters keep such sessions
   * alive because their snapshots can omit a cursor the provider still owns.
   */
  readonly idleStopsCursorlessSessions?: boolean;
}

export interface ProviderThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<unknown>;
  readonly startedAt?: number | string;
  readonly completedAt?: number | string;
  readonly status?: string;
}

export interface ProviderThreadSnapshot {
  readonly threadId: ThreadId;
  readonly turns: ReadonlyArray<ProviderThreadTurnSnapshot>;
  readonly cwd?: string | null;
  readonly lastUsedModel?: { readonly model: string; readonly thinkingLevel?: string };
}

export interface ProviderThreadHistoryPage extends ProviderThreadSnapshot {
  readonly nextCursor: string | null;
}

export interface ProviderGeneratedImageHomePathsInput {
  readonly enabledProviderInstanceIds?: ReadonlySet<ProviderInstanceId>;
}

export interface ProviderContinuationLaunchRequirements {
  readonly expectedCodexContinuationGeneration?: string;
  readonly codexImportHome?: string;
}

export type ProviderCompactionOptions = Pick<ProviderSession, "backgroundCompactionEnabled">;

export type ProviderAdapterSessionStartInput = ProviderSessionStartInput &
  ProviderCompactionOptions &
  ProviderContinuationLaunchRequirements & {
    readonly interactiveChat?: ProviderInteractiveChat;
  };
export interface ProviderImportSourceStore {
  readonly codexImportSource?: CodexImportSource;
  readonly importSource?: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly providerOptions?: ProviderStartOptions | undefined;
  };
}

export type ProviderAdapterForkThreadInput = ProviderForkThreadInput &
  ProviderCompactionOptions &
  ProviderContinuationLaunchRequirements &
  ProviderImportSourceStore;

/**
 * `/mcp` input after discovery resolved the provider instance: the account
 * options a new session would get, so a workspace runtime reads the same config.
 */
export interface ProviderMcpAdapterInput extends ProviderListMcpServersInput {
  readonly binaryPath?: string | undefined;
  readonly homePath?: string | undefined;
  readonly shadowHomePath?: string | undefined;
  readonly accountId?: string | undefined;
  readonly environment?: Readonly<Record<string, string>> | undefined;
}

export interface ProviderMcpAdapterActionInput extends Omit<
  ProviderMcpAdapterInput,
  "serverName" | "forceReload"
> {
  readonly serverName: string;
  readonly action: ProviderMcpServerAction;
}

export interface ProviderAdapterShape<TError> {
  readonly provider: ProviderKind;
  readonly capabilities: ProviderAdapterCapabilities;

  readonly startSession: (
    input: ProviderAdapterSessionStartInput,
  ) => Effect.Effect<ProviderSession, TError>;

  readonly prewarmSession?: (
    input: ProviderAdapterSessionStartInput,
  ) => Effect.Effect<boolean, TError>;

  readonly releasePrewarmedSession?: (threadId: ThreadId) => Effect.Effect<void>;

  readonly didResumeSession?: (
    input: ProviderSessionStartInput,
    session: ProviderSession,
  ) => boolean;

  readonly sendTurn: (
    input: ProviderSendTurnInput,
    options?: ProviderTurnDispatchOptions,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  readonly steerTurn?: (
    input: ProviderSteerTurnInput,
    options?: ProviderTurnDispatchOptions,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  readonly startReview?: (
    input: ProviderStartReviewInput,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  readonly interruptTurn: (
    threadId: ThreadId,
    turnId?: TurnId,
    providerThreadId?: string,
  ) => Effect.Effect<void, TError>;

  readonly stopTask?: (threadId: ThreadId, taskId: string) => Effect.Effect<void, TError>;

  readonly backgroundTask?: (threadId: ThreadId, toolUseId: string) => Effect.Effect<void, TError>;

  readonly steerSubagent?: (
    threadId: ThreadId,
    providerThreadId: string,
    input: ProviderSteerSubagentPayload,
  ) => Effect.Effect<void, TError>;

  readonly respondToRequest: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, TError>;

  readonly respondToUserInput: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, TError>;

  readonly stopSession: (threadId: ThreadId) => Effect.Effect<void, TError>;

  readonly renewAgentGatewayCredential?: (threadId: ThreadId) => Effect.Effect<boolean, TError>;

  readonly agentGatewayCredentialRetired?: (threadId: ThreadId) => Effect.Effect<boolean, TError>;

  /** Claim a verified idle copy before rotating the generation. Never sends the user's prompt. */
  readonly prepareClaudeCompactionSwap?: (
    input: ProviderSendTurnInput,
    expectedGeneration: string,
  ) => Effect.Effect<
    ((generation: string) => Effect.Effect<ProviderSession, TError>) | undefined,
    TError
  >;

  readonly prepareSessionReplacement?: (input: ProviderSessionStartInput) => Effect.Effect<
    | {
        readonly previousSession: ProviderSession;
        readonly startSession: ProviderAdapterShape<TError>["startSession"];
      }
    | undefined,
    TError
  >;

  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  readonly listGeneratedImageHomePaths?: (
    input?: ProviderGeneratedImageHomePathsInput,
  ) => Effect.Effect<ReadonlyArray<CodexGeneratedImageHomeCandidate>, TError>;

  readonly hasSession: (threadId: ThreadId) => Effect.Effect<boolean>;

  readonly hasRetainedSession?: (threadId: ThreadId) => Effect.Effect<boolean>;

  readonly readThread: (threadId: ThreadId) => Effect.Effect<ProviderThreadSnapshot, TError>;

  readonly readExternalThread?: (input: {
    readonly externalThreadId: string;
    readonly cwd?: string;
    readonly providerInstanceId?: ProviderInstanceId;
    readonly providerOptions?: ProviderStartOptions;
  }) => Effect.Effect<ProviderThreadSnapshot, TError>;

  readonly readExternalThreadPage?: (
    input: {
      readonly externalThreadId: string;
      readonly cursor?: string;
      readonly cwd?: string;
      readonly providerOptions?: ProviderStartOptions;
      readonly providerInstanceId?: ProviderInstanceId;
    } & ProviderContinuationLaunchRequirements,
  ) => Effect.Effect<ProviderThreadHistoryPage, TError>;

  readonly rollbackThread: (
    threadId: ThreadId,
    numTurns: number,
  ) => Effect.Effect<ProviderThreadSnapshot, TError>;

  readonly compactThread?: (threadId: ThreadId) => Effect.Effect<void, TError>;

  /**
   * Give the native thread the chat's title, for clients outside Synara (Codex only).
   * Succeeds with whether a live session carried the request.
   */
  readonly setThreadName?: (threadId: ThreadId, name: string) => Effect.Effect<boolean, TError>;

  /** Queue native Claude compaction; terminal events report whether it actually compacted. */
  readonly startClaudeCompaction?: (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId;
    readonly cancellation?: Deferred.Deferred<void>;
  }) => Effect.Effect<ProviderTurnStartResult, TError>;

  readonly cancelClaudeCompactionDiscovery?: (threadId: ThreadId) => Effect.Effect<void>;

  readonly getClaudeCacheObservation?: (
    threadId: ThreadId,
  ) => Effect.Effect<ClaudeCacheObservation | undefined, TError>;

  /** forkThread returns only the cursor and never starts the target runtime: it has no lifecycle generation yet, so approvals would be orphaned. */
  readonly forkThread?: (
    input: ProviderAdapterForkThreadInput,
  ) => Effect.Effect<ProviderForkThreadResult, TError>;

  readonly stopAll: () => Effect.Effect<void, TError>;

  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;

  readonly runtimeEventDelivery?: "fresh-ids-once";

  readonly getComposerCapabilities?: () => Effect.Effect<ProviderComposerCapabilities, TError>;

  readonly listSkills?: (
    input: ProviderListSkillsInput,
  ) => Effect.Effect<ProviderListSkillsResult, TError>;

  readonly listCommands?: (
    input: ProviderListCommandsInput,
  ) => Effect.Effect<ProviderListCommandsResult, TError>;

  /**
   * List the provider runtime's MCP servers: the thread's live session when it
   * has one, otherwise a runtime started for the workspace.
   */
  readonly listMcpServers?: (
    input: ProviderMcpAdapterInput,
  ) => Effect.Effect<ProviderListMcpServersResult, TError>;

  /**
   * Reconnect, enable, disable, or start sign-in for one MCP server.
   */
  readonly runMcpServerAction?: (
    input: ProviderMcpAdapterActionInput,
  ) => Effect.Effect<ProviderMcpServerActionResult, TError>;

  /**
   * List plugins available for the current provider/runtime.
   */
  readonly listPlugins?: (
    input: ProviderListPluginsInput,
  ) => Effect.Effect<ProviderListPluginsResult, TError>;

  readonly readPlugin?: (
    input: ProviderReadPluginInput,
  ) => Effect.Effect<ProviderReadPluginResult, TError>;

  readonly listModels?: (
    input: ProviderListModelsInput & { readonly localConfigRevision?: string | undefined },
  ) => Effect.Effect<ProviderListModelsResult, TError>;

  readonly listAgents?: (
    input: ProviderListAgentsInput,
  ) => Effect.Effect<ProviderListAgentsResult, TError>;

  readonly prewarmVoice?: (
    input: ServerVoicePrewarmInput,
  ) => Effect.Effect<ServerVoicePrewarmResult, TError>;

  readonly transcribeVoice?: (
    input: ServerVoiceTranscriptionInput,
  ) => Effect.Effect<ServerVoiceTranscriptionResult, TError>;
}
