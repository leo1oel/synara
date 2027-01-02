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
  const state = { exits: 0, unloads: true, threads: 0 };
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
      if (message.method === "thread/loaded/list") return reply({ data: [...loaded] });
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
    onExit: Effect.sync(() => void (state.exits += 1)),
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
  const finish = (threadId: string, text: string) =>
    say({
      method: "item/completed",
      params: { threadId, item: { type: "agentMessage", text } },
    }).pipe(
      Effect.andThen(
        say({ method: "turn/completed", params: { threadId, turn: { status: "completed" } } }),
      ),
    );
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

        yield* server.say({
          method: "turn/completed",
          params: { threadId: first, turn: { status: "interrupted" } },
        });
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
      const asked = yield* server.ask("one");
      const threadId = yield* server.openThread(yield* server.received("thread/start"));
      yield* server.startTurn(yield* server.received("turn/start"));
      yield* server.finish(threadId, "done");
      assert.strictEqual(yield* Fiber.join(asked), "done");
      for (let attempt = 0; attempt < 30; attempt += 1) {
        yield* settle;
        yield* TestClock.adjust("25 millis");
      }
      assert.isFalse(yield* server.client.isAlive);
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
      assert.strictEqual(server.state.exits, 1);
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
