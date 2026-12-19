import {
  CommandId,
  MessageId,
  type OrchestrationThread,
  type ServerProviderUsageSnapshot,
} from "@synara/contracts";
import { deriveProviderInstances } from "@synara/shared/providerInstances";
import { Cause, Duration, Effect, Layer, Option, Stream } from "effect";

import { ServerConfig } from "../../config.ts";
import { listProviderUsage } from "../../providerUsage/index.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  ACCOUNT_SWITCH_PROVIDERS,
  USAGE_LIMIT_CONTINUATION_TEXT,
  accountSwitchChain,
  accountSwitchModelSelection,
  selectSwitchTarget,
} from "../accountSwitch.ts";
import { threadHasInFlightTurn, threadTurnWasStopped } from "../commandInvariants.ts";
import { isExpiredSidechat } from "../sidechatLifecycle.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProviderCommandReactor } from "../Services/ProviderCommandReactor.ts";
import {
  UsageLimitAccountSwitchReactor,
  type UsageLimitAccountSwitchReactorShape,
} from "../Services/UsageLimitAccountSwitchReactor.ts";
import { PROVIDER_COMMAND_EVENT_TIMEOUT } from "./ProviderCommandReactor.ts";
import {
  UsageLimitRefusalFeed,
  type UsageLimitRefusal,
} from "../Services/UsageLimitRefusalFeed.ts";

// Reading usage can reach the network and the keychain; an unreadable snapshot counts as usable.
const USAGE_READ_TIMEOUT = Duration.seconds(8);
// The handoff gives up at 0.9x the provider command timeout, then restores the source account and
// records its outcome outside that deadline; waiting less would abandon a handoff that still lands.
const HANDOFF_OUTCOME_TIMEOUT = Duration.sum(PROVIDER_COMMAND_EVENT_TIMEOUT, Duration.seconds(30));

type ReadUsage = (
  provider: string,
) => Effect.Effect<ReadonlyArray<ServerProviderUsageSnapshot> | null>;

export interface UsageLimitAccountSwitchOptions {
  readonly readUsage?: ReadUsage;
}

export const makeUsageLimitAccountSwitchReactorLive = (
  options: UsageLimitAccountSwitchOptions = {},
) =>
  Layer.effect(
    UsageLimitAccountSwitchReactor,
    Effect.gen(function* () {
      const engine = yield* OrchestrationEngineService;
      const serverSettings = yield* ServerSettingsService;
      const health = yield* ProviderHealth;
      const feed = yield* UsageLimitRefusalFeed;
      const serverConfig = yield* ServerConfig;
      const providerCommands = yield* Effect.serviceOption(ProviderCommandReactor);

      const readUsage: ReadUsage =
        options.readUsage ??
        ((provider) =>
          listProviderUsage({ provider: provider as never, excludeProviders: [] }).pipe(
            Effect.provideService(ServerConfig, serverConfig),
            Effect.provideService(ServerSettingsService, serverSettings),
            Effect.timeoutOption(USAGE_READ_TIMEOUT),
            Effect.map((result) => Option.getOrNull(result)),
            Effect.catch(() => Effect.succeed(null)),
          ));

      const findThread = (threadId: string) =>
        engine
          .getReadModel()
          .pipe(Effect.map((model) => model.threads.find((entry) => entry.id === threadId)));

      // Same guards as the wait-for-reset resume, plus: the thread must still be on the refusing account.
      const blockedReason = (
        thread: OrchestrationThread | undefined,
        refusal: UsageLimitRefusal,
      ): string | null => {
        if (!thread) return "missing";
        if (thread.deletedAt != null || thread.archivedAt != null) return "archived";
        if (thread.settledAt != null || thread.parentThreadId != null) return "not-primary";
        if (isExpiredSidechat(thread) || thread.interactionMode === "plan") return "mode";
        if (thread.latestTurn?.turnId !== refusal.turnId || thread.latestTurn.state !== "error")
          return "turn-replaced";
        if (threadTurnWasStopped(thread, refusal.turnId)) return "stopped";
        if (threadHasInFlightTurn(thread)) return "in-flight";
        if (thread.hasPendingApprovals || thread.hasPendingUserInput) return "pending-request";
        if (thread.claudeCacheReview != null) return "cache-review";
        if (
          thread.modelSelection.provider !== refusal.provider ||
          (thread.modelSelection.instanceId ?? thread.modelSelection.provider) !==
            refusal.providerInstanceId
        )
          return "account-changed";
        return null;
      };

      const hasUncertainDelivery = (threadId: string) =>
        Option.isNone(providerCommands)
          ? Effect.succeed(false)
          : providerCommands.value.listBlockingDeliveries({ threadId, limit: 1 }).pipe(
              Effect.map((deliveries) => deliveries.length > 0),
              Effect.catch(() => Effect.succeed(true)),
            );

      const handle = Effect.fnUntraced(function* (refusal: UsageLimitRefusal) {
        const settings = yield* serverSettings.getSettings;
        if (
          !settings.autoSwitchAccountOnUsageLimit ||
          !ACCOUNT_SWITCH_PROVIDERS.has(refusal.provider)
        )
          return;
        const model = yield* engine.getReadModel();
        const thread = model.threads.find((entry) => entry.id === refusal.threadId);
        if (blockedReason(thread, refusal) !== null || !thread) return;
        const checkedAtSequence = model.snapshotSequence;
        if (yield* hasUncertainDelivery(thread.id)) return;

        const refused = accountSwitchChain(thread, refusal.providerInstanceId);
        const [statuses, usage] = yield* Effect.all(
          [health.getStatuses, readUsage(refusal.provider)],
          {
            concurrency: 2,
          },
        );
        const targetInstanceId = selectSwitchTarget({
          provider: refusal.provider,
          refused,
          instances: deriveProviderInstances(settings),
          statuses,
          usage,
        });
        // Every account is out: leave the thread to the wait-for-reset path.
        if (targetInstanceId === null) return;

        const switchId = crypto.randomUUID();
        const handoffCommandId = `server:account-switch:${switchId}`;
        const targetSelection = accountSwitchModelSelection(
          thread.modelSelection,
          targetInstanceId,
          statuses.find((status) => status.instanceId === targetInstanceId),
        );
        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const events = yield* engine.subscribeDomainEvents;
            yield* engine.dispatch({
              type: "thread.meta.update",
              commandId: CommandId.makeUnsafe(handoffCommandId),
              threadId: thread.id,
              modelSelection: targetSelection,
              expectedModelSelection: thread.modelSelection,
              providerHandoff: true,
              providerHandoffReason: "usage-limit",
            });
            const successId = `provider-handoff:${handoffCommandId}`;
            const failureId = `provider-handoff-failed:${handoffCommandId}`;
            const head = yield* events.pipe(
              Stream.filter(
                (event) =>
                  event.type === "thread.activity-appended" &&
                  (event.payload.activity.id === successId ||
                    event.payload.activity.id === failureId),
              ),
              Stream.runHead,
              Effect.timeoutOption(HANDOFF_OUTCOME_TIMEOUT),
            );
            return Option.flatten(head).pipe(
              Option.map((event) =>
                event.type === "thread.activity-appended" && event.payload.activity.id === successId
                  ? ("switched" as const)
                  : ("failed" as const),
              ),
              Option.getOrElse(() => "failed" as const),
            );
          }),
        );
        // A failed handoff restores the refusing account, so its wait-for-reset recovery stays armed.
        if (outcome !== "switched") return;

        const moved = yield* findThread(thread.id);
        if (moved?.usageLimitRecovery?.turnId === refusal.turnId) {
          yield* engine
            .dispatch({
              type: "thread.usage-limit.cancel",
              commandId: CommandId.makeUnsafe(`server:account-switch-cancel:${switchId}`),
              threadId: thread.id,
              recoveryId: moved.usageLimitRecovery.id,
              createdAt: new Date().toISOString(),
            })
            .pipe(Effect.catch(() => Effect.void));
        }

        // The thread's cancelled-turn marker cannot tell a Stop from the recovery cancelling itself on the
        // handoff's selection change, so Stop is read from the event log instead.
        const stoppedDuringHandoff =
          engine.hasThreadStopAfter === undefined
            ? false
            : yield* engine
                .hasThreadStopAfter(thread.id, checkedAtSequence, refusal.turnId)
                .pipe(Effect.catch(() => Effect.succeed(true)));
        if (stoppedDuringHandoff) return;

        // The person may have answered or switched again while the target started.
        const current = yield* findThread(thread.id);
        if (
          !current ||
          current.deletedAt != null ||
          current.archivedAt != null ||
          current.latestTurn?.turnId !== refusal.turnId ||
          threadHasInFlightTurn(current) ||
          current.hasPendingApprovals ||
          current.hasPendingUserInput ||
          current.claudeCacheReview != null ||
          (current.modelSelection.instanceId ?? current.modelSelection.provider) !==
            targetInstanceId ||
          (yield* hasUncertainDelivery(current.id))
        )
          return;
        yield* engine
          .dispatch({
            type: "thread.turn.start",
            commandId: CommandId.makeUnsafe(`server:account-switch-continue:${switchId}`),
            threadId: current.id,
            message: {
              messageId: MessageId.makeUnsafe(`account-switch:${switchId}`),
              role: "user",
              text: USAGE_LIMIT_CONTINUATION_TEXT,
              attachments: [],
            },
            dispatchOrigin: "automation",
            dispatchMode: "queue",
            runtimeMode: current.runtimeMode,
            interactionMode: current.interactionMode,
            createdAt: new Date().toISOString(),
          })
          .pipe(
            Effect.catchTags({
              OrchestrationCommandInvariantError: () => Effect.void,
              OrchestrationCommandPreviouslyRejectedError: () => Effect.void,
              OrchestrationCommandIdentityCollisionError: () => Effect.void,
            }),
          );
      });

      const start: UsageLimitAccountSwitchReactorShape["start"] = () =>
        Effect.gen(function* () {
          const refusals = yield* feed.subscribe;
          const inFlight = new Set<string>();
          yield* refusals.pipe(
            Stream.runForEach((refusal) => {
              if (inFlight.has(refusal.threadId)) return Effect.void;
              inFlight.add(refusal.threadId);
              return handle(refusal).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning("usage-limit account switch failed", {
                        threadId: refusal.threadId,
                        cause: Cause.pretty(cause),
                      }),
                ),
                Effect.ensuring(Effect.sync(() => inFlight.delete(refusal.threadId))),
                Effect.forkScoped,
                Effect.asVoid,
              );
            }),
            Effect.forkScoped,
          );
        });

      return { start } satisfies UsageLimitAccountSwitchReactorShape;
    }),
  );

export const UsageLimitAccountSwitchReactorLive = makeUsageLimitAccountSwitchReactorLive();
