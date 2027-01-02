import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import { makeCodexAppServerTextClient } from "./codexAppServerTextClient.ts";

interface Call {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, any>;
}

/** An app-server whose replies the test sends by hand. */
const makeFakeServer = Effect.gen(function* () {
  const stdin = yield* Queue.unbounded<Uint8Array>();
  const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const seen: Call[] = [];
  const loaded = new Set<string>();
  const state = {
    unusable: 0,
    terminated: 0,
    exits: true,
    unloads: true,
    threads: 0,
    pages: 1,
  };
  const write = (line: string) => Queue.offer(stdout, new TextEncoder().encode(`${line}\n`));
  const say = (message: object) => write(JSON.stringify(message));

  yield* Queue.take(stdin).pipe(
    Effect.flatMap((chunk) => {
      const message = JSON.parse(new TextDecoder().decode(chunk)) as Call;
      if (message.id === undefined) return Effect.void;
      seen.push(message);
      const reply = (result: object) => say({ id: message.id, result });
      if (message.method === "initialize") return reply({});
      if (message.method === "thread/unsubscribe") {
        if (state.unloads) loaded.delete(message.params.threadId);
        return reply({});
      }
      if (message.method === "thread/loaded/list") {
        return reply(
          state.pages > 1 && !message.params.cursor
            ? { data: [], nextCursor: "next" }
            : { data: [...loaded] },
        );
      }
      if (message.method === "turn/interrupt") return reply({});
      return Effect.void;
    }),
    Effect.forever,
    Effect.forkScoped,
  );

  const client = yield* makeCodexAppServerTextClient({
    child: { stdout: Stream.fromQueue(stdout), stderr: Stream.empty } as never,
    stdin,
    cwd: "/isolated",
    onUnusable: Effect.sync(() => void (state.unusable += 1)),
    terminate: Effect.sync(() => {
      state.terminated += 1;
      return state.exits;
    }),
  });

  /** The `count`th call of a method, once the client has made it. */
  const received = (method: string, count = 1) =>
    Effect.gen(function* () {
      for (let turn = 0; turn < 10_000; turn += 1) {
        const call = seen.filter((entry) => entry.method === method)[count - 1];
        if (call) return call;
        yield* Effect.yieldNow;
      }
      return yield* Effect.die(`no ${method} #${count}`);
    });
  const openThread = (call: Call) => {
    const id = `t${++state.threads}`;
    loaded.add(id);
    return say({ id: call.id, result: { thread: { id } } }).pipe(Effect.as(id));
  };
  const startTurn = (call: Call) => say({ id: call.id, result: { turn: { id: "u" } } });
  const end = (threadId: string, status: string, turnId = "u") =>
    say({ method: "turn/completed", params: { threadId, turn: { id: turnId, status } } });
  const finish = (threadId: string, text: string, turnId = "u") =>
    say({
      method: "item/completed",
      params: { threadId, turnId, item: { type: "agentMessage", text } },
    }).pipe(Effect.andThen(end(threadId, "completed", turnId)));
  const ask = (prompt: string) =>
    client.ask({ prompt, model: "m", effort: "low" }).pipe(Effect.forkChild);

  return {
    client,
    state,
    loaded,
    say,
    write,
    received,
    openThread,
    startTurn,
    finish,
    endTurn: end,
    ask,
    end: Queue.end(stdout),
  };
});

const settle = Effect.forEach(Array.from({ length: 200 }), () => Effect.yieldNow, {
  discard: true,
});

describe("codex app-server text client", () => {
  for (const when of ["before", "after"] as const) {
    it.effect(`ends the turn before a cancel returns, ${when} Codex replied to turn/start`, () =>
      Effect.gen(function* () {
        const server = yield* makeFakeServer;
        const cancelled = yield* server.ask("one");
        const first = yield* server.openThread(yield* server.received("thread/start"));
        const turn = yield* server.received("turn/start");
        const other = yield* server.ask("two");
        const second = yield* server.openThread(yield* server.received("thread/start", 2));
        yield* server.startTurn(yield* server.received("turn/start", 2));
        if (when === "after") yield* server.startTurn(turn);
        yield* settle;

        const stopping = yield* Fiber.interrupt(cancelled).pipe(Effect.forkChild);
        yield* settle;
        if (when === "before") yield* server.startTurn(turn);
        const interrupt = yield* server.received("turn/interrupt");
        assert.deepStrictEqual(interrupt.params, { threadId: first, turnId: "u" });
        yield* settle;
        assert.isUndefined(stopping.pollUnsafe(), "the turn has not ended yet");

        // A tool event or another turn's end does not say this one stopped.
        yield* server.say({
          method: "item/started",
          params: { threadId: first, turnId: "u", item: { type: "commandExecution" } },
        });
        yield* server.endTurn(first, "interrupted", "another");
        yield* settle;
        assert.isUndefined(stopping.pollUnsafe(), "only the turn's own end counts");

        yield* server.endTurn(first, "interrupted");
        yield* Fiber.join(stopping);
        yield* server.finish(second, "the other answer");
        assert.strictEqual(yield* Fiber.join(other), "the other answer");
        yield* settle;
        assert.isTrue(yield* server.client.isAlive);
        assert.strictEqual(server.loaded.size, 0);
      }),
    );
  }

  it.effect("gives up a process that will not end a cancelled turn", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const cancelled = yield* server.ask("one");
      yield* server.openThread(yield* server.received("thread/start"));
      yield* server.startTurn(yield* server.received("turn/start"));
      yield* settle;
      const stopping = yield* Fiber.interrupt(cancelled).pipe(Effect.forkChild);
      yield* server.received("turn/interrupt");
      assert.isTrue(yield* server.client.isAlive);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(stopping);
      assert.isFalse(yield* server.client.isAlive);
      assert.strictEqual(server.state.terminated, 1);
      assert.isAbove(server.state.unusable, 0);
    }),
  );

  for (const exits of [true, false]) {
    it.effect(
      `stops a process whose output broke, and ${exits ? "cancels" : "says it could not confirm the stop"}`,
      () =>
        Effect.gen(function* () {
          const server = yield* makeFakeServer;
          server.state.exits = exits;
          const cancelled = yield* server.ask("one");
          yield* server.openThread(yield* server.received("thread/start"));
          yield* server.startTurn(yield* server.received("turn/start"));
          const other = yield* server.ask("two");
          yield* server.openThread(yield* server.received("thread/start", 2));
          yield* server.startTurn(yield* server.received("turn/start", 2));
          yield* settle;
          const stopping = yield* Fiber.interrupt(cancelled).pipe(Effect.forkChild);
          yield* server.received("turn/interrupt");
          // Output closes while the child lives.
          yield* server.end;
          yield* Fiber.join(stopping);
          assert.isAbove(server.state.terminated, 0);
          const exit = yield* Fiber.await(cancelled);
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isSuccess(exit)) return;
          const died = exit.cause.reasons.filter(Cause.isDieReason);
          assert.strictEqual(died.length, exits ? 0 : 1);
          if (!exits)
            assert.include(String((died[0]!.defect as Error).message), "could not confirm");
          assert.isTrue(Exit.isFailure(yield* Fiber.await(other)));
        }),
    );
  }

  it.effect("does not take a turn that has not finished as stopped", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const cancelled = yield* server.ask("one");
      const threadId = yield* server.openThread(yield* server.received("thread/start"));
      yield* server.startTurn(yield* server.received("turn/start"));
      yield* settle;
      const stopping = yield* Fiber.interrupt(cancelled).pipe(Effect.forkChild);
      yield* server.received("turn/interrupt");
      yield* server.endTurn(threadId, "inProgress");
      yield* settle;
      assert.isUndefined(stopping.pollUnsafe());
      yield* server.endTurn(threadId, "failed");
      yield* Fiber.join(stopping);
    }),
  );

  it.effect("unloads the thread of a request cancelled while Codex was opening it", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const cancelled = yield* server.ask("one");
      const start = yield* server.received("thread/start");
      const stopping = yield* Fiber.interrupt(cancelled).pipe(Effect.forkChild);
      yield* settle;
      const threadId = yield* server.openThread(start);
      yield* Fiber.join(stopping);
      const unsubscribe = yield* server.received("thread/unsubscribe");
      assert.strictEqual(unsubscribe.params.threadId, threadId);
    }),
  );

  it.effect("takes no new request while a thread it finished stays loaded", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      server.state.unloads = false;
      // Listed on a later page than the first.
      server.state.pages = 2;
      const asked = yield* server.ask("one");
      const threadId = yield* server.openThread(yield* server.received("thread/start"));
      yield* server.startTurn(yield* server.received("turn/start"));
      yield* server.finish(threadId, "done");
      yield* settle;
      assert.isUndefined(asked.pollUnsafe(), "the answer waits for the thread to be unloaded");
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual(yield* Fiber.join(asked), "done");
      assert.isFalse(yield* server.client.isAlive);
    }),
  );

  it.effect("matches each answer to the turn Codex named, even one that beat the reply", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const asked = yield* server.ask("one");
      const threadId = yield* server.openThread(yield* server.received("thread/start"));
      const turn = yield* server.received("turn/start");
      yield* server.finish(threadId, "someone else's", "stale");
      yield* server.finish(threadId, "mine");
      yield* server.startTurn(turn);
      assert.strictEqual(yield* Fiber.join(asked), "mine");
    }),
  );

  it.effect("ignores lines that are not replies, and reports the process ending", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const asked = yield* server.ask("one");
      const start = yield* server.received("thread/start");
      for (const line of ["null", "7", "[]", "not json", `{"id":${start.id}}`]) {
        yield* server.write(line);
      }
      const threadId = yield* server.openThread(start);
      yield* server.startTurn(yield* server.received("turn/start"));
      yield* server.say({ method: "turn/completed", params: null });
      yield* server.finish(threadId, "still here");
      assert.strictEqual(yield* Fiber.join(asked), "still here");

      const unfinished = yield* server.ask("two");
      yield* server.received("thread/start", 2);
      yield* server.end;
      const error = yield* Fiber.join(unfinished).pipe(Effect.flip);
      assert.strictEqual(error._tag, "CodexResidentUnavailableError");
      assert.isFalse(yield* server.client.isAlive);
      assert.isAbove(server.state.unusable, 0);
    }),
  );

  for (const loss of ["exits", "refuses", "stays silent"] as const) {
    it.effect(`does not offer a sent request to run again when the process ${loss}`, () =>
      Effect.gen(function* () {
        const server = yield* makeFakeServer;
        const asked = yield* server.ask("one");
        yield* server.openThread(yield* server.received("thread/start"));
        const turn = yield* server.received("turn/start");
        if (loss === "exits") yield* server.end;
        else if (loss === "refuses") yield* server.say({ id: turn.id, error: { code: -1 } });
        else yield* TestClock.adjust("10 seconds");
        const error = yield* Fiber.join(asked).pipe(Effect.flip);
        assert.strictEqual(error._tag, "CodexResidentTurnError");
      }),
    );
  }

  it.effect("refuses a thread id that is missing or already answering", () =>
    Effect.gen(function* () {
      for (const reuse of [false, true]) {
        const server = yield* makeFakeServer;
        if (reuse) {
          yield* server.ask("one");
          yield* server.openThread(yield* server.received("thread/start"));
          yield* server.received("turn/start");
        }
        const asked = yield* server.ask("two");
        const start = yield* server.received("thread/start", reuse ? 2 : 1);
        yield* server.say({
          id: start.id,
          result: { thread: { id: reuse ? "t1" : "" } },
        });
        assert.isTrue(Exit.isFailure(yield* Fiber.await(asked)));
        assert.isFalse(yield* server.client.isAlive);
      }
    }),
  );

  it.effect("names the step, not Codex's words, when a call is refused", () =>
    Effect.gen(function* () {
      const server = yield* makeFakeServer;
      const asked = yield* server.ask("one");
      const start = yield* server.received("thread/start");
      yield* server.say({ id: start.id, error: { code: -1, message: "SECRET-MARK" } });
      const error = yield* Fiber.join(asked).pipe(Effect.flip);
      assert.strictEqual(error.detail, "Codex refused thread/start (code -1).");
    }),
  );
});
