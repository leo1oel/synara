// FILE: latticeUsageSnapshot.ts
// Purpose: The provider usage the embedded panel already holds, in the shape Lattice's docked
// panels read (`synara:usage-snapshot`, served to them as `app.agent-usage`).
// Layer: Web embed integration logic

import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderKind,
  type ServerProviderUsageSnapshot,
} from "@synara/contracts";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

import type { LatticeUsageProvider } from "../embedMode";
import { serverQueryKeys } from "./serverReactQuery";

/** Lattice keeps at most this many entries of a snapshot (agent/usage.rs). */
const MAX_PROVIDERS = 16;

/** The batch usage queries, whose results this snapshot is made from. */
export function isProviderUsageBatchKey(key: QueryKey): boolean {
  return key[0] === "server" && key[1] === "allProviderUsage";
}

/**
 * What the panel's batch usage caches hold for the providers it shows: the full batch and the
 * two scoped ones, keeping the newest report of each account. Null while none of them has an
 * answer, so Lattice keeps saying nothing was reported instead of that no provider has usage.
 */
export function cachedProviderUsage(
  queryClient: QueryClient,
  hiddenProviders: ReadonlyArray<ProviderKind>,
): ServerProviderUsageSnapshot[] | null {
  const lists = [
    serverQueryKeys.allProviderUsage(hiddenProviders),
    serverQueryKeys.scopedProviderUsage("other", hiddenProviders),
    serverQueryKeys.scopedProviderUsage("antigravity", hiddenProviders),
  ].map((key) => queryClient.getQueryData<readonly ServerProviderUsageSnapshot[]>(key));
  if (lists.every((list) => list === undefined)) return null;
  const newest = new Map<string, ServerProviderUsageSnapshot>();
  for (const snapshot of lists.flatMap((list) => list ?? [])) {
    if (hiddenProviders.includes(snapshot.provider)) continue;
    const account = `${snapshot.provider}/${snapshot.instanceId ?? ""}`;
    const kept = newest.get(account);
    if (!kept || Date.parse(snapshot.updatedAt) > Date.parse(kept.updatedAt)) {
      newest.set(account, snapshot);
    }
  }
  return [...newest.values()];
}

/**
 * The snapshots as Lattice's panels read them. A panel page Lattice docks may also hold network
 * access, so the account ids and reset credits a snapshot carries stay out.
 */
export function latticeUsageProviders(
  snapshots: ReadonlyArray<ServerProviderUsageSnapshot>,
): LatticeUsageProvider[] {
  return snapshots.slice(0, MAX_PROVIDERS).map((snapshot) => ({
    provider: snapshot.provider,
    name: PROVIDER_DISPLAY_NAMES[snapshot.provider],
    ...(snapshot.instanceId ? { instanceId: snapshot.instanceId } : {}),
    status: snapshot.status ?? "ok",
    updatedAt: snapshot.updatedAt,
    ...(snapshot.planName ? { planName: snapshot.planName } : {}),
    ...(snapshot.stale ? { stale: true as const } : {}),
    ...(snapshot.detail ? { detail: snapshot.detail } : {}),
    limits: snapshot.limits.map((limit) => ({
      window: limit.window,
      ...(limit.usedPercent === undefined ? {} : { usedPercent: limit.usedPercent }),
      ...(limit.resetsAt === undefined ? {} : { resetsAt: limit.resetsAt }),
      ...(limit.windowDurationMins === undefined
        ? {}
        : { windowDurationMins: limit.windowDurationMins }),
    })),
    usageLines: snapshot.usageLines.map((line) => ({
      label: line.label,
      value: line.value,
      ...(line.subtitle ? { subtitle: line.subtitle } : {}),
    })),
  }));
}
