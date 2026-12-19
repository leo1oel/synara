import {
  DEFAULT_MODEL_BY_PROVIDER,
  PROVIDER_HANDOFF_ACTIVITY_KIND,
  type ModelSelection,
  type OrchestrationThread,
  type ProviderKind,
  type ServerProviderStatus,
  type ServerProviderUsageSnapshot,
} from "@synara/contracts";

/** Only these two agents report a quota refusal that names the limit (see provider/usageLimit.ts). */
export const ACCOUNT_SWITCH_PROVIDERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

// One wording for the wait-for-reset recovery and the account switch, so both continue a chat the same way.
export const USAGE_LIMIT_CONTINUATION_TEXT =
  "I hit my usage limit while you were working, but it has reset now. Please continue from where you left off. " +
  "Check the conversation and current workspace state, verify whether pending operations already completed before repeating them, and preserve pending approvals and user decisions.";

export interface SwitchInstance {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled: boolean;
}

export interface SwitchTargetInput {
  readonly provider: string;
  /** Accounts that refused in this chain, the account that just refused included. */
  readonly refused: ReadonlySet<string>;
  /** In account-list order. */
  readonly instances: ReadonlyArray<SwitchInstance>;
  readonly statuses: ReadonlyArray<Pick<ServerProviderStatus, "instanceId" | "authStatus">>;
  /** Null when usage could not be read; an account with no snapshot counts as usable. */
  readonly usage: ReadonlyArray<
    Pick<ServerProviderUsageSnapshot, "instanceId" | "provider" | "limits">
  > | null;
}

export function selectSwitchTarget(input: SwitchTargetInput): string | null {
  const usageByInstance = new Map<string, Pick<ServerProviderUsageSnapshot, "limits">>();
  for (const snapshot of input.usage ?? []) {
    usageByInstance.set(snapshot.instanceId ?? snapshot.provider, snapshot);
  }
  const authByInstance = new Map(input.statuses.map((status) => [status.instanceId, status]));
  for (const instance of input.instances) {
    if (instance.driver !== input.provider || !instance.enabled) continue;
    if (input.refused.has(instance.instanceId)) continue;
    if (authByInstance.get(instance.instanceId)?.authStatus !== "authenticated") continue;
    const limits = usageByInstance.get(instance.instanceId)?.limits ?? [];
    if (limits.some((limit) => (limit.usedPercent ?? 0) >= 100)) continue;
    return instance.instanceId;
  }
  return null;
}

type ChainThread = Pick<OrchestrationThread, "activities" | "messages">;

/**
 * Accounts that already refused since the person last wrote: each handoff's source account
 * left because it refused (or the person moved off it), so none of them is a candidate again.
 */
export function accountSwitchChain(
  thread: ChainThread,
  refusingInstanceId: string,
): ReadonlySet<string> {
  const lastUserAt = thread.messages.reduce(
    (latest, message) =>
      message.role === "user" && (message.dispatchOrigin ?? "user") === "user"
        ? message.createdAt > latest
          ? message.createdAt
          : latest
        : latest,
    "",
  );
  const chain = new Set<string>([refusingInstanceId]);
  for (const activity of thread.activities) {
    if (activity.kind !== PROVIDER_HANDOFF_ACTIVITY_KIND || activity.createdAt <= lastUserAt) {
      continue;
    }
    const source = (activity.payload as { sourceModelSelection?: unknown } | null)
      ?.sourceModelSelection;
    if (source === null || typeof source !== "object") continue;
    const { instanceId, provider } = source as { instanceId?: unknown; provider?: unknown };
    if (typeof instanceId === "string") chain.add(instanceId);
    else if (typeof provider === "string") chain.add(provider);
  }
  return chain;
}

/** The same model when the target account has not refused it, else the provider's default. */
export function accountSwitchModelSelection(
  current: ModelSelection,
  targetInstanceId: string,
  targetStatus: Pick<ServerProviderStatus, "unavailableModels"> | undefined,
): ModelSelection {
  const lacksModel = targetStatus?.unavailableModels?.some(
    (entry) => entry.model === current.model,
  );
  if (!lacksModel) return { ...current, instanceId: targetInstanceId } as ModelSelection;
  return {
    provider: current.provider,
    instanceId: targetInstanceId,
    model: DEFAULT_MODEL_BY_PROVIDER[current.provider as Exclude<ProviderKind, "pi" | "omp">],
  } as ModelSelection;
}
