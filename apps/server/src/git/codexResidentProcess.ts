import { type Duration, Effect, Exit, Fiber, Scope, Semaphore } from "effect";

export const CODEX_RESIDENT_IDLE_TIMEOUT: Duration.Input = "10 minutes";

interface Entry<P> {
  readonly key: string;
  readonly process: P;
  readonly scope: Scope.Closeable;
  users: number;
  retired: boolean;
  expiry: Fiber.Fiber<void> | null;
}

/**
 * Keeps at most one current process that serves many requests at once. A process that is replaced,
 * closed or no longer usable takes no new request and dies when its last one ends.
 */
export const makeResidentProcessSlot = Effect.fnUntraced(function* <P>(options: {
  readonly idleTimeout: Duration.Input;
  readonly isUsable: (process: P) => Effect.Effect<boolean>;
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
  let current: Entry<P> | null = null;
  let shutDown = false;

  const stopTimer = (entry: Entry<P>) =>
    Effect.suspend(() => {
      const timer = entry.expiry;
      entry.expiry = null;
      return timer ? Fiber.interrupt(timer) : Effect.void;
    });

  const retire = (entry: Entry<P>) =>
    Effect.gen(function* () {
      entry.retired = true;
      if (current === entry) current = null;
      yield* stopTimer(entry);
      if (entry.users === 0) yield* Scope.close(entry.scope, Exit.void);
    });

  const acquire = <E, R>(key: string, start: Effect.Effect<P, E, R>) =>
    handOver(
      Effect.gen(function* () {
        if (shutDown) return yield* Effect.interrupt;
        if (current && (current.key !== key || !(yield* options.isUsable(current.process)))) {
          yield* retire(current);
        }
        if (!current) {
          const scope = yield* Scope.fork(ownerScope);
          const process = yield* Effect.interruptible(start).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          current = { key, process, scope, users: 0, retired: false, expiry: null };
        }
        yield* stopTimer(current);
        current.users += 1;
        return current;
      }),
    );

  const release = (entry: Entry<P>) =>
    lock.withPermit(
      Effect.gen(function* () {
        entry.users -= 1;
        if (!entry.retired && !(yield* options.isUsable(entry.process))) yield* retire(entry);
        if (entry.users > 0) return;
        if (entry.retired) {
          // `retire` already closed an idle one; closing a scope twice does nothing.
          return yield* Scope.close(entry.scope, Exit.void);
        }
        entry.expiry = yield* Effect.sleep(options.idleTimeout).pipe(
          Effect.andThen(
            lock.withPermit(
              Effect.suspend(() => {
                if (current !== entry || entry.users > 0) return Effect.void;
                entry.expiry = null;
                return retire(entry);
              }),
            ),
          ),
          Effect.forkIn(ownerScope),
        );
      }),
    );

  const prune = lock.withPermit(
    Effect.gen(function* () {
      if (current && !(yield* options.isUsable(current.process))) yield* retire(current);
    }),
  );

  /** Runs `run` on the process started for `key`, starting one when none fits. */
  const use = <A, E, R, E2, R2>(
    key: string,
    start: Effect.Effect<P, E, R>,
    run: (process: P) => Effect.Effect<A, E2, R2>,
  ) =>
    Effect.acquireUseRelease(
      acquire(key, start),
      (entry) => run(entry.process),
      (entry) => release(entry),
    );

  const close = lock.withPermit(Effect.suspend(() => (current ? retire(current) : Effect.void)));

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      shutDown = true;
      return close;
    }),
  );

  return { use, close, prune };
});
