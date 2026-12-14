// FILE: providerUsage/providers/antigravity.ts
// Purpose: Convert the native Antigravity quota report (`agy usage`, or `/usage` on older CLIs)
// into Synara's live usage snapshot.
// The CLI owns Google sign-in, credential storage, and refresh.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerProviderUsageLimit } from "@synara/contracts";

import { runAntigravityHelperProcess } from "../../provider/antigravityCli";
import { compareSemverVersions, parseGenericCliVersion } from "../../provider/providerMaintenance";
import {
  asRecord,
  asString,
  buildSnapshot,
  errorSnapshot,
  isoFromString,
  needsAuthSnapshot,
} from "../parse";
import type { ProviderUsageFetcher } from "../types";

const PROVIDER = "antigravity";
const SOURCE = "antigravity-cli";
// Earlier versions may send /usage to the model as a regular prompt in print mode.
const MINIMUM_NATIVE_USAGE_VERSION = "1.1.11";
// `agy usage` reads the quota without a model turn. Signed out, it says so and exits, where
// `--print /usage` starts a Google sign-in.
const USAGE_COMMAND_VERSION = "1.5.22";
const VERSION_PROBE_TIMEOUT_MS = 3_000;
const SIGN_IN_CHECK_TIMEOUT_MS = 10_000;
const SIGN_IN_PROMPT = "Authentication required. Please visit the URL to log in";
const USAGE_SIGN_IN_PROMPT = "Please sign in to view account usage";
const WINDOW_MINUTES = { "5h": 300, weekly: 10_080 } as const;

// Preserve the primary Gemini window labels selected by the existing usage rings.
function readLimit(value: unknown, groupName: string): ServerProviderUsageLimit | undefined {
  const bucket = asRecord(value);
  const fraction = bucket?.remaining_fraction;
  if (bucket?.disabled === true || typeof fraction !== "number" || !Number.isFinite(fraction)) {
    return undefined;
  }
  const rawWindow = bucket?.window;
  const window = rawWindow === "5h" ? "5h" : rawWindow === "weekly" ? "Weekly" : undefined;
  const id = bucket?.id;
  const primary = id === "gemini-5h" || id === "gemini-weekly";
  const label = window ? (primary ? window : `${groupName} ${window}`) : asString(bucket?.name);
  if (!label) return undefined;
  const resetsAt = isoFromString(bucket?.reset_time);
  return {
    window: label,
    usedPercent: Math.min(100, Math.max(0, (1 - fraction) * 100)),
    ...(resetsAt ? { resetsAt } : {}),
    // The usage panel normalizes standard durations to bare labels, so retain the names of other pools.
    ...(primary && (rawWindow === "5h" || rawWindow === "weekly")
      ? { windowDurationMins: WINDOW_MINUTES[rawWindow] }
      : {}),
  };
}

// Only accept the CLI-owned command result. A model response is never a quota report; only
// print mode can run one, and `agy usage` reports no turn count.
function readLimits(stdout: string, printMode: boolean): ServerProviderUsageLimit[] | undefined {
  const report = asRecord(JSON.parse(stdout));
  const command = asRecord(report?.command);
  const groups = asRecord(command?.data)?.groups;
  if (
    report?.status !== "SUCCESS" ||
    (printMode && report.num_turns !== 0) ||
    command?.name !== "usage" ||
    !Array.isArray(groups)
  ) {
    return undefined;
  }
  const limits: ServerProviderUsageLimit[] = [];
  for (const value of groups) {
    const group = asRecord(value);
    const groupName = asString(group?.name);
    if (!groupName || !Array.isArray(group?.buckets)) continue;
    for (const bucket of group.buckets) {
      const limit = readLimit(bucket, groupName);
      if (limit) limits.push(limit);
    }
  }
  return limits;
}

// A binary that passed the version gate stays passed: it is probed once per
// binary path, not on every usage read, and its version picks the usage command.
// Failures are never remembered, so an upgrade or reinstall is picked up on the next read.
const supportedBinaries = new Map<string, string>();

/** Test-only: forget which binaries passed the version probe. */
export function __resetAntigravityVersionProbeForTests(): void {
  supportedBinaries.clear();
}

const UNKNOWN_FLAG = /unknown (flag|option|argument)|unrecognized (flag|option|argument)/i;

// Without --log-file, agy writes one log per run under ~/.gemini/antigravity-cli/log,
// which a periodic read fills with thousands of files. If this agy rejects the flag
// for a subcommand, rerun without it rather than reporting the CLI as unavailable.
async function runHelperWithTempLog(
  binaryPath: string,
  args: string[],
  cwd: string,
  options: { baseEnvironment: NodeJS.ProcessEnv; timeoutMs: number; stopOnStderr?: string },
) {
  const run = (withLog: boolean) =>
    runAntigravityHelperProcess(
      binaryPath,
      withLog ? [...args, "--log-file", join(cwd, "agy.log")] : args,
      { cwd, ...options },
    );
  const logged = await run(true);
  if (logged.code !== 0 && UNKNOWN_FLAG.test(`${logged.stdout}\n${logged.stderr}`)) {
    return await run(false);
  }
  return logged;
}

export const antigravityUsageFetcher: ProviderUsageFetcher = {
  provider: PROVIDER,
  // Each read starts agy, which can refresh the Google token and write the OS keychain,
  // so reads inside the server's snapshot window must never reach it. Sign-in and binary
  // changes show up when the entry expires or Usage & limits forces a refresh.
  async cacheKey(ctx) {
    return `${PROVIDER}:${ctx.antigravityBinaryPath?.trim() || "agy"}:${ctx.homeDir}`;
  },
  async fetch(ctx) {
    const unavailable = () =>
      errorSnapshot(
        PROVIDER,
        ctx.nowMs,
        SOURCE,
        "Could not read limits from Antigravity. Check that the Antigravity CLI is installed and up to date.",
      );
    const binaryPath = ctx.antigravityBinaryPath?.trim() || "agy";
    const baseEnvironment = { HOME: ctx.homeDir, ...ctx.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
    let cwd: string | undefined;
    try {
      // A neutral cwd keeps the quota query outside projects and their local settings.
      cwd = await mkdtemp(join(tmpdir(), "synara-agy-usage-"));
      let version = supportedBinaries.get(binaryPath);
      if (version === undefined) {
        const probe = await runHelperWithTempLog(binaryPath, ["--version"], cwd, {
          baseEnvironment,
          timeoutMs: VERSION_PROBE_TIMEOUT_MS,
        });
        const probedVersion = parseGenericCliVersion(probe.stdout + "\n" + probe.stderr);
        if (
          probe.code !== 0 ||
          probedVersion === null ||
          compareSemverVersions(probedVersion, MINIMUM_NATIVE_USAGE_VERSION) < 0
        ) {
          return unavailable();
        }
        version = probedVersion;
        supportedBinaries.set(binaryPath, version);
      }

      const printMode = compareSemverVersions(version, USAGE_COMMAND_VERSION) < 0;
      // Signed out, `agy --print` opens Google's sign-in page in the default
      // browser, and NO_BROWSER does not stop it. `agy models` only prints
      // "Please sign in to view available models.", so check it first, as the
      // Providers page does. `agy usage` reports a signed-out account itself
      // without opening a browser, so it needs no pre-check.
      if (printMode) {
        const signInCheck = await runHelperWithTempLog(binaryPath, ["models"], cwd, {
          baseEnvironment,
          timeoutMs: SIGN_IN_CHECK_TIMEOUT_MS,
        });
        if (/\bsign in\b/i.test(`${signInCheck.stdout}\n${signInCheck.stderr}`)) {
          return needsAuthSnapshot(PROVIDER, ctx.nowMs, SOURCE);
        }
        if (signInCheck.code !== 0) return unavailable();
      }

      const usageOptions = { baseEnvironment, timeoutMs: 12_000, stopOnStderr: SIGN_IN_PROMPT };
      const result = printMode
        ? await runAntigravityHelperProcess(
            binaryPath,
            [
              "--print",
              "/usage",
              "--output-format",
              "json",
              "--print-timeout",
              "10s",
              "--settings",
              '{"disableSlashCommands":false}',
              "--disable-slash-commands=false",
              "--log-file",
              join(cwd, "agy.log"),
            ],
            { cwd, ...usageOptions },
          )
        : await runHelperWithTempLog(binaryPath, ["usage", "--json"], cwd, usageOptions);
      if (result.stderr.includes(SIGN_IN_PROMPT) || result.stderr.includes(USAGE_SIGN_IN_PROMPT))
        return needsAuthSnapshot(PROVIDER, ctx.nowMs, SOURCE);
      if (result.code === 0) {
        const limits = readLimits(result.stdout, printMode);
        if (limits)
          return buildSnapshot({
            provider: PROVIDER,
            nowMs: ctx.nowMs,
            source: SOURCE,
            status: "ok",
            limits,
          });
      }
    } catch {
      // Native output can contain login URLs and account metadata. Keep it out of snapshots.
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
    return unavailable();
  },
};
