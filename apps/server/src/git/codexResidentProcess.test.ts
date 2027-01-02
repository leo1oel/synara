import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";

import { CODEX_RESIDENT_IDLE_TIMEOUT, makeResidentProcessSlot } from "./codexResidentProcess.ts";

const EVENTS = [
  "request-a",
  "request-b",
  "oldest-answers",
  "change",
  "wait-5-minutes",
  "process-dies",
  "exit-noticed",
] as const;
type Event = (typeof EVENTS)[number];

interface FakeProcess {
  readonly key: string;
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
    const slot = yield* makeResidentProcessSlot<FakeProcess>({
      idleTimeout: CODEX_RESIDENT_IDLE_TIMEOUT,
      isUsable: (process) => Effect.succeed(!process.exited && !process.closed),
    }).pipe(Scope.provide(server));
    const start = (key: string) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const process = { key, exited: false, closed: false };
          processes.push(process);
          return process;
        }),
        (process) => Effect.sync(() => void (process.closed = true)),
      );
    const running: Array<{
      process: FakeProcess;
      answer: Deferred.Deferred<void>;
      fiber: Fiber.Fiber<void>;
    }> = [];
    /** The process the rules say takes the next matching request, and its idle minutes. */
    let current = null as { process: FakeProcess; minutes: number } | null;

    for (const event of events) {
      if (event === "request-a" || event === "request-b") {
        const key = event.slice(-1);
        const reused =
          current !== null && current.process.key === key && !current.process.exited
            ? current.process
            : null;
        const started = processes.length;
        const taken = yield* Deferred.make<FakeProcess>();
        const answer = yield* Deferred.make<void>();
        const fiber = yield* slot
          .use(key, start(key), (process) =>
            Deferred.succeed(taken, process).pipe(Effect.andThen(Deferred.await(answer))),
          )
          .pipe(Effect.forkChild);
        const process = yield* Deferred.await(taken);
        if (reused) {
          assert.strictEqual(process, reused, "a matching live process is reused");
        } else {
          assert.strictEqual(processes.length, started + 1, "otherwise a new one is started");
          assert.strictEqual(processes.at(-1), process);
        }
        assert.isFalse(process.exited || process.closed, "a dead process takes no request");
        assert.strictEqual(process.key, key);
        running.push({ process, answer, fiber });
        current = { process, minutes: 0 };
      } else if (event === "oldest-answers") {
        const oldest = running.shift();
        if (oldest) {
          yield* Deferred.succeed(oldest.answer, undefined);
          yield* Fiber.join(oldest.fiber);
          if (current?.process === oldest.process && oldest.process.exited) current = null;
        }
      } else if (event === "change") {
        yield* slot.close;
        current = null;
      } else if (event === "process-dies") {
        if (current) current.process.exited = true;
      } else if (event === "exit-noticed") {
        yield* slot.prune;
        if (current?.process.exited) current = null;
      } else {
        yield* TestClock.adjust("5 minutes");
        if (current && !running.some((request) => request.process === current?.process)) {
          current.minutes += 5;
          if (current.minutes >= 10) current = null;
        }
      }
      const expected = new Set(running.map((request) => request.process));
      if (current) expected.add(current.process);
      assert.deepStrictEqual(
        processes.filter((process) => !process.closed),
        processes.filter((process) => expected.has(process)),
        events.join(" "),
      );
    }

    yield* Scope.close(server, Exit.void);
    assert.isTrue(
      processes.every((process) => process.closed),
      events.join(" "),
    );
    yield* Effect.forEach(running, (request) => Fiber.interrupt(request.fiber), { discard: true });
  });

describe("makeResidentProcessSlot", () => {
  it.effect("lets a request be cancelled while it waits behind a start", () =>
    Effect.gen(function* () {
      const slot = yield* makeResidentProcessSlot<string>({
        idleTimeout: CODEX_RESIDENT_IDLE_TIMEOUT,
        isUsable: () => Effect.succeed(true),
      });
      const started = yield* Deferred.make<void>();
      const first = yield* slot
        .use("a", Deferred.await(started).pipe(Effect.as("process")), Effect.succeed)
        .pipe(Effect.forkChild({ startImmediately: true }));
      let ran = false;
      const waiting = yield* slot
        .use("a", Effect.succeed("other"), () => Effect.sync(() => void (ran = true)))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Fiber.interrupt(waiting);
      yield* Deferred.succeed(started, undefined);
      assert.strictEqual(yield* Fiber.join(first), "process");
      assert.isFalse(ran);
    }),
  );

  it.effect(`holds for every order of up to ${BOUND} events`, () =>
    Effect.forEach(sequences(BOUND), runSequence, { discard: true }),
  );
});
