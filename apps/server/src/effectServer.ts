import { remoteConnectionsUnavailableReason } from "./remoteFeaturePolicy";
import { ProjectionPendingInteractionRepositoryLive } from "./persistence/Layers/ProjectionPendingInteractions";
import { ProjectionTurnRepositoryLive } from "./persistence/Layers/ProjectionTurns";
import { ProviderSessionRuntimeRepositoryLive } from "./persistence/Layers/ProviderSessionRuntime";
import http from "node:http";

import type { ServerSettingsError } from "@synara/contracts";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Schema,
  Scope,
  ServiceMap,
} from "effect";
import { HttpRouter } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { agentGatewayRouteLayer } from "./agentGateway/httpRoute";
import { latticeAgentQualityRouteLayer } from "./agentGateway/latticeAgentQualityHttpRoute";
import { latticeHostWritesRouteLayer } from "./agentGateway/latticeHostWritesHttpRoute";
import { latticeCompileRepairRouteLayer } from "./agentGateway/latticeCompileRepairHttpRoute";
import { latticeTextTaskRouteLayer } from "./agentGateway/latticeTextTaskHttpRoute";
import { latticeBibliographyRouteLayer } from "./agentGateway/latticeBibliographyHttpRoute";
import { latticeCanvasRouteLayer } from "./agentGateway/latticeCanvasHttpRoute";
import { latticeSpreadsheetRouteLayer } from "./agentGateway/latticeSpreadsheetHttpRoute";
import { latticeProjectDocumentRouteLayer } from "./agentGateway/latticeProjectDocumentHttpRoute";
import { latticeEditorCommentsRouteLayer } from "./agentGateway/latticeEditorCommentsHttpRoute";
import { latticeInterfaceRouteLayer } from "./agentGateway/latticeInterfaceHttpRoute";
import { latticePresentationRouteLayer } from "./agentGateway/latticePresentationHttpRoute";
import { latticeEmbedStorageRouteLayer } from "./agentGateway/latticeEmbedStorageHttpRoute";
import { latticeHostToolsRouteLayer } from "./agentGateway/latticeHostToolsHttpRoute";
import { AgentQualityTrace } from "./agentGateway/Services/AgentQualityTrace";
import { AgentGatewayCredentials } from "./agentGateway/Services/AgentGatewayCredentials";
import { AutomationRunReactor } from "./automation/Services/AutomationRunReactor";
import { AutomationScheduler } from "./automation/Services/AutomationScheduler";
import { AutomationService } from "./automation/Services/AutomationService";
import { TodoService } from "./todo/Services/TodoService";
import { makePersistedServerRuntimeState, persistServerRuntimeState } from "./serverRuntimeState";
import { remoteAccessPolicyError, ServerConfig } from "./config";
import { resolveListeningPort } from "./startupAccess";
import { patchBunWebSocketCloseEventCompatibility } from "./bunWebSocketCompatibility";
import { makeEffectHttpRouteLayer } from "./http";
import { Keybindings } from "./keybindings";
import {
  ManagedAttachmentCleanup,
  type ManagedAttachmentCleanupShape,
} from "./managedAttachmentCleanup";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "./orchestration/Services/OrchestrationEngine";
import {
  OrchestrationReactor,
  type OrchestrationReactorShape,
} from "./orchestration/Services/OrchestrationReactor";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { ProviderCommandReactor } from "./orchestration/Services/ProviderCommandReactor";
import { ProjectionPendingInteractionRepository } from "./persistence/Services/ProjectionPendingInteractions";
import { ThreadDeletionReactor } from "./orchestration/Services/ThreadDeletionReactor";
import { ThreadSnoozeReactor } from "./orchestration/Services/ThreadSnoozeReactor";
import { UsageLimitAccountSwitchReactor } from "./orchestration/Services/UsageLimitAccountSwitchReactor";
import { UsageLimitRecoveryReactor } from "./orchestration/Services/UsageLimitRecoveryReactor";
import {
  claimQuitResumeRecordAtStartup,
  captureCrashResumeRecord,
  persistCrashResumeRecord,
  type QuitResumeRecordRead,
  readPendingQuitResumeRecord,
  resumeQuitInterruptedChats,
} from "./orchestration/quitResume";
import { reconcileRestartStuckTurns } from "./orchestration/startupTurnReconciliation";
import { importThreadsFromHome } from "./threadHomeImport";
import { ProviderSessionReaper } from "./provider/Services/ProviderSessionReaper";
import { ProviderRuntimeReconciler } from "./provider/Services/ProviderRuntimeReconciler";
import { ProviderService, type ProviderServiceShape } from "./provider/Services/ProviderService";
import { ServerLifecycleEvents } from "./serverLifecycleEvents";
import { ServerRuntimeStartup } from "./serverRuntimeStartup";
import { KeepAwakeService } from "./keepAwake";
import { ServerSettingsService } from "./serverSettings";
import { makeServerReadiness } from "./server/readiness";
import { makeServerShutdownController, type ServerShutdownController } from "./serverShutdown";
import { makeBoundedNodeHttpServer } from "./nodeHttpServer";
import { websocketRpcRouteLayer } from "./wsRpc";
import { recoverGitHandoffOperations } from "./gitHandoffOperations";
import { externalMcpRouteLayer } from "./externalMcp/httpRoute";
import { hostRemoteWebSocketRouteLayer } from "./remoteSessions";
import { hostConnectionRouteLayer } from "./hostConnections/httpRoute";
import { ExternalMcpGateway } from "./externalMcp/Services/ExternalMcpGateway";
import { ExternalMcpService } from "./externalMcp/Services/ExternalMcpService";
import { mcpConnectorsRouteLayer } from "./mcpConnectors/httpRoute";
import { McpConnectors } from "./mcpConnectors/Services/McpConnectors";
import { ACTIVE_AGENT_HOST_PROFILE } from "./agentGateway/hostProfile.ts";

export interface ServerShape {
  readonly start: Effect.Effect<
    http.Server,
    ServerLifecycleError | ServerSettingsError,
    | Scope.Scope
    | AgentQualityTrace
    | ServerConfig
    | AgentGatewayCredentials
    | ExternalMcpGateway
    | ExternalMcpService
    | McpConnectors
    | FileSystem.FileSystem
    | Path.Path
    | Keybindings
    | KeepAwakeService
    | ManagedAttachmentCleanup
    | AutomationRunReactor
    | AutomationScheduler
    | AutomationService
    | TodoService
    | ServerLifecycleEvents
    | OrchestrationEngineService
    | OrchestrationReactor
    | ProjectionPendingInteractionRepository
    | ProjectionSnapshotQuery
    | ProviderCommandReactor
    | ProviderSessionReaper
    | ProviderRuntimeReconciler
    | ProviderService
    | ServerRuntimeStartup
    | ServerSettingsService
    | ThreadDeletionReactor
    | ThreadSnoozeReactor
    | UsageLimitRecoveryReactor
    | UsageLimitAccountSwitchReactor
    | SqlClient.SqlClient
  >;
  readonly stopSignal: Effect.Effect<void, never>;
}

export class Server extends ServiceMap.Service<Server, ServerShape>()(
  "synara/effectServer/Server",
) {}

export class ServerLifecycleError extends Schema.TaggedErrorClass<ServerLifecycleError>()(
  "ServerLifecycleError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export function closeServerRuntimePipeline(input: {
  readonly orchestrationEngine: Pick<OrchestrationEngineShape, "quiesce" | "drain" | "stop">;
  readonly providerService: Pick<ProviderServiceShape, "closeRuntimeEvents">;
  readonly orchestrationReactor: Pick<OrchestrationReactorShape, "drainProviderCommands">;
  readonly managedAttachmentCleanup: Pick<ManagedAttachmentCleanupShape, "drain">;
  readonly subscriptionsScope: Scope.Closeable;
}): Effect.Effect<void> {
  return Effect.gen(function* () {
    let failure: Cause.Cause<never> | undefined;
    const settle = (operation: Effect.Effect<unknown>) =>
      Effect.exit(operation).pipe(
        Effect.map((exit) => {
          if (Exit.isFailure(exit)) {
            failure = failure ? Cause.combine(failure, exit.cause) : exit.cause;
          }
        }),
      );
    yield* settle(
      input.orchestrationEngine.quiesce.pipe(Effect.andThen(input.orchestrationEngine.drain)),
    );

    const drainBudgetMs = 2_000;
    const beforeCloseLimitMs = 1_000;
    const drainProviderCommands = (phase: "before-close" | "after-close", timeLimitMs: number) =>
      input.orchestrationReactor.drainProviderCommands.pipe(
        Effect.interruptible,
        Effect.timeoutOrElse({
          duration: timeLimitMs,
          onTimeout: () =>
            Effect.logWarning("provider shutdown drain reached its deadline", { phase }),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("provider shutdown drain did not complete", { phase, cause }),
        ),
      );

    const [beforeCloseElapsed] = yield* settle(
      drainProviderCommands("before-close", beforeCloseLimitMs),
    ).pipe(Effect.timed);
    yield* settle(input.providerService.closeRuntimeEvents);
    yield* settle(
      drainProviderCommands(
        "after-close",
        drainBudgetMs - Math.min(Duration.toMillis(beforeCloseElapsed), beforeCloseLimitMs),
      ),
    );
    yield* settle(
      Scope.close(input.subscriptionsScope, failure ? Exit.failCause(failure) : Exit.void),
    );
    yield* settle(input.managedAttachmentCleanup.drain);
    yield* settle(input.orchestrationEngine.stop);
    if (failure) yield* Effect.failCause(failure);
  }).pipe(Effect.uninterruptible);
}

/**
 * The orchestration reactor starts first so replayed provider events complete turns normally.
 * Other reactors start last because their first pass reads thread state.
 */
export function startServerRuntimePipeline<R>(input: {
  readonly orchestrationReactor: Pick<
    OrchestrationReactorShape,
    "start" | "reconcileSettledOpenTurns"
  >;
  readonly reconcileRestartStuckTurns: Effect.Effect<void, never, R>;
  readonly reactors: ReadonlyArray<{
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }>;
  readonly subscriptionsScope: Scope.Scope;
}): Effect.Effect<void, never, R> {
  return Effect.gen(function* () {
    yield* Scope.provide(input.orchestrationReactor.start, input.subscriptionsScope);
    yield* input.reconcileRestartStuckTurns;
    yield* input.orchestrationReactor.reconcileSettledOpenTurns;
    yield* Effect.forEach(
      input.reactors,
      (reactor) => Scope.provide(reactor.start(), input.subscriptionsScope),
      { concurrency: "unbounded", discard: true },
    );
  });
}

export const createEffectServer = Effect.fn(function* (
  shutdownController: ServerShutdownController,
) {
  const config = yield* ServerConfig;
  const remotePolicyError = remoteAccessPolicyError(config);
  if (remotePolicyError) {
    return yield* new ServerLifecycleError({
      operation: "validateRemoteAccessPolicy",
      cause: new Error(remotePolicyError),
    });
  }
  const agentGatewayCredentials = yield* AgentGatewayCredentials;
  const automationRunReactor = yield* AutomationRunReactor;
  const automationScheduler = yield* AutomationScheduler;
  const keybindings = yield* Keybindings;
  const managedAttachmentCleanup = yield* ManagedAttachmentCleanup;
  const lifecycleEvents = yield* ServerLifecycleEvents;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const orchestrationReactor = yield* OrchestrationReactor;
  const providerService = yield* ProviderService;
  const providerSessionReaper = yield* ProviderSessionReaper;
  const providerRuntimeReconciler = yield* ProviderRuntimeReconciler;
  const runtimeStartup = yield* ServerRuntimeStartup;
  const serverSettings = yield* ServerSettingsService;
  const keepAwake = yield* KeepAwakeService;
  const threadDeletionReactor = yield* ThreadDeletionReactor;
  const threadSnoozeReactor = yield* ThreadSnoozeReactor;
  const usageLimitRecoveryReactor = yield* UsageLimitRecoveryReactor;
  const usageLimitAccountSwitchReactor = yield* UsageLimitAccountSwitchReactor;
  const readiness = yield* makeServerReadiness;

  yield* Effect.all(
    [
      keybindings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start keybindings runtime on startup", {
            path: error.configPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
      ),
      serverSettings.start,
    ],
    { concurrency: "unbounded", discard: true },
  );
  yield* readiness.markPushBusReady;
  yield* readiness.markKeybindingsReady;

  let nodeServer: http.Server | null = null;
  patchBunWebSocketCloseEventCompatibility();
  const listenOptions = { host: config.host ?? "127.0.0.1", port: config.port };
  const httpServer = yield* makeBoundedNodeHttpServer(() => {
    nodeServer = http.createServer();
    return nodeServer;
  }, listenOptions).pipe(
    Effect.mapError((cause) => new ServerLifecycleError({ operation: "httpServerListen", cause })),
  );

  const routesLayer = Layer.mergeAll(
    makeEffectHttpRouteLayer(readiness, shutdownController),
    websocketRpcRouteLayer,
    agentGatewayRouteLayer,
    latticeAgentQualityRouteLayer,
    latticeHostWritesRouteLayer,
    latticeCompileRepairRouteLayer,
    latticeTextTaskRouteLayer,
    latticeBibliographyRouteLayer,
    latticeCanvasRouteLayer,
    latticeSpreadsheetRouteLayer,
    latticeProjectDocumentRouteLayer,
    latticeEditorCommentsRouteLayer,
    latticePresentationRouteLayer,
    latticeInterfaceRouteLayer,
    latticeHostToolsRouteLayer,
    latticeEmbedStorageRouteLayer,
    externalMcpRouteLayer,
    ...(remoteConnectionsUnavailableReason(config.stateDir)
      ? []
      : [hostRemoteWebSocketRouteLayer, hostConnectionRouteLayer]),
    mcpConnectorsRouteLayer,
  );
  const httpApp = yield* HttpRouter.toHttpEffect(routesLayer);
  yield* httpServer
    .serve(httpApp)
    .pipe(
      Effect.mapError((cause) => new ServerLifecycleError({ operation: "httpServerServe", cause })),
    );

  const listeningPort = resolveListeningPort(
    (nodeServer as http.Server | null)?.address() ?? null,
    config.port,
  );
  agentGatewayCredentials.setListeningPort(listeningPort);
  yield* persistServerRuntimeState({
    path: config.serverRuntimeStatePath,
    state: makePersistedServerRuntimeState({
      config,
      port: listeningPort,
    }),
  }).pipe(
    Effect.mapError(
      (cause) => new ServerLifecycleError({ operation: "persistServerRuntimeState", cause }),
    ),
  );
  // Leave the private runtime record in place when this process exits. Readers
  // already reject records whose PID is no longer alive, and the next server
  // atomically replaces it. Removing it from an old process finalizer can race
  // with a fast restart and accidentally unlink the new process's record.
  yield* readiness.markHttpListening;

  const subscriptionsScope = yield* Scope.make("sequential");
  let runtimePipelineStarted = false;
  yield* Effect.addFinalizer(() =>
    Effect.suspend(() =>
      closeServerRuntimePipeline({
        orchestrationEngine,
        providerService,
        orchestrationReactor: {
          drainProviderCommands: runtimePipelineStarted
            ? orchestrationReactor.drainProviderCommands
            : Effect.void,
        },
        managedAttachmentCleanup,
        subscriptionsScope,
      }),
    ),
  );
  const previousResumeRecord = yield* readPendingQuitResumeRecord(config.quitResumeStatePath);
  let inMemoryCrashResume: QuitResumeRecordRead = { kind: "absent" };
  yield* startServerRuntimePipeline({
    orchestrationReactor,
    reconcileRestartStuckTurns: Effect.gen(function* () {
      // Journal replay has finished; capture only work still orphaned now.
      // An explicit quit record (including an invalid one) takes precedence.
      // Lattice stops its loopback service with SIGTERM whenever the writer quits,
      // so an orphaned turn there is an ordinary quit, not a crash: the chat keeps
      // its manual Continue instead of starting agent work on the next launch.
      if (previousResumeRecord.kind === "absent" && ACTIVE_AGENT_HOST_PROFILE.id !== "lattice") {
        const crashResumeRecord = yield* captureCrashResumeRecord;
        if (crashResumeRecord.kind === "record") {
          inMemoryCrashResume = yield* persistCrashResumeRecord({
            path: config.quitResumeStatePath,
            record: crashResumeRecord.record,
          });
        }
      }
      yield* reconcileRestartStuckTurns;
    }).pipe(
      Effect.provide(ProjectionPendingInteractionRepositoryLive),
      Effect.provide(ProjectionTurnRepositoryLive),
      Effect.provide(ProviderSessionRuntimeRepositoryLive),
    ),
    reactors: [
      automationScheduler,
      automationRunReactor,
      threadDeletionReactor,
      threadSnoozeReactor,
      usageLimitRecoveryReactor,
      usageLimitAccountSwitchReactor,
      providerSessionReaper,
      providerRuntimeReconciler,
      { start: () => keepAwake.start },
    ],
    subscriptionsScope,
  });
  runtimePipelineStarted = true;
  yield* readiness.markOrchestrationSubscriptionsReady;
  yield* readiness.markTerminalSubscriptionsReady;
  yield* recoverGitHandoffOperations((command) => orchestrationEngine.dispatch(command)).pipe(
    Effect.mapError(
      (cause) => new ServerLifecycleError({ operation: "recoverGitHandoffOperations", cause }),
    ),
  );
  const claimedResumeRecord = yield* claimQuitResumeRecordAtStartup;
  const quitResumeRecord =
    claimedResumeRecord.kind === "absent" ? inMemoryCrashResume : claimedResumeRecord;
  yield* runtimeStartup.markCommandReady;
  // Notify the desktop supervisor over IPC so it need not wait for the next /health poll.
  if (typeof process.send === "function") {
    try {
      process.send({ type: "synara:server:startup-ready", port: listeningPort });
    } catch {}
  }
  yield* resumeQuitInterruptedChats(quitResumeRecord).pipe(Effect.forkIn(subscriptionsScope));
  if (config.importThreadsFromHome) {
    // A first import of a few hundred threads dispatches for several seconds,
    // so it runs beside client commands instead of holding them back. Imported
    // threads reach connected clients through the normal live events. Shutdown
    // interrupts the fiber before the stamp is written, so the next launch
    // finishes the run. A failed import is logged and never affects startup.
    yield* importThreadsFromHome({
      sourceHomeDir: config.importThreadsFromHome,
      targetBaseDir: config.baseDir,
      targetStateDir: config.stateDir,
      targetAttachmentsDir: config.attachmentsDir,
    }).pipe(
      Effect.tap((result) => Effect.logInfo("thread home import finished", result)),
      Effect.catchCause((cause) => Effect.logWarning("thread home import failed", { cause })),
      Effect.forkIn(subscriptionsScope),
    );
  }

  yield* lifecycleEvents.publish({
    type: "welcome",
    payload: {
      cwd: config.cwd,
      homeDir: config.homeDir,
      chatWorkspaceRoot: config.chatWorkspaceRoot,
      studioWorkspaceRoot: config.studioWorkspaceRoot,
      groupsWorkspaceRoot: config.groupsWorkspaceRoot,
      projectName: config.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? config.cwd,
    },
  });
  yield* lifecycleEvents.publish({
    type: "ready",
    payload: { at: new Date().toISOString() },
  });

  if (!nodeServer) {
    return yield* new ServerLifecycleError({ operation: "httpServerListen" });
  }
  return nodeServer as http.Server;
});

export const ServerLive = Layer.effect(
  Server,
  Effect.gen(function* () {
    const shutdownController = yield* makeServerShutdownController();
    return {
      start: createEffectServer(shutdownController) as ServerShape["start"],
      stopSignal: shutdownController.stopSignal,
    } satisfies ServerShape;
  }),
);
