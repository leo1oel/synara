import type { ProviderKind, ServerProviderStatus, ServerSettings } from "@synara/contracts";
import { Effect, Stream } from "effect";

import type { ProviderHealthShape } from "../provider/Services/ProviderHealth.ts";
import type { ServerSettingsShape } from "../serverSettings.ts";

/** Runs `onChange` whenever the settings or the login that a kept process started under change. */
export const watchProviderChanges = Effect.fnUntraced(function* (options: {
  readonly provider: ProviderKind;
  readonly settings: ServerSettingsShape | undefined;
  readonly health: ProviderHealthShape | undefined;
  readonly onChange: Effect.Effect<void>;
}) {
  const watch = <T, E>(
    initial: Effect.Effect<T, E>,
    changes: Stream.Stream<T>,
    fingerprint: (value: T) => string,
  ) =>
    Effect.gen(function* () {
      let seen = yield* initial.pipe(
        Effect.map(fingerprint),
        Effect.orElseSucceed(() => undefined),
      );
      yield* changes.pipe(
        Stream.runForEach((value) => {
          const next = fingerprint(value);
          if (next === seen) return Effect.void;
          seen = next;
          return options.onChange;
        }),
        Effect.forkScoped,
      );
    });

  if (options.settings) {
    yield* watch(
      options.settings.getSettings,
      yield* options.settings.subscribeChanges,
      (settings: ServerSettings) =>
        JSON.stringify([
          settings.providers,
          settings.providerInstances,
          settings.synonymsModelSelection,
          settings.proofreadModelSelection,
          settings.textGenerationModelSelection,
        ]),
    );
  }
  if (options.health?.streamChanges) {
    yield* watch(
      options.health.getStatuses,
      options.health.streamChanges,
      (statuses: ReadonlyArray<ServerProviderStatus>) =>
        JSON.stringify(
          statuses
            .filter((status) => status.provider === options.provider)
            .map((status) => [
              status.instanceId,
              status.accountEmail,
              status.authType,
              status.authStatus,
            ]),
        ),
    );
  }
});
