import { Cause, Deferred, Effect, Exit, Fiber, Queue, Schema, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/unstable/process";

import { CodexJsonlFramer } from "../codexAppServerTransport.ts";
import { TextGenerationError } from "./Errors.ts";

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
const UNLOAD_TIMEOUT = "5 seconds";
const TERMINAL_TURN_STATUSES = ["completed", "interrupted", "failed"];

interface Turn {
  readonly done: Deferred.Deferred<string, CodexResidentTurnError | CodexResidentUnavailableError>;
  readonly ended: Deferred.Deferred<void>;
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
  /** Runs whenever the process stops being fit for new requests. */
  readonly onUnusable: Effect.Effect<void>;
  /** Kills the process; true once its exit, and that of everything it started, is confirmed. */
  readonly terminate: Effect.Effect<boolean>;
}) {
  const scope = yield* Effect.scope;
  const pending = new Map<
    number,
    Deferred.Deferred<Record<string, unknown>, CodexResidentUnavailableError>
  >();
  // Notifications can beat the reply that names their turn, so turns are kept by the id they carry.
  const threads = new Map<string, Map<string, Turn>>();
  let nextId = 0;
  let exited = false;
  let retired = false;

  // Losing stdout says nothing about the process, so it never counts as a turn having ended.
  const lost = yield* Deferred.make<void>();

  const unavailable = (detail: string) => new CodexResidentUnavailableError({ detail });
  const retire = Effect.suspend(() => {
    retired = true;
    return input.onUnusable;
  });
  const turnOf = (turns: Map<string, Turn>, turnId: string) => {
    const turn: Turn = turns.get(turnId) ?? {
      done: Deferred.makeUnsafe(),
      ended: Deferred.makeUnsafe(),
      text: undefined,
    };
    turns.set(turnId, turn);
    return turn;
  };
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
      const turns = threads.get(params.threadId);
      const completed = isRecord(params.turn) ? params.turn : undefined;
      const turnId = method === "turn/completed" ? completed?.id : params.turnId;
      if (!turns || typeof turnId !== "string" || !turnId) return Effect.void;
      const turn = turnOf(turns, turnId);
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
        case "turn/completed":
          return (
            completed?.status === "completed" && turn.text !== undefined
              ? Deferred.succeed(turn.done, turn.text)
              : fail(
                  isRecord(completed?.error) ? completed.error.message : undefined,
                  "Codex returned no answer.",
                )
          ).pipe(
            Effect.andThen(
              TERMINAL_TURN_STATUSES.includes(String(completed?.status))
                ? Deferred.succeed(turn.ended, undefined)
                : Effect.void,
            ),
          );
        default:
          return Effect.void;
      }
    });

  const lose = (turn: Turn) =>
    Deferred.fail(turn.done, unavailable("The Codex app-server exited."));
  const stop = Effect.suspend(() => {
    exited = true;
    const gone = unavailable("The Codex app-server exited.");
    return Effect.forEach(
      [
        ...[...pending.values()].map((reply) => Deferred.fail(reply, gone)),
        ...[...threads.values()].flatMap((turns) => [...turns.values()].map(lose)),
      ],
      (failure) => failure,
      { discard: true },
    ).pipe(Effect.andThen(Deferred.succeed(lost, undefined)), Effect.andThen(input.onUnusable));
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
          onTimeout: () =>
            retire.pipe(
              Effect.andThen(Effect.fail(unavailable(`Codex did not answer ${method}.`))),
            ),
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

  const loadedThreads = Effect.gen(function* () {
    const ids: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = yield* call("thread/loaded/list", { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.data)) return yield* unavailable("Codex listed no threads.");
      ids.push(...page.data);
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (cursor);
    return ids;
  });

  // A thread holds its sentence until Codex unloads it; a process that will not is not reused.
  const unload = (threadId: string) =>
    Effect.gen(function* () {
      yield* call("thread/unsubscribe", { threadId });
      while ((yield* loadedThreads).includes(threadId)) yield* Effect.sleep("25 millis");
      threads.delete(threadId);
    }).pipe(
      Effect.interruptible,
      Effect.timeout(UNLOAD_TIMEOUT),
      Effect.catchCause(() => retire),
    );

  /** True once the turn is known to have ended; kills the process when it will not say so. */
  const stopTurn = (
    turns: Map<string, Turn>,
    threadId: string,
    starting: Fiber.Fiber<Record<string, unknown>, CodexResidentUnavailableError>,
  ) =>
    Effect.gen(function* () {
      const kill = retire.pipe(Effect.andThen(input.terminate));
      const reply = yield* Fiber.await(starting);
      // A refused turn never started; an unanswered one may be running.
      if (Exit.isFailure(reply)) return retired || exited ? yield* kill : true;
      const turnId = idOf(reply.value.turn);
      if (!turnId) return yield* kill;
      const turn = turnOf(turns, turnId);
      if (yield* Deferred.isDone(turn.ended)) return true;
      yield* call("turn/interrupt", { threadId, turnId }).pipe(
        Effect.ignore,
        Effect.andThen(Effect.raceFirst(Deferred.await(turn.ended), Deferred.await(lost))),
        Effect.interruptible,
        Effect.timeout(STOP_TURN_TIMEOUT),
        Effect.ignore,
      );
      return (yield* Deferred.isDone(turn.ended)) || (yield* kill);
    });

  const ask = <E = never>(request: {
    readonly prompt: string;
    readonly model: string;
    readonly effort: string;
    readonly serviceTier?: string | undefined;
    /** Runs after the thread opened, right before the sentence is sent. */
    readonly beforeSend?: Effect.Effect<void, E>;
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
        if (!threadId || threads.has(threadId)) {
          yield* retire;
          return yield* unavailable("Codex opened no thread of its own.");
        }
        const turns = new Map<string, Turn>();
        threads.set(threadId, turns);
        let starting:
          | Fiber.Fiber<Record<string, unknown>, CodexResidentUnavailableError>
          | undefined;
        return yield* Effect.gen(function* () {
          yield* restore(request.beforeSend ?? Effect.void);
          if (exited) return yield* unavailable("The Codex app-server exited.");
          const sent = yield* detached(
            call("turn/start", {
              threadId,
              effort: request.effort,
              input: [{ type: "text", text: request.prompt }],
            }),
          );
          starting = sent;
          return yield* restore(
            Effect.gen(function* () {
              const turnId = idOf((yield* Fiber.join(sent)).turn);
              if (!turnId) return yield* unavailable("Codex named no turn.");
              const turn = turnOf(turns, turnId);
              if (exited) yield* lose(turn);
              return yield* Deferred.await(turn.done);
            }),
          ).pipe(
            // Codex may already be working on, and counting, a sentence it was sent.
            Effect.catchTag("CodexResidentUnavailableError", () =>
              Effect.fail(
                new CodexResidentTurnError({ detail: "Codex sent no result. Try again." }),
              ),
            ),
          );
        }).pipe(
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              const stopped = starting ? yield* stopTurn(turns, threadId, starting) : true;
              yield* unload(threadId);
              // A cancel is answered as done only when the turn is known to be over.
              if (!stopped && Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) {
                return yield* Effect.die(
                  new TextGenerationError({
                    operation: "generateTextTask",
                    detail: "Cancelled, but Synara could not confirm that Codex stopped.",
                  }),
                );
              }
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
