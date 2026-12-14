// FILE: providerUsage/providers/antigravity.test.ts
// Purpose: Protect the official quota report boundary (`agy usage`, or `/usage` on older CLIs)
//          and honest signed-out/error states.

import { defaultInstanceIdForProvider } from "@synara/shared/providerInstances";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runAntigravityHelperProcess } from "../../provider/antigravityCli";
import { __resetProviderUsageCacheForTests, collectProviderUsageSnapshots } from "../index";
import { __resetAntigravityVersionProbeForTests, antigravityUsageFetcher } from "./antigravity";

vi.mock("../../provider/antigravityCli", () => ({ runAntigravityHelperProcess: vi.fn() }));

const run = vi.mocked(runAntigravityHelperProcess);
const ctx = { homeDir: "/unused", env: {}, platform: process.platform, nowMs: 0 };

const supportedVersion = { code: 0, stderr: "", stdout: "agy 1.1.11" };
const signedIn = { code: 0, stderr: "", stdout: "Gemini 3.5 Flash\n" };
const signedOut = {
  code: 1,
  stderr: "",
  stdout:
    "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n",
};

function nativeOutput(groups: unknown[], numTurns = 0) {
  return JSON.stringify({
    status: "SUCCESS",
    num_turns: numTurns,
    command: { name: "usage", data: { groups } },
  });
}

const usageCommandVersion = { code: 0, stderr: "", stdout: "1.5.24" };

// As recorded from `agy usage --json` 1.5.22: no turn count, since no model runs.
function usageCommandOutput(groups: unknown[]) {
  return JSON.stringify({
    conversation_id: "",
    status: "SUCCESS",
    response: "",
    command: { name: "usage", data: { groups } },
  });
}

afterEach(() => {
  run.mockReset();
  __resetProviderUsageCacheForTests();
  __resetAntigravityVersionProbeForTests();
});

describe("Antigravity live limits", () => {
  it("renders the CLI buckets for Gemini, third-party models, and plan-specific groups", async () => {
    run
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce({
        code: 0,
        stderr: "",
        stdout: nativeOutput([
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-5h",
                window: "5h",
                remaining_fraction: 0,
                reset_time: "2026-11-23T18:00:00Z",
              },
              { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.75 },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
              { id: "3p-5h", window: "5h", remaining_fraction: 1, disabled: true },
            ],
          },
          {
            name: "Gemini 4 Argon",
            buckets: [{ id: "gemini-argon-wtu-weekly", window: "weekly", remaining_fraction: 0.5 }],
          },
        ]),
      });

    const snapshot = await antigravityUsageFetcher.fetch(ctx);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.limits).toEqual([
      {
        window: "5h",
        usedPercent: 100,
        windowDurationMins: 300,
        resetsAt: "2026-11-23T18:00:00.000Z",
      },
      { window: "Weekly", usedPercent: 25, windowDurationMins: 10_080 },
      { window: "Claude and GPT models Weekly", usedPercent: 0 },
      { window: "Gemini 4 Argon Weekly", usedPercent: 50 },
    ]);
  });

  it("coalesces pending requests then reads the next native login state in the same profile", async () => {
    const initial =
      Promise.withResolvers<Awaited<ReturnType<typeof runAntigravityHelperProcess>>>();
    run
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce(signedIn)
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(signedOut);
    const selectedProfile = { ...ctx, instanceId: defaultInstanceIdForProvider("antigravity") };
    const query = { provider: "antigravity" } as const;
    const first = collectProviderUsageSnapshots(selectedProfile, query);
    const concurrent = collectProviderUsageSnapshots(selectedProfile, query);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    initial.resolve({
      code: 0,
      stderr: "",
      stdout: nativeOutput([
        {
          name: "Gemini Models",
          buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.5 }],
        },
      ]),
    });
    const snapshots = await first;
    expect(await concurrent).toEqual(snapshots);
    expect(run).toHaveBeenCalledTimes(3);
    expect(snapshots).toMatchObject([
      { status: "ok", limits: [{ window: "5h", usedPercent: 50 }] },
    ]);

    const cachedSnapshots = await collectProviderUsageSnapshots(
      { ...selectedProfile, nowMs: 1_000 },
      query,
    );
    expect(cachedSnapshots).toEqual(snapshots);
    expect(run).toHaveBeenCalledTimes(3);

    // An explicit refresh re-reads the login but not the already-validated version.
    const signedOutSnapshots = await collectProviderUsageSnapshots(
      { ...selectedProfile, nowMs: 2_000 },
      { ...query, forceRefresh: true },
    );
    expect(run).toHaveBeenCalledTimes(4);
    expect(signedOutSnapshots).toMatchObject([{ status: "needs-auth", limits: [] }]);
  });

  it("keeps every helper's log in the scratch folder and probes the version once per binary", async () => {
    run
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce({ code: 0, stderr: "", stdout: nativeOutput([]) })
      .mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce({ code: 0, stderr: "", stdout: nativeOutput([]) });

    await antigravityUsageFetcher.fetch(ctx);
    await antigravityUsageFetcher.fetch(ctx);

    const commands = run.mock.calls.map((call) => call[1][0]);
    expect(commands).toEqual(["--version", "models", "--print", "models", "--print"]);
    for (const call of run.mock.calls) {
      const args = call[1];
      const logFile = args[args.indexOf("--log-file") + 1];
      expect(logFile).toMatch(/synara-agy-usage-[^/]+\/agy\.log$/);
    }
  });

  it("retries a helper without --log-file when this agy rejects the flag", async () => {
    run
      .mockResolvedValueOnce({ code: 1, stderr: "Error: unknown flag: --log-file", stdout: "" })
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce(signedOut);

    const snapshot = await antigravityUsageFetcher.fetch(ctx);

    expect(snapshot.status).toBe("needs-auth");
    expect(run.mock.calls[1]?.[1]).toEqual(["--version"]);
  });

  it.each(["agy 1.1.10", "version unavailable"])(
    "does not send /usage as a prompt when the version probe returns %s",
    async (stdout) => {
      run.mockResolvedValueOnce({ code: 0, stderr: "", stdout });

      const snapshot = await antigravityUsageFetcher.fetch(ctx);

      expect(snapshot.status).toBe("error");
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[1][0]).toBe("--version");
    },
  );

  it("never runs /usage, which opens a sign-in page, while agy is signed out", async () => {
    run.mockResolvedValueOnce(supportedVersion).mockResolvedValueOnce(signedOut);

    const snapshot = await antigravityUsageFetcher.fetch(ctx);

    expect(snapshot).toMatchObject({ status: "needs-auth", limits: [] });
    expect(run.mock.calls.map((call) => call[1][0])).toEqual(["--version", "models"]);
  });

  it("reports an error without running /usage when the sign-in check fails", async () => {
    run
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce({ code: 1, stderr: "network down", stdout: "" });

    const snapshot = await antigravityUsageFetcher.fetch(ctx);

    expect(snapshot.status).toBe("error");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "interactive authentication",
      code: 1,
      stdout: "",
      stderr:
        "Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/test",
      status: "needs-auth",
    },
    {
      name: "a successful report without subscription quotas",
      code: 0,
      stdout: nativeOutput([]),
      stderr: "",
      status: "ok",
    },
    {
      name: "a process failure",
      code: 1,
      stdout: "",
      stderr: "raw provider diagnostic",
      status: "error",
    },
    { name: "a model turn", code: 0, stdout: nativeOutput([], 1), stderr: "", status: "error" },
  ])("handles $name without leaking native output", async ({ status, ...result }) => {
    run
      .mockResolvedValueOnce(supportedVersion)
      .mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce(result);
    const snapshot = await antigravityUsageFetcher.fetch(ctx);
    expect(snapshot).toMatchObject({ status, limits: [] });
    expect(snapshot.detail ?? "").not.toMatch(
      /https:\/\/accounts\.google\.com|raw provider diagnostic/u,
    );
  });
});

describe("Antigravity live limits from `agy usage`", () => {
  it("reads the quota with `agy usage --json` from 1.5.22 on", async () => {
    run.mockResolvedValueOnce(usageCommandVersion).mockResolvedValueOnce({
      code: 0,
      stderr: "",
      stdout: usageCommandOutput([
        {
          name: "Gemini Models",
          buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.25 }],
        },
      ]),
    });

    const snapshot = await antigravityUsageFetcher.fetch(ctx);

    // The fork redirects agy's per-run log into the scratch directory with --log-file.
    expect(run.mock.calls[1]?.[1]).toEqual(["usage", "--json", "--log-file", expect.any(String)]);
    expect(snapshot).toMatchObject({
      status: "ok",
      limits: [{ window: "Weekly", usedPercent: 75, windowDurationMins: 10_080 }],
    });
  });

  it("reports a signed-out account as needing sign-in", async () => {
    run.mockResolvedValueOnce(usageCommandVersion).mockResolvedValueOnce({
      code: 1,
      stdout: "",
      stderr:
        "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n",
    });

    expect(await antigravityUsageFetcher.fetch(ctx)).toMatchObject({
      status: "needs-auth",
      limits: [],
    });
  });

  it("keeps `/usage` in print mode before 1.5.22", async () => {
    run
      .mockResolvedValueOnce({ code: 0, stderr: "", stdout: "1.5.21" })
      .mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce({ code: 0, stderr: "", stdout: nativeOutput([]) });

    const snapshot = await antigravityUsageFetcher.fetch(ctx);

    expect(run.mock.calls[2]?.[1]?.slice(0, 2)).toEqual(["--print", "/usage"]);
    expect(snapshot.status).toBe("ok");
  });
});
