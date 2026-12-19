import { Effect, Layer, PubSub, Stream } from "effect";

import {
  UsageLimitRefusalFeed,
  type UsageLimitRefusal,
  type UsageLimitRefusalFeedShape,
} from "../Services/UsageLimitRefusalFeed.ts";

export const UsageLimitRefusalFeedLive = Layer.effect(
  UsageLimitRefusalFeed,
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<UsageLimitRefusal>();
    return {
      publish: (refusal) => PubSub.publish(pubsub, refusal).pipe(Effect.asVoid),
      subscribe: PubSub.subscribe(pubsub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      ),
    } satisfies UsageLimitRefusalFeedShape;
  }),
);
