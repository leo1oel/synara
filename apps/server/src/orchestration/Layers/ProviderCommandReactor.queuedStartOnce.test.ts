import type { ProviderRuntimeEvent } from "@synara/contracts";
import { ThreadId } from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  asEventId,
  asMessageId,
  asTurnId,
  useProviderCommandReactorHarness,
  waitFor,
} from "../testing/providerCommandReactorHarness.ts";

type Step = "terminal" | "repeated terminal" | "restart";

function orderings<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    orderings([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}

// Approved plan for the v2.5.0 merge: a queued message starts at most once and in queue order,
// whatever order the live turn's terminal, a repeated terminal and a server restart arrive in.
describe("ProviderCommandReactor queued follow-ups", () => {
  const { createHarness, seedQueuedTurnBehindLiveTurn, settleLiveTurn } =
    useProviderCommandReactorHarness();

  it.each(
    orderings<Step>(["terminal", "repeated terminal", "restart"]).map((order) => [
      order.join(", then "),
      order,
    ]),
  )("starts each queued message once and in order after %s", async (_label, order) => {
    const harness = await createHarness();
    const threadId = ThreadId.makeUnsafe("thread-1");
    const liveTurnId = asTurnId("bounded-live");
    await seedQueuedTurnBehindLiveTurn(harness, {
      liveTurnId,
      messageId: asMessageId("bounded-first"),
      text: "first",
    });
    await seedQueuedTurnBehindLiveTurn(harness, {
      liveTurnId,
      messageId: asMessageId("bounded-second"),
      text: "second",
    });
    harness.sendTurn.mockImplementation(() => {
      harness.setRuntimeSessionTurnState({
        threadId: "thread-1",
        status: "running",
        activeTurnId: asTurnId("turn-1"),
      });
      return Effect.succeed({ threadId, turnId: asTurnId("turn-1") });
    });
    let drain = harness.drain;
    let terminals = 0;
    for (const step of order) {
      if (step === "restart") {
        const fresh = await harness.restartReactor();
        await fresh.start();
        drain = () => Effect.runPromise(fresh.reactor.drain);
      } else if (terminals === 0) {
        terminals += 1;
        await settleLiveTurn(harness, { turnId: liveTurnId, eventId: "bounded-terminal-0" });
      } else {
        terminals += 1;
        await harness.emitRuntimeEvent({
          type: "turn.completed",
          eventId: asEventId(`bounded-terminal-${terminals}`),
          provider: "codex",
          threadId,
          createdAt: new Date().toISOString(),
          turnId: liveTurnId,
          payload: { state: "completed" },
          providerRefs: {},
        } as ProviderRuntimeEvent);
      }
      await drain();
    }
    await waitFor(() => harness.sendTurn.mock.calls.length >= 1);
    await drain();
    expect(harness.sendTurn.mock.calls.map(([input]) => input.input)).toEqual(["first"]);

    await settleLiveTurn(harness, { turnId: asTurnId("turn-1"), eventId: "bounded-first-done" });
    await waitFor(() => harness.sendTurn.mock.calls.length >= 2);
    await drain();
    expect(harness.sendTurn.mock.calls.map(([input]) => input.input)).toEqual(["first", "second"]);
  });
});
