import { Deferred, Effect, Queue, Schema, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/unstable/process";

/** The process is gone or never answered, so the request can be run another way. */
export class CodexResidentUnavailableError extends Schema.TaggedErrorClass<CodexResidentUnavailableError>()(
  "CodexResidentUnavailableError",
  { detail: Schema.String },
) {}

/** The process answered that this request failed. */
export class CodexResidentTurnError extends Schema.TaggedErrorClass<CodexResidentTurnError>()(
  "CodexResidentTurnError",
  { detail: Schema.String },
) {}

const CONTROL_TIMEOUT_MS = 10_000;

interface Turn {
  readonly done: Deferred.Deferred<string, CodexResidentTurnError | CodexResidentUnavailableError>;
  text: string | undefined;
}

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly result?: any;
  readonly error?: { readonly message?: string };
  readonly params?: any;
}

/**
 * Speaks to one `codex app-server` that runs one-shot text turns, each on its own ephemeral thread.
 * The process stops reading when the surrounding scope closes.
 */
export const makeCodexAppServerTextClient = Effect.fnUntraced(function* (input: {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly stdin: Queue.Queue<Uint8Array>;
  readonly cwd: string;
}) {
  const pending = new Map<number, Deferred.Deferred<Message, CodexResidentUnavailableError>>();
  const turns = new Map<string, Turn>();
  let nextId = 0;
  let dead = false;

  const encoder = new TextEncoder();
  const send = (message: object) =>
    Queue.offer(input.stdin, encoder.encode(`${JSON.stringify(message)}\n`));

  const handle = (line: string) =>
    Effect.suspend(() => {
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        return Effect.void;
      }
      if (message.method !== undefined && message.id !== undefined) {
        // No tool or approval is ever granted to an auxiliary turn.
        return send({ id: message.id, error: { code: -32601, message: "refused" } });
      }
      if (message.id !== undefined) {
        const waiting = pending.get(Number(message.id));
        return waiting ? Deferred.succeed(waiting, message) : Effect.void;
      }
      const turn = turns.get(message.params?.threadId);
      if (!turn) return Effect.void;
      const fail = (detail: string) =>
        Deferred.fail(turn.done, new CodexResidentTurnError({ detail }));
      const item = message.params.item;
      switch (message.method) {
        case "item/started":
          return ["userMessage", "agentMessage", "reasoning"].includes(item?.type)
            ? Effect.void
            : fail(`Codex tried to use a tool (${String(item?.type)}).`);
        case "item/completed":
          if (item?.type === "agentMessage") turn.text = item.text;
          return Effect.void;
        case "error":
          return message.params.willRetry
            ? Effect.void
            : fail(String(message.params.error?.message ?? "Codex reported an error."));
        case "turn/completed":
          return message.params.turn?.status === "completed" && turn.text !== undefined
            ? Deferred.succeed(turn.done, turn.text)
            : fail(String(message.params.turn?.error?.message ?? "Codex returned no answer."));
        default:
          return Effect.void;
      }
    });

  const stop = Effect.suspend(() => {
    dead = true;
    const gone = new CodexResidentUnavailableError({ detail: "The Codex app-server exited." });
    return Effect.forEach(
      [
        ...[...pending.values()].map((reply) => Deferred.fail(reply, gone)),
        ...[...turns.values()].map((turn) => Deferred.fail(turn.done, gone)),
      ],
      (failure) => failure,
      { discard: true },
    );
  });

  yield* input.child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(handle),
    Effect.ignore,
    Effect.ensuring(stop),
    Effect.forkScoped,
  );
  yield* input.child.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);

  const call = (method: string, params: object) =>
    Effect.gen(function* () {
      if (dead) {
        return yield* new CodexResidentUnavailableError({ detail: "The Codex app-server exited." });
      }
      const id = ++nextId;
      const reply = yield* Deferred.make<Message, CodexResidentUnavailableError>();
      pending.set(id, reply);
      const message = yield* send({ id, method, params }).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.timeoutOrElse({
          duration: CONTROL_TIMEOUT_MS,
          onTimeout: () => {
            dead = true;
            return Effect.fail(
              new CodexResidentUnavailableError({ detail: `Codex did not answer ${method}.` }),
            );
          },
        }),
        Effect.ensuring(Effect.sync(() => pending.delete(id))),
      );
      if (message.error) {
        return yield* new CodexResidentUnavailableError({
          detail: `Codex refused ${method}: ${message.error.message ?? "unknown error"}`,
        });
      }
      return message.result;
    });

  yield* call("initialize", {
    clientInfo: { name: "synara-text", version: "1" },
    capabilities: {},
  });
  yield* send({ method: "initialized" });

  const ask = (request: {
    readonly prompt: string;
    readonly model: string;
    readonly effort: string;
    readonly serviceTier?: string | undefined;
  }) =>
    Effect.gen(function* () {
      const opened = yield* call("thread/start", {
        ephemeral: true,
        model: request.model,
        cwd: input.cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        ...(request.serviceTier ? { serviceTier: request.serviceTier } : {}),
      });
      const threadId: string = opened.thread.id;
      const done: Turn["done"] = yield* Deferred.make<
        string,
        CodexResidentTurnError | CodexResidentUnavailableError
      >();
      turns.set(threadId, { done, text: undefined });
      let turnId: string | undefined;
      const forget = (method: string, params: object) =>
        dead ? Effect.void : call(method, params).pipe(Effect.ignore, Effect.forkDetach);
      return yield* call("turn/start", {
        threadId,
        effort: request.effort,
        input: [{ type: "text", text: request.prompt }],
      }).pipe(
        Effect.tap((started) => Effect.sync(() => void (turnId = started.turn?.id))),
        Effect.andThen(Deferred.await(done)),
        Effect.onInterrupt(() =>
          turnId ? forget("turn/interrupt", { threadId, turnId }) : Effect.void,
        ),
        Effect.ensuring(
          Effect.suspend(() => {
            turns.delete(threadId);
            return forget("thread/unsubscribe", { threadId });
          }),
        ),
      );
    });

  return { ask, isAlive: Effect.sync(() => !dead), cwd: input.cwd } as const;
});

export type CodexAppServerTextClient = Effect.Success<
  ReturnType<typeof makeCodexAppServerTextClient>
>;
