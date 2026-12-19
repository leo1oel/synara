import type { ThreadId, TurnId } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Scope, Stream } from "effect";

/** A turn that ended failed with a provider-classified quota refusal. */
export interface UsageLimitRefusal {
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly provider: string;
  readonly providerInstanceId: string;
}

// In-process only: a refusal lost to a restart leaves the chat paused, as it is without account switching.
export interface UsageLimitRefusalFeedShape {
  readonly publish: (refusal: UsageLimitRefusal) => Effect.Effect<void>;
  // Subscribing first, then reading state, leaves no gap a refusal could fall into.
  readonly subscribe: Effect.Effect<Stream.Stream<UsageLimitRefusal>, never, Scope.Scope>;
}

export class UsageLimitRefusalFeed extends ServiceMap.Service<
  UsageLimitRefusalFeed,
  UsageLimitRefusalFeedShape
>()("synara/orchestration/Services/UsageLimitRefusalFeed") {}
