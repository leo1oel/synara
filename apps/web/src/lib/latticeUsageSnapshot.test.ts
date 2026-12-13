// Lattice's Agent usage panel reads `app.agent-usage`, which Lattice serves from the last
// `synara:usage-snapshot` this panel posts: the usage it already cached, never a fresh read.
import type { ServerProviderUsageSnapshot } from "@synara/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { cachedProviderUsage, latticeUsageProviders } from "./latticeUsageSnapshot";
import { serverQueryKeys } from "./serverReactQuery";

const claude = {
  provider: "claudeAgent",
  updatedAt: "2026-12-12T17:00:00.000Z",
  source: "claude-oauth",
  status: "ok",
  planName: "Max",
  limits: [
    {
      window: "5-hour",
      usedPercent: 42,
      resetsAt: "2026-12-12T19:00:00.000Z",
      windowDurationMins: 300,
    },
    { window: "Weekly", usedPercent: 18, resetsAt: "2026-12-16T08:00:00.000Z" },
  ],
  usageLines: [{ label: "Last 24 hours", value: "1.2M tokens" }],
  keychainAccessDenied: false,
} as ServerProviderUsageSnapshot;

const codex = {
  provider: "codex",
  updatedAt: "2026-12-12T16:58:00.000Z",
  source: "codex-rpc",
  status: "ok",
  planName: "Pro",
  limits: [{ window: "5-hour", usedPercent: 7 }],
  usageLines: [],
  resetCredits: { accountId: "acct-7c1f", canUse: true, availableCount: 1 },
} as ServerProviderUsageSnapshot;

describe("Lattice usage snapshot", () => {
  it("leaves out the account ids and reset credits a docked panel has no use for", () => {
    expect(latticeUsageProviders([claude, codex])).toEqual([
      {
        provider: "claudeAgent",
        name: "Claude",
        status: "ok",
        updatedAt: "2026-12-12T17:00:00.000Z",
        planName: "Max",
        limits: [
          {
            window: "5-hour",
            usedPercent: 42,
            resetsAt: "2026-12-12T19:00:00.000Z",
            windowDurationMins: 300,
          },
          { window: "Weekly", usedPercent: 18, resetsAt: "2026-12-16T08:00:00.000Z" },
        ],
        usageLines: [{ label: "Last 24 hours", value: "1.2M tokens" }],
      },
      {
        provider: "codex",
        name: "Codex",
        status: "ok",
        updatedAt: "2026-12-12T16:58:00.000Z",
        planName: "Pro",
        limits: [{ window: "5-hour", usedPercent: 7 }],
        usageLines: [],
      },
    ]);
  });

  it("reads only what the usage caches hold, the newest report of each account", () => {
    const queryClient = new QueryClient();
    expect(cachedProviderUsage(queryClient, [])).toBeNull();

    const older = { ...claude, updatedAt: "2026-12-12T16:00:00.000Z", planName: "Pro" };
    queryClient.setQueryData(serverQueryKeys.allProviderUsage(), [older, codex]);
    queryClient.setQueryData(serverQueryKeys.scopedProviderUsage("other"), [claude]);
    expect(cachedProviderUsage(queryClient, [])).toEqual([claude, codex]);
  });

  it("drops a provider the writer hid from the picker", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(serverQueryKeys.scopedProviderUsage("other", ["codex"]), [
      claude,
      codex,
    ]);
    expect(cachedProviderUsage(queryClient, ["codex"])).toEqual([claude]);
  });
});
