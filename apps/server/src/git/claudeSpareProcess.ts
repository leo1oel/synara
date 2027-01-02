import { type Duration, Effect, Exit, Fiber, Scope, Semaphore } from "effect";

export const CLAUDE_SPARE_IDLE_TIMEOUT: Duration.Input = "10 minutes";

export interface SpareProcessLease<P> {
  readonly process: P;
  readonly scope: Scope.Closeable;
}

/**
 * Holds at most one started process that has not been given any input yet.
 * A lease leaves the slot for good, so a process never serves two requests.
 */
export const makeSpareProcessSlot = Effect.fnUntraced(function* <P>(options: {
  readonly idleTimeout: Duration.Input;
  readonly isAlive: (process: P) => Effect.Effect<boolean>;
}) {
  const ownerScope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  // For handing a process over: waiting can be cancelled, the handover itself cannot be cut short.
  const handOver = <A, E, R>(body: Effect.Effect<A, E, R>) =>
    Effect.uninterruptible(
      Effect.interruptible(lock.take(1)).pipe(
        Effect.andThen(body.pipe(Effect.ensuring(lock.release(1)))),
      ),
    );
  let held: (SpareProcessLease<P> & { readonly key: string }) | null = null;
  let expiry: Fiber.Fiber<void> | null = null;
  let generation = 0;
  let shutDown = false;

  const remove = Effect.gen(function* () {
    const spare = held;
    held = null;
    const timer = expiry;
    expiry = null;
    if (timer) yield* Fiber.interrupt(timer);
    return spare;
  });

  const discard = (spare: SpareProcessLease<P> | null) =>
    spare ? Scope.close(spare.scope, Exit.void) : Effect.void;

  // `wanted` is read at the handover, so a login that changed during the wait is seen.
  const take = <E, R>(wanted: Effect.Effect<string | undefined, E, R>) =>
    handOver(
      Effect.gen(function* () {
        const spare = yield* remove;
        if (!spare) return null;
        if ((yield* options.isAlive(spare.process)) && spare.key === (yield* wanted)) return spare;
        yield* discard(spare);
        return null;
      }),
    );

  // `since` is the generation read before the request, so a close that happened meanwhile wins.
  const refill = <E, R>(key: string, since: number, start: Effect.Effect<P, E, R>) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (shutDown || since !== generation || held) return;
        const scope = yield* Scope.fork(ownerScope);
        const process = yield* start.pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        );
        const spare = { key, process, scope };
        held = spare;
        expiry = yield* Effect.sleep(options.idleTimeout).pipe(
          Effect.andThen(
            lock.withPermit(
              Effect.suspend(() => {
                if (held !== spare) return Effect.void;
                held = null;
                expiry = null;
                return discard(spare);
              }),
            ),
          ),
          Effect.forkIn(ownerScope),
        );
      }),
    );

  const close = Effect.suspend(() => {
    generation += 1;
    return lock.withPermit(Effect.flatMap(remove, discard));
  });

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      shutDown = true;
      return close;
    }),
  );

  return { take, refill, close, generation: Effect.sync(() => generation) };
});
