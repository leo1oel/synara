// FILE: useLatticeUsageSnapshot.ts
// Purpose: Tells Lattice the provider usage the embedded panel holds (`synara:usage-snapshot`),
// so a panel Lattice docks can show it through `app.agent-usage`.
// Layer: Chat embed integration

import type { ProviderKind } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { postUsageSnapshotToLattice, readEmbedMode } from "../../embedMode";
import {
  cachedProviderUsage,
  isProviderUsageBatchKey,
  latticeUsageProviders,
} from "../../lib/latticeUsageSnapshot";
import { serverAllProviderUsageQueryOptions } from "../../lib/serverReactQuery";

export interface LatticeUsageSnapshotOptions {
  /** Only the panel's focused chat reports; side and inactive panes stay quiet. */
  enabled: boolean;
  hiddenProviders: ReadonlyArray<ProviderKind>;
}

export function useLatticeUsageSnapshot(options: LatticeUsageSnapshotOptions): void {
  const { enabled } = options;
  const queryClient = useQueryClient();
  const hiddenKey = options.hiddenProviders.toSorted().join(",");
  const hiddenProviders = useMemo(
    () => (hiddenKey ? (hiddenKey.split(",") as ProviderKind[]) : []),
    [hiddenKey],
  );
  // The batch the composer's usage already reads for every provider but Antigravity, under the
  // same key, so this adds no request while that is mounted. It polls only while Lattice shows
  // the panel, and the server answers from its cache, reading a provider (and its Keychain item,
  // at most once per runtime) only when that cache has expired. Antigravity's own batch is left
  // to the surfaces that show it, because each of its reads can start `agy`.
  useQuery(serverAllProviderUsageQueryOptions({ enabled, scope: "other", hiddenProviders }));

  // Kept across effect runs, so a settings change that leaves the usage as it was does not
  // post it again. A reloaded frame starts empty and posts what it has.
  const postedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const config = readEmbedMode();
    if (!config?.hostOrigin) return;
    const post = () => {
      const snapshots = cachedProviderUsage(queryClient, hiddenProviders);
      if (snapshots === null) return;
      const providers = latticeUsageProviders(snapshots);
      const key = JSON.stringify(providers);
      if (key === postedRef.current) return;
      postedRef.current = key;
      postUsageSnapshotToLattice(config, providers);
    };
    post();
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        isProviderUsageBatchKey(event.query.queryKey)
      ) {
        post();
      }
    });
  }, [enabled, hiddenProviders, queryClient]);
}
