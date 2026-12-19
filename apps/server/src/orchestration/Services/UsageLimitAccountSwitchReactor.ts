import { ServiceMap } from "effect";
import type { Effect, Scope } from "effect";

export interface UsageLimitAccountSwitchReactorShape {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
}

export class UsageLimitAccountSwitchReactor extends ServiceMap.Service<
  UsageLimitAccountSwitchReactor,
  UsageLimitAccountSwitchReactorShape
>()("synara/orchestration/Services/UsageLimitAccountSwitchReactor") {}
