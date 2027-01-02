import { Deferred, Effect, Fiber, Queue, Schema, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/unstable/process";

import { CodexJsonlFramer } from "../codexAppServerTransport.ts";

/** The request was never sent, so it can be run another way. */
export class CodexResidentUnavailableError extends Schema.TaggedErrorClass<CodexResidentUnavailableError>()(
  "CodexResidentUnavailableError",
  // Logged, so it names a step and never repeats text from Codex.
  { detail: Schema.String },
) {}

/** The sentence was sent and brought no answer. */
export class CodexResidentTurnError extends Schema.TaggedErrorClass<CodexResidentTurnError>()(
  "CodexResidentTurnError",
  { detail: Schema.String },
) {}

const CONTROL_TIMEOUT = "10 seconds";
const STOP_TURN_TIMEOUT = "5 seconds";
const UNLOAD_ATTEMPTS = 20;

interface Turn {
  readonly done: Deferred.Deferred<string, CodexResidentTurnError | CodexResidentUnavailableError>;
  text: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const idOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value.id === "string" && value.id ? value.id : undefined;

/** Speaks to one `codex app-server` that runs one-shot text turns, each on its own ephemeral thread. */
export const makeCodexAppServerTextClient = Effect.fnUntraced(function* (input: {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly stdin: Queue.Queue<Uint8Array>;
  readonly cwd: string;
  /** Runs once the process stops talking. */
  readonly onExit: Effect.Effect<void>;
}) {
  const scope = yield* Effect.scope;
  const pending = new Map<
    number,
    Deferred.Deferred<Record<string, unknown>, CodexResidentUnavailableError>
  >();
  const turns = new Map<string, Turn>();
  let nextId = 0;
  let exited = false;
  let retired = false;

  const unavailable = (detail: string) => new CodexResidentUnavailableError({ detail });
  const encoder = new TextEncoder();
  const send = (message: object) =>
    Queue.offer(input.stdin, encoder.encode(`${JSON.stringify(message)}\n`));

  const handle = (line: string) =>
    Effect.suspend(() => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return Effect.void;
      }
      if (!isRecord(message)) return Effect.void;
      const { id, method, params } = message;
      if (typeof method === "string" && id !== undefined) {
        // No tool or approval is ever granted to an auxiliary turn.
        return send({ id, error: { code: -32601, message: "refused" } });
      }
      if (typeof method !== "string") {
        const waiting = typeof id === "number" ? pending.get(id) : undefined;
        return waiting && ("result" in message || "error" in message)
          ? Deferred.succeed(waiting, message)
          : Effect.void;
      }
      if (!isRecord(params) || typeof params.threadId !== "string") return Effect.void;
      const turn = turns.get(params.threadId);
      if (!turn) return Effect.void;
      const fail = (detail: unknown, fallback: string) =>
        Deferred.fail(
          turn.done,
          new CodexResidentTurnError({
            detail: typeof detail === "string" ? detail : fallback,
          }),
        );
      const item = isRecord(params.item) ? params.item : undefined;
      const error = isRecord(params.error) ? params.error : undefined;
      switch (method) {
        case "item/started":
          return ["userMessage", "agentMessage", "reasoning"].includes(String(item?.type))
            ? Effect.void
            : fail(undefined, "Codex tried to use a tool.");
        case "item/completed":
          if (item?.type === "agentMessage" && typeof item.text === "string") turn.text = item.text;
          return Effect.void;
        case "error":
          return params.willRetry ? Effect.void : fail(error?.message, "Codex reported an error.");
        case "turn/completed": {
          const completed = isRecord(params.turn) ? params.turn : undefined;
          return completed?.status === "completed" && turn.text !== undefined
            ? Deferred.succeed(turn.done, turn.text)
            : fail(
                isRecord(completed?.error) ? completed.error.message : undefined,
                "Codex returned no answer.",
              );
        }
        default:
          return Effect.void;
      }
    });

  const stop = Effect.suspend(() => {
    exited = true;
    const gone = unavailable("The Codex app-server exited.");
    return Effect.forEach(
      [
        ...[...pending.values()].map((reply) => Deferred.fail(reply, gone)),
        ...[...turns.values()].map((turn) => Deferred.fail(turn.done, gone)),
      ],
      (failure) => failure,
      { discard: true },
    ).pipe(Effect.andThen(input.onExit));
  });

  const framer = new CodexJsonlFramer();
  yield* input.child.stdout.pipe(
    Stream.runForEach((chunk) =>
      Effect.try({ try: () => framer.push(chunk), catch: () => "oversized" as const }).pipe(
        Effect.flatMap((lines) => Effect.forEach(lines, handle, { discard: true })),
      ),
    ),
    Effect.ignore,
    Effect.ensuring(stop),
    Effect.forkScoped,
  );
  yield* input.child.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);

  const call = (method: string, params: object) =>
    Effect.gen(function* () {
      if (exited) return yield* unavailable("The Codex app-server exited.");
      const id = ++nextId;
      const reply = yield* Deferred.make<Record<string, unknown>, CodexResidentUnavailableError>();
      pending.set(id, reply);
      const message = yield* send({ id, method, params }).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.timeoutOrElse({
          duration: CONTROL_TIMEOUT,
          onTimeout: () => {
            retired = true;
            return Effect.fail(unavailable(`Codex did not answer ${method}.`));
          },
        }),
        Effect.ensuring(Effect.sync(() => pending.delete(id))),
      );
      if ("error" in message) {
        const code = isRecord(message.error) ? Number(message.error.code) : Number.NaN;
        return yield* unavailable(`Codex refused ${method} (code ${code}).`);
      }
      return isRecord(message.result) ? message.result : {};
    });

  yield* call("initialize", {
    clientInfo: { name: "synara-text", version: "1" },
    capabilities: {},
  });
  yield* send({ method: "initialized" });

  /** Runs apart from the caller, so a cancelled request still learns what it started. */
  const detached = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.interruptible(effect).pipe(Effect.forkIn(scope));

  // A thread holds its sentence until Codex unloads it; a process that will not is not reused.
  const unload = (threadId: string) =>
    Effect.gen(function* () {
      yield* call("thread/unsubscribe", { threadId });
      for (let attempt = 0; attempt < UNLOAD_ATTEMPTS; attempt += 1) {
        const loaded = yield* call("thread/loaded/list", { limit: 100 });
        if (Array.isArray(loaded.data) && !loaded.data.includes(threadId)) return;
        yield* Effect.sleep("25 millis");
      }
      retired = true;
    }).pipe(
      Effect.catchCause(() => Effect.sync(() => void (retired = true))),
      detached,
    );

  const ask = (request: {
    readonly prompt: string;
    readonly model: string;
    readonly effort: string;
    readonly serviceTier?: string | undefined;
  }) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const opening = yield* detached(
          call("thread/start", {
            ephemeral: true,
            model: request.model,
            cwd: input.cwd,
            approvalPolicy: "never",
            sandbox: "read-only",
            ...(request.serviceTier ? { serviceTier: request.serviceTier } : {}),
          }),
        );
        const opened = yield* restore(Fiber.join(opening)).pipe(
          Effect.onInterrupt(() =>
            Fiber.join(opening).pipe(
              Effect.flatMap((late) => {
                const id = idOf(late.thread);
                return id ? unload(id) : Effect.void;
              }),
              Effect.ignore,
            ),
          ),
        );
        const threadId = idOf(opened.thread);
        if (!threadId || turns.has(threadId)) {
          retired = true;
          return yield* unavailable("Codex opened no thread of its own.");
        }
        const done: Turn["done"] = yield* Deferred.make<
          string,
          CodexResidentTurnError | CodexResidentUnavailableError
        >();
        if (exited) {
          return yield* unavailable("The Codex app-server exited.");
        }
        turns.set(threadId, { done, text: undefined });
        const starting = yield* detached(
          call("turn/start", {
            threadId,
            effort: request.effort,
            input: [{ type: "text", text: request.prompt }],
          }),
        );
        // A cancel returns only once Codex has ended the turn.
        const stopTurn = Effect.gen(function* () {
          const turnId = idOf((yield* Fiber.join(starting)).turn);
          if (yield* Deferred.isDone(done)) return;
          if (!turnId) return yield* unavailable("Codex named no turn.");
          yield* call("turn/interrupt", { threadId, turnId });
          yield* Deferred.await(done).pipe(Effect.ignore);
        }).pipe(
          Effect.interruptible,
          Effect.timeout(STOP_TURN_TIMEOUT),
          Effect.catchCause(() => Effect.sync(() => void (retired = true))),
        );
        return yield* restore(
          Fiber.join(starting).pipe(
            Effect.andThen(Deferred.await(done)),
            // Codex may already be working on, and counting, a sentence it was sent.
            Effect.catchTag("CodexResidentUnavailableError", () =>
              Effect.fail(
                new CodexResidentTurnError({ detail: "Codex sent no result. Try again." }),
              ),
            ),
          ),
        ).pipe(
          Effect.onInterrupt(() => stopTurn),
          Effect.ensuring(
            Effect.suspend(() => {
              turns.delete(threadId);
              return unload(threadId);
            }),
          ),
        );
      }),
    );

  return { ask, isAlive: Effect.sync(() => !exited && !retired) } as const;
});

export type CodexAppServerTextClient = Effect.Success<
  ReturnType<typeof makeCodexAppServerTextClient>
>;
