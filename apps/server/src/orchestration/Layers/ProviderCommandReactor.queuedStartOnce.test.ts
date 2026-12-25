import type { ProviderRuntimeEvent } from "@synara/contracts";
import { CommandId, ThreadId } from "@synara/contracts";
import { Deferred, Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PersistenceSqlError } from "../../persistence/Errors.ts";
import {
  asEventId,
  asMessageId,
  asTurnId,
  useProviderCommandReactorHarness,
  waitFor,
} from "../testing/providerCommandReactorHarness.ts";

type Disturbance = "repeated terminal" | "restart";
type Moment = "before the terminal" | "while the start is in flight" | "after the start";

const repeats = [undefined, "while the start is in flight", "after the start"] as const;
const restarts = [undefined, "before the terminal", ...repeats.slice(1)] as const;

const cases = repeats.flatMap((repeat) =>
  restarts.flatMap((restart) =>
    [false, true].flatMap((writeFails) => {
      const orders: Disturbance[][] =
        repeat && repeat === restart
          ? [
              ["repeated terminal", "restart"],
              ["restart", "repeated terminal"],
            ]
          : [["repeated terminal", "restart"]];
      return orders.map((order) => {
        const at = { "repeated terminal": repeat, restart };
        const steps = order.flatMap((disturbance) =>
          at[disturbance] ? [{ disturbance, moment: at[disturbance] as Moment }] : [],
        );
        const label = [
          ...steps.map(({ disturbance, moment }) => `${disturbance} ${moment}`),
          ...(writeFails ? ["one failed promotion write"] : []),
        ].join(", ");
        return [label || "nothing else", { steps, writeFails }] as const;
      });
    }),
  ),
);

describe("ProviderCommandReactor queued follow-ups", () => {
  const {
    createHarness,
    readHarnessThread,
    seedQueuedTurnBehindLiveTurn,
    setHarnessSession,
    settleLiveTurn,
  } = useProviderCommandReactorHarness();

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["already queued behind it", "sent after the refusal"] as const)(
    "refuses a saved /swarm once this host turns Swarm off and starts a follow-up %s",
    async (followUp) => {
      const harness = await createHarness();
      const threadId = ThreadId.makeUnsafe("thread-1");
      const liveTurnId = asTurnId("live");
      const seed = (messageId: string, text: string) =>
        seedQueuedTurnBehindLiveTurn(harness, {
          liveTurnId,
          messageId: asMessageId(messageId),
          text,
        });
      await seed("saved-swarm", "/swarm ship it");
      if (followUp === "already queued behind it") await seed("ordinary", "ordinary follow-up");
      vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
      // Ingestion, absent from this harness, projects the chat ready when its turn completes.
      await setHarnessSession(harness, {
        commandId: "cmd-live-completed",
        status: "ready",
        at: new Date().toISOString(),
      });

      await settleLiveTurn(harness, { turnId: liveTurnId, eventId: "live-terminal" });
      const refusals = async () =>
        (await readHarnessThread(harness))!.activities.filter(
          ({ kind }) => kind === "provider.turn.start.failed",
        );
      await waitFor(async () => (await refusals()).length === 1);
      await harness.drain();
      if (followUp === "sent after the refusal") {
        expect((await readHarnessThread(harness))!.session?.status).toBe("ready");
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.turn.start",
            commandId: CommandId.makeUnsafe("cmd-ordinary"),
            threadId,
            message: {
              messageId: asMessageId("ordinary"),
              role: "user",
              text: "ordinary follow-up",
              attachments: [],
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            createdAt: new Date().toISOString(),
          }),
        );
      }
      await waitFor(() => harness.sendTurn.mock.calls.length > 0);
      await harness.drain();

      expect(harness.sendTurn.mock.calls.map(([input]) => input.input)).toEqual([
        "ordinary follow-up",
      ]);
      expect((await readHarnessThread(harness))!.messages.map((message) => message.text)).toContain(
        "/swarm ship it",
      );
      expect(await refusals()).toMatchObject([
        { payload: { messageId: "saved-swarm", detail: "Swarms are unavailable on this host." } },
      ]);
    },
  );

  it("sends a follow-up after refusing a saved /swarm with no running provider", async () => {
    const harness = await createHarness();
    const threadId = ThreadId.makeUnsafe("thread-1");
    await seedQueuedTurnBehindLiveTurn(harness, {
      liveTurnId: asTurnId("live"),
      messageId: asMessageId("saved-swarm"),
      text: "/swarm ship it",
    });
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    // A restart leaves the chat stopped with no provider behind it.
    await setHarnessSession(harness, {
      commandId: "cmd-stopped-by-restart",
      status: "stopped",
      at: new Date().toISOString(),
    });
    await Effect.runPromise(harness.stopSession({ threadId }));
    const restarted = await harness.restartReactor();
    await restarted.start();
    await waitFor(async () =>
      (await readHarnessThread(harness))!.activities.some(
        ({ kind }) => kind === "provider.turn.start.failed",
      ),
    );
    await Effect.runPromise(restarted.reactor.drain);
    // Any status that reads as closed in the browser keeps its queued follow-ups waiting.
    expect((await readHarnessThread(harness))!.session?.status).toBe("ready");

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.makeUnsafe("cmd-ordinary"),
        threadId,
        message: {
          messageId: asMessageId("ordinary"),
          role: "user",
          text: "ordinary follow-up",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      }),
    );
    await waitFor(() => harness.sendTurn.mock.calls.length > 0);
    await Effect.runPromise(restarted.reactor.drain);

    expect(harness.sendTurn.mock.calls.map(([input]) => input.input)).toEqual([
      "ordinary follow-up",
    ]);
  });

  it.each(cases)(
    "starts each queued message at most once and in order with %s",
    async (_label, { steps, writeFails }) => {
      const harness = await createHarness();
      const threadId = ThreadId.makeUnsafe("thread-1");
      const liveTurnId = asTurnId("live");
      await seedQueuedTurnBehindLiveTurn(harness, {
        liveTurnId,
        messageId: asMessageId("first"),
        text: "first",
      });
      await seedQueuedTurnBehindLiveTurn(harness, {
        liveTurnId,
        messageId: asMessageId("second"),
        text: "second",
      });
      const started = () => harness.sendTurn.mock.calls.map(([input]) => input.input);
      const firstStart = Deferred.makeUnsafe<void>();
      harness.sendTurn.mockImplementation(() => {
        const turnId = asTurnId(`turn-${harness.sendTurn.mock.calls.length}`);
        const accepted =
          harness.sendTurn.mock.calls.length === 1 ? Deferred.await(firstStart) : Effect.void;
        return accepted.pipe(
          Effect.map(() => {
            harness.setRuntimeSessionTurnState({
              threadId: "thread-1",
              status: "running",
              activeTurnId: turnId,
            });
            return { threadId, turnId };
          }),
        );
      });
      if (writeFails) {
        vi.spyOn(harness.queuedTurnPromotionRepository, "markPromoted").mockReturnValueOnce(
          Effect.fail(
            new PersistenceSqlError({
              operation: "QueuedTurnPromotion.markPromoted",
              detail: "transient",
            }),
          ),
        );
      }

      let drain = harness.drain;
      const disturb = async (moment: Moment) => {
        for (const step of steps) {
          if (step.moment !== moment) continue;
          if (step.disturbance === "restart") {
            const fresh = await harness.restartReactor();
            // Recovery waits out the 30 s lease a dead server left on the start it was sending.
            await Effect.runPromise(harness.sql`
              UPDATE orchestration_event_deliveries
              SET claim_expires_at = '2020-01-01T00:00:00.000Z' WHERE state = 'inflight'
            `);
            await fresh.start();
            drain = () => Effect.runPromise(fresh.reactor.drain);
          } else {
            await harness.emitRuntimeEvent({
              type: "turn.completed",
              eventId: asEventId("live-terminal-repeated"),
              provider: "codex",
              threadId,
              createdAt: new Date().toISOString(),
              turnId: liveTurnId,
              payload: { state: "completed" },
              providerRefs: {},
            } as ProviderRuntimeEvent);
          }
        }
      };

      await disturb("before the terminal");
      await settleLiveTurn(harness, { turnId: liveTurnId, eventId: "live-terminal" });
      await waitFor(() => started().length >= 1);
      await disturb("while the start is in flight");
      await Effect.runPromise(Deferred.succeed(firstStart, undefined));
      await drain();
      await disturb("after the start");
      await drain();
      expect(started()).toEqual(["first"]);

      await settleLiveTurn(harness, { turnId: asTurnId("turn-1"), eventId: "first-terminal" });
      const cutOff = steps.some(
        ({ disturbance, moment }) =>
          disturbance === "restart" && moment === "while the start is in flight",
      );
      if (cutOff) {
        await waitFor(async () =>
          (await readHarnessThread(harness))!.activities.some(
            ({ kind }) => kind === "provider.turn.start.failed",
          ),
        );
      } else {
        await waitFor(() => started().length >= 2);
      }
      await drain();
      expect(started()).toEqual(cutOff ? ["first"] : ["first", "second"]);
    },
  );
});
