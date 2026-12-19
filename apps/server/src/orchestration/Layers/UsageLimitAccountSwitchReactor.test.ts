import {
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationThread,
  type ServerProviderStatus,
  type ServerSettings,
} from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { TestClock } from "effect/testing";
import { Duration, Effect, Layer, PubSub, Stream } from "effect";

import { ServerConfig } from "../../config.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { USAGE_LIMIT_CONTINUATION_TEXT } from "../accountSwitch.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import {
  ProviderCommandReactor,
  type ProviderCommandReactorShape,
} from "../Services/ProviderCommandReactor.ts";
import { UsageLimitAccountSwitchReactor } from "../Services/UsageLimitAccountSwitchReactor.ts";
import { UsageLimitRefusalFeed } from "../Services/UsageLimitRefusalFeed.ts";
import { UsageLimitRefusalFeedLive } from "./UsageLimitRefusalFeed.ts";
import { makeUsageLimitAccountSwitchReactorLive } from "./UsageLimitAccountSwitchReactor.ts";

// Intent: LATT-744's approved plan - a quota refusal moves the chat to the next signed-in
// account through the same-thread handoff, then sends the guarded continuation once.
const drain = Effect.gen(function* () {
  for (let i = 0; i < 80; i++) yield* Effect.yieldNow;
});

const threadId = ThreadId.makeUnsafe("switch-thread");
const refusedTurn = TurnId.makeUnsafe("refused-turn");
const now = () => new Date().toISOString();

function limitedThread(patch: Partial<OrchestrationThread> = {}): OrchestrationThread {
  return {
    id: threadId,
    projectId: ProjectId.makeUnsafe("switch-project"),
    title: "Limited chat",
    modelSelection: { provider: "codex", instanceId: "codex", model: "gpt-5-codex" },
    interactionMode: "default",
    runtimeMode: "full-access",
    branch: null,
    worktreePath: null,
    createdAt: now(),
    updatedAt: now(),
    latestTurn: {
      turnId: refusedTurn,
      state: "error",
      requestedAt: now(),
      startedAt: now(),
      completedAt: now(),
      assistantMessageId: null,
    },
    handoff: null,
    messages: [
      {
        id: MessageId.makeUnsafe("original-prompt"),
        role: "user",
        text: "Refactor the parser",
        turnId: refusedTurn,
        streaming: false,
        dispatchOrigin: "user",
        source: "native",
        createdAt: "2026-12-19T10:00:00.000Z",
        updatedAt: "2026-12-19T10:00:00.000Z",
      },
    ],
    session: {
      threadId,
      status: "error",
      providerName: "codex",
      providerInstanceId: "codex",
      runtimeMode: "full-access",
      activeTurnId: null,
      lastError: "Usage limit reached",
      updatedAt: now(),
    },
    activities: [],
    proposedPlans: [],
    checkpoints: [],
    deletedAt: null,
    ...patch,
  } as OrchestrationThread;
}

const instances = (...ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => [id, { driver: "codex", enabled: true, config: {} }]),
  ) as never;

const signedIn = (instanceId: string): ServerProviderStatus =>
  ({
    provider: "codex",
    driver: "codex",
    instanceId,
    status: "ready",
    available: true,
    authStatus: "authenticated",
    checkedAt: now(),
  }) as ServerProviderStatus;

const fixture = (
  initial: OrchestrationThread,
  options: {
    readonly settings?: Partial<ServerSettings>;
    readonly handoff?: "succeeds" | "fails";
    readonly handoffDelay?: Duration.Duration;
    readonly stopDuringHandoff?: boolean;
    readonly usedUp?: ReadonlyArray<string>;
    readonly deliveryBlocked?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const events = yield* PubSub.unbounded<OrchestrationEvent>();
    let model: OrchestrationReadModel = {
      snapshotSequence: 0,
      spaces: [],
      projects: [],
      threads: [initial],
      updatedAt: now(),
    };
    const commands: OrchestrationCommand[] = [];
    const publishActivity = (id: string) =>
      PubSub.publish(events, {
        type: "thread.activity-appended",
        sequence: (model = { ...model, snapshotSequence: model.snapshotSequence + 1 })
          .snapshotSequence,
        eventId: EventId.makeUnsafe(`event-${id}`),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: now(),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          threadId,
          activity: {
            id: EventId.makeUnsafe(id),
            tone: "info",
            kind: "provider.handoff",
            summary: "Handed off",
            payload: {},
            turnId: null,
            createdAt: now(),
          },
        },
      } as OrchestrationEvent);
    const stops: number[] = [];
    const engine = {
      getReadModel: () => Effect.sync(() => model),
      hasThreadStopAfter: (_threadId: string, sequence: number) =>
        Effect.succeed(stops.some((stop) => stop > sequence)),
      subscribeDomainEvents: Effect.map(PubSub.subscribe(events), (subscription) =>
        Stream.fromEffectRepeat(PubSub.take(subscription)),
      ),
      dispatch: (command: OrchestrationCommand) =>
        Effect.gen(function* () {
          commands.push(command);
          if (command.type === "thread.meta.update" && command.providerHandoff === true) {
            if (options.handoff !== "fails") {
              model = {
                ...model,
                threads: [
                  {
                    ...model.threads[0]!,
                    modelSelection: command.modelSelection!,
                    // The decider marks the turn cancelled on a selection change only when a wait or its source exists.
                    ...(model.threads[0]!.usageLimitRecovery ||
                    model.threads[0]!.usageLimitRecoverySource
                      ? { usageLimitRecoveryCancelledTurnId: refusedTurn }
                      : {}),
                  },
                ],
              };
            }
            if (options.stopDuringHandoff) stops.push(model.snapshotSequence + 1000);
            const publishOutcome = publishActivity(
              options.handoff === "fails"
                ? `provider-handoff-failed:${command.commandId}`
                : `provider-handoff:${command.commandId}`,
            );
            if (options.handoffDelay) {
              yield* Effect.sleep(options.handoffDelay).pipe(
                Effect.andThen(publishOutcome),
                Effect.forkDetach,
              );
            } else {
              yield* publishOutcome;
            }
          }
          if (command.type === "thread.usage-limit.cancel") {
            model = {
              ...model,
              threads: [
                {
                  ...model.threads[0]!,
                  usageLimitRecovery: null,
                  // The real decider marks the turn as stopped when it cancels an armed wait.
                  usageLimitRecoveryCancelledTurnId: refusedTurn,
                },
              ],
            };
          }
          return { sequence: model.snapshotSequence };
        }),
    } as unknown as OrchestrationEngineShape;
    const health = {
      getStatuses: Effect.succeed(["codex", "codex_work", "codex_spare"].map(signedIn)),
    } as never;
    const providerCommands = {
      listBlockingDeliveries: () =>
        Effect.succeed(options.deliveryBlocked ? [{ state: "uncertain" }] : []),
    } as unknown as ProviderCommandReactorShape;
    const layer = makeUsageLimitAccountSwitchReactorLive({
      readUsage: () =>
        Effect.succeed(
          (options.usedUp ?? []).map((instanceId) => ({
            provider: "codex" as const,
            instanceId,
            updatedAt: now(),
            usageLines: [],
            source: "test",
            limits: [{ window: "5h", usedPercent: 100 }],
          })),
        ),
    }).pipe(
      Layer.provide(Layer.succeed(OrchestrationEngineService, engine)),
      Layer.provide(Layer.succeed(ProviderHealth, health)),
      Layer.provide(Layer.succeed(ProviderCommandReactor, providerCommands)),
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), process.cwd()).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
      Layer.provideMerge(UsageLimitRefusalFeedLive),
      Layer.provideMerge(
        ServerSettingsService.layerTest({
          autoSwitchAccountOnUsageLimit: true,
          providerInstances: instances("codex_work", "codex_spare"),
          ...options.settings,
        }),
      ),
    );
    return { layer, commands, read: () => model.threads[0]! };
  });

const refuse = (instanceId = "codex") =>
  Effect.gen(function* () {
    const feed = yield* UsageLimitRefusalFeed;
    yield* feed.publish({
      threadId,
      turnId: refusedTurn,
      provider: "codex",
      providerInstanceId: instanceId,
    });
    yield* drain;
  });

it.effect("hands the chat to the next account, then sends one guarded continuation", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread());
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      const [handoff, turn, ...rest] = state.commands;
      assert.strictEqual(handoff?.type, "thread.meta.update");
      if (handoff?.type !== "thread.meta.update") return;
      assert.isTrue(handoff.providerHandoff);
      assert.strictEqual(handoff.providerHandoffReason, "usage-limit");
      assert.strictEqual(handoff.modelSelection?.instanceId, "codex_work");
      assert.strictEqual(handoff.modelSelection?.model, "gpt-5-codex");
      assert.strictEqual(turn?.type, "thread.turn.start");
      if (turn?.type !== "thread.turn.start") return;
      assert.strictEqual(turn.message.text, USAGE_LIMIT_CONTINUATION_TEXT);
      assert.strictEqual(turn.dispatchOrigin, "automation");
      assert.strictEqual(rest.length, 0);
      assert.notInclude(turn.message.text, "Refactor the parser");
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("does nothing while the setting is off", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), {
      settings: { autoSwitchAccountOnUsageLimit: false },
    });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.strictEqual(state.commands.length, 0);
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("leaves the chat to the existing wait when every other account is used up", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), { usedUp: ["codex_work", "codex_spare"] });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.strictEqual(state.commands.length, 0);
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("skips an account at 100% and takes the next one", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), { usedUp: ["codex_work"] });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      const handoff = state.commands[0];
      assert.strictEqual(
        handoff?.type === "thread.meta.update" ? handoff.modelSelection?.instanceId : null,
        "codex_spare",
      );
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("does not return to an account that refused earlier in the chain", () =>
  Effect.gen(function* () {
    const initial = limitedThread({
      modelSelection: { provider: "codex", instanceId: "codex_work", model: "gpt-5-codex" },
      messages: [
        {
          id: MessageId.makeUnsafe("original-prompt"),
          role: "user",
          text: "Refactor the parser",
          turnId: refusedTurn,
          streaming: false,
          dispatchOrigin: "user",
          source: "native",
          createdAt: "2026-12-19T10:00:00.000Z",
          updatedAt: "2026-12-19T10:00:00.000Z",
        },
      ],
      activities: [
        {
          id: EventId.makeUnsafe("provider-handoff:earlier"),
          tone: "info",
          kind: "provider.handoff",
          summary: "Handed off",
          payload: {
            sourceModelSelection: { provider: "codex", instanceId: "codex", model: "gpt-5-codex" },
          },
          turnId: null,
          createdAt: "2026-12-19T10:05:00.000Z",
        },
      ],
    });
    const state = yield* fixture(initial);
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse("codex_work");
      const handoff = state.commands[0];
      assert.strictEqual(
        handoff?.type === "thread.meta.update" ? handoff.modelSelection?.instanceId : null,
        "codex_spare",
      );
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

for (const [name, patch] of [
  ["a pending approval", { hasPendingApprovals: true }],
  ["a pending question", { hasPendingUserInput: true }],
  ["a stopped turn", { usageLimitRecoveryCancelledTurnId: refusedTurn }],
  [
    "a newer turn",
    { latestTurn: { ...limitedThread().latestTurn!, turnId: TurnId.makeUnsafe("newer") } },
  ],
  ["an archived chat", { archivedAt: now() }],
] as const) {
  it.effect(`blocks a switch on ${name}`, () =>
    Effect.gen(function* () {
      const state = yield* fixture(limitedThread(patch as Partial<OrchestrationThread>));
      yield* Effect.gen(function* () {
        yield* (yield* UsageLimitAccountSwitchReactor).start();
        yield* refuse();
        assert.strictEqual(state.commands.length, 0);
      }).pipe(Effect.provide(state.layer), Effect.scoped);
    }),
  );
}

it.effect("blocks a switch on an uncertain delivery", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), { deliveryBlocked: true });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.strictEqual(state.commands.length, 0);
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("sends no continuation and keeps the armed wait when the handoff fails", () =>
  Effect.gen(function* () {
    const wait = {
      id: "usage-limit:armed",
      turnId: refusedTurn,
      resetAt: new Date(Date.now() + 3_600_000).toISOString(),
      autoResume: true as const,
      state: "waiting" as const,
      provider: "codex",
      providerInstanceId: "codex",
      model: "gpt-5-codex",
      bindingKey: "binding",
      policyEpoch: 0,
    };
    const state = yield* fixture(limitedThread({ usageLimitRecovery: wait }), {
      handoff: "fails",
    });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.deepStrictEqual(
        state.commands.map((command) => command.type),
        ["thread.meta.update"],
      );
      assert.isNotNull(state.read().usageLimitRecovery);
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

// Intent: LATT-744 - a Stop pressed while the target account starts must keep the continuation back.
it.effect("sends no continuation when the person presses Stop while the target starts", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), { stopDuringHandoff: true });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.deepStrictEqual(
        state.commands.map((command) => command.type),
        ["thread.meta.update"],
      );
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

// The handoff may take most of the provider command timeout (120 s) to start the target.
it.effect("still continues when the handoff lands after 100 seconds", () =>
  Effect.gen(function* () {
    const state = yield* fixture(limitedThread(), { handoffDelay: Duration.seconds(100) });
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      yield* TestClock.adjust(Duration.seconds(101));
      yield* drain;
      assert.deepStrictEqual(
        state.commands.map((command) => command.type),
        ["thread.meta.update", "thread.turn.start"],
      );
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);

it.effect("cancels the wait armed on the refusing account once the switch lands", () =>
  Effect.gen(function* () {
    const wait = {
      id: "usage-limit:armed",
      turnId: refusedTurn,
      resetAt: new Date(Date.now() + 3_600_000).toISOString(),
      autoResume: true as const,
      state: "waiting" as const,
      provider: "codex",
      providerInstanceId: "codex",
      model: "gpt-5-codex",
      bindingKey: "binding",
      policyEpoch: 0,
    };
    const state = yield* fixture(limitedThread({ usageLimitRecovery: wait }));
    yield* Effect.gen(function* () {
      yield* (yield* UsageLimitAccountSwitchReactor).start();
      yield* refuse();
      assert.deepStrictEqual(
        state.commands.map((command) => command.type),
        ["thread.meta.update", "thread.usage-limit.cancel", "thread.turn.start"],
      );
      assert.isNull(state.read().usageLimitRecovery);
    }).pipe(Effect.provide(state.layer), Effect.scoped);
  }),
);
