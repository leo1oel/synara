import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";

import { CLAUDE_SPARE_IDLE_TIMEOUT, makeSpareProcessSlot } from "./claudeSpareProcess.ts";

const EVENTS = [
  "request-a",
  "request-b",
  "request-a-then-change",
  "change",
  "wait-5-minutes",
  "spare-dies",
] as const;
type Event = (typeof EVENTS)[number];

interface FakeProcess {
  readonly key: string;
  inputs: number;
  exited: boolean;
  closed: boolean;
}

const BOUND = 5;

function sequences(length: number): ReadonlyArray<ReadonlyArray<Event>> {
  return length === 0
    ? [[]]
    : sequences(length - 1).flatMap((head) => EVENTS.map((event) => [...head, event]));
}

const runSequence = (events: ReadonlyArray<Event>) =>
  Effect.gen(function* () {
    const server = yield* Scope.make();
    const processes: FakeProcess[] = [];
    const slot = yield* makeSpareProcessSlot<FakeProcess>({
      idleTimeout: CLAUDE_SPARE_IDLE_TIMEOUT,
      isAlive: (process) => Effect.succeed(!process.exited && !process.closed),
    }).pipe(Scope.provide(server));
    const start = (key: string) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const process = { key, inputs: 0, exited: false, closed: false };
          processes.push(process);
          return process;
        }),
        (process) => Effect.sync(() => void (process.closed = true)),
      );
    /** The spare the rules say must be waiting: its account and model, and idle minutes. */
    let expected = null as { key: string; minutes: number; exited: boolean } | null;

    const request = (key: string, changesMidway: boolean) =>
      Effect.gen(function* () {
        const since = yield* slot.generation;
        const leased = yield* slot.take(Effect.succeed(key));
        const usable = expected !== null && expected.key === key && !expected.exited;
        assert.strictEqual(
          leased !== null,
          usable,
          "a matching live spare, and only that, is used",
        );
        expected = null;
        const scope = leased?.scope ?? (yield* Scope.make());
        const process = leased?.process ?? (yield* start(key).pipe(Scope.provide(scope)));
        assert.strictEqual(process.key, key);
        assert.isFalse(process.closed);
        process.inputs += 1;
        if (changesMidway) yield* slot.close;
        yield* Scope.close(scope, Exit.void);
        yield* slot.refill(key, since, start(key));
        if (!changesMidway) expected = { key, minutes: 0, exited: false };
      });

    for (const event of events) {
      if (event === "request-a") yield* request("a", false);
      else if (event === "request-b") yield* request("b", false);
      else if (event === "request-a-then-change") yield* request("a", true);
      else if (event === "change") {
        yield* slot.close;
        expected = null;
      } else if (event === "spare-dies") {
        const waiting = processes.find((process) => !process.closed);
        if (waiting) waiting.exited = true;
        if (expected) expected.exited = true;
      } else {
        yield* TestClock.adjust("5 minutes");
        if (expected) {
          expected.minutes += 5;
          if (expected.minutes >= 10) expected = null;
        }
      }
      const open = processes.filter((process) => !process.closed);
      assert.strictEqual(open.length, expected === null ? 0 : 1, events.join(" "));
      assert.isTrue(
        open.every((process) => process.inputs === 0),
        "a waiting process read nothing",
      );
    }

    yield* Scope.close(server, Exit.void);
    assert.isTrue(
      processes.every((process) => process.closed && process.inputs <= 1),
      events.join(" "),
    );
  });

describe("makeSpareProcessSlot", () => {
  it.effect("judges a spare by the login read at the handover, not at the request", () =>
    Effect.gen(function* () {
      const slot = yield* makeSpareProcessSlot<string>({
        idleTimeout: CLAUDE_SPARE_IDLE_TIMEOUT,
        isAlive: () => Effect.succeed(true),
      });
      const started = yield* Deferred.make<void>();
      const refill = yield* slot
        .refill("a", yield* slot.generation, Deferred.await(started).pipe(Effect.as("spare")))
        .pipe(Effect.forkChild({ startImmediately: true }));
      let login = "a";
      const waiting = yield* slot
        .take(Effect.sync(() => login))
        .pipe(Effect.forkChild({ startImmediately: true }));
      login = "b";
      yield* Deferred.succeed(started, undefined);
      yield* Fiber.join(refill);
      assert.isNull(yield* Fiber.join(waiting));
    }),
  );

  it.effect("lets a request be cancelled while it waits behind a refill", () =>
    Effect.gen(function* () {
      const slot = yield* makeSpareProcessSlot<string>({
        idleTimeout: CLAUDE_SPARE_IDLE_TIMEOUT,
        isAlive: () => Effect.succeed(true),
      });
      const started = yield* Deferred.make<void>();
      const refill = yield* slot
        .refill("a", yield* slot.generation, Deferred.await(started).pipe(Effect.as("spare")))
        .pipe(Effect.forkChild({ startImmediately: true }));
      const waiting = yield* slot
        .take(Effect.succeed("a"))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Fiber.interrupt(waiting);
      yield* Deferred.succeed(started, undefined);
      yield* Fiber.join(refill);
      assert.strictEqual((yield* slot.take(Effect.succeed("a")))?.process, "spare");
    }),
  );

  it.effect(`holds for every order of up to ${BOUND} events`, () =>
    Effect.forEach(sequences(BOUND), runSequence, { discard: true }),
  );
});
