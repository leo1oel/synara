import { t } from "~/i18n";
import type { NativeApi, ThreadId } from "@synara/contracts";

export const PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE =
  "PROVIDER_DELIVERY_RECONCILIATION_CONFLICT";

const UNBLOCK_NOTE = "Abandoned from the thread error banner; the command was never confirmed.";

type ThreadUnblockApi = Pick<
  NativeApi["orchestration"],
  "listProviderDeliveryBlockers" | "reconcileProviderDelivery"
>;

export type ThreadUnblockResult =
  /** Delivery blockers were abandoned; provider runtime recovery is separate. */
  | { readonly kind: "unblocked"; readonly reconciledCount: number }
  | { readonly kind: "already-clear" }
  | { readonly kind: "resolved-elsewhere" };

export function isProviderDeliveryReconciliationConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE
  );
}

/** Blockers are reconciled oldest-first because abandoning one replays the commands after it, which can settle later blockers. */
export async function unblockThreadFromClient(
  api: ThreadUnblockApi,
  threadId: ThreadId,
): Promise<ThreadUnblockResult> {
  const blockers = await api.listProviderDeliveryBlockers({ threadId });
  if (blockers.length === 0) return { kind: "already-clear" };

  const ordered = blockers.toSorted((left, right) => left.eventSequence - right.eventSequence);
  let reconciledCount = 0;
  let conflictCount = 0;
  for (const blocker of ordered) {
    try {
      await api.reconcileProviderDelivery({
        eventSequence: blocker.eventSequence,
        threadId,
        expectedState: blocker.state,
        outcome: "abandon",
        note: UNBLOCK_NOTE,
      });
      reconciledCount += 1;
    } catch (error) {
      if (!isProviderDeliveryReconciliationConflict(error)) throw error;
      conflictCount += 1;
    }
  }

  // Reconciliation replays skipped messages. If the provider is still broken,
  // that replay can create a new blocker before the RPC returns. Do not clear
  // the error banner or announce success from the old delivery's outcome alone.
  const remaining = await api.listProviderDeliveryBlockers({ threadId });
  if (remaining.length > 0) {
    throw new Error(
      "The provider is still blocking this thread. " +
        (remaining[0]?.lastError ?? t("lattice:resolveTheProviderErrorBeforeRetrying")),
    );
  }

  if (reconciledCount > 0) return { kind: "unblocked", reconciledCount };
  return conflictCount > 0 ? { kind: "resolved-elsewhere" } : { kind: "already-clear" };
}

export function resolveThreadUnblockTarget(
  targetThreadId: unknown,
  fallbackThreadId: ThreadId | null,
): ThreadId | null {
  return typeof targetThreadId === "string" ? (targetThreadId as ThreadId) : fallbackThreadId;
}

export type ThreadUnblockNotice = {
  readonly type: "success" | "info";
  readonly title: string;
  readonly description: string;
};

export function describeThreadUnblockResult(result: ThreadUnblockResult): ThreadUnblockNotice {
  switch (result.kind) {
    case "unblocked":
      return {
        type: "success",
        title: t("lattice:deliveryBlockersCleared"),
        description:
          "Skipped messages were retried. Resend your last message if idle; clearing a delivery blocker does not repair a provider runtime error.",
      };
    case "resolved-elsewhere":
      return {
        type: "info",
        title: t("chat:threadBlockerCleared"),
        description: t("chat:threadBlockerClearedDescription"),
      };
    case "already-clear":
      return {
        type: "info",
        title: t("lattice:noDeliveryBlockers"),
        description:
          "No delivery is blocking this thread. If the provider still reports an error, resolve it before you resend your message.",
      };
  }
}
