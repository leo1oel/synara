// FILE: providerUsage/keychainPrompts.test.ts
// Purpose: Regression for repeated macOS Keychain prompts. Every `security find-generic-password`
// read of an item whose ACL lacks `security` raises a SecurityAgent prompt, so periodic usage
// refreshes must read each item at most once and must not retry a denied or failed read, not even
// on the usage page's Refresh, until the server restarts. `security` is faked at the exec boundary;
// the real Keychain is never touched.

import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServerListProviderUsageInput } from "@synara/contracts";
import { outboundHttp } from "@synara/shared/outboundHttp";

type FakeOutcome =
  | { kind: "granted"; value: string }
  | { kind: "missing" }
  | { kind: "denied" }
  | { kind: "timeout" };

const fakeSecurity = vi.hoisted(() => ({
  calls: [] as Array<{ file: string; service: string; account: string | null }>,
  items: new Map<string, () => FakeOutcome>(),
  gate: null as Promise<void> | null,
}));

function itemKey(service: string, account: string | null): string {
  return `${service}\u0000${account ?? ""}`;
}

// One fake for every exec path: credentials.ts (promisified), droidSecureStorage.ts (callback),
// and cursorSafeStorage.ts (through the shared process runtime). Any non-`security` exec fails.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  type Callback = (error: Error | null, stdout: string, stderr: string) => void;
  const run = (file: string, args: ReadonlyArray<string>, callback: Callback) => {
    const flag = (name: string) => {
      const index = args.indexOf(name);
      return index >= 0 ? (args[index + 1] ?? null) : null;
    };
    if (nodePath.basename(file) !== "security" || args[0] !== "find-generic-password") {
      queueMicrotask(() => callback(new Error(`unexpected exec ${file}`), "", ""));
      return;
    }
    const service = flag("-s") ?? "";
    const account = flag("-a");
    fakeSecurity.calls.push({ file, service, account });
    const respond = () => {
      const outcome = fakeSecurity.items.get(itemKey(service, account))?.() ?? { kind: "missing" };
      if (outcome.kind === "granted") {
        callback(null, `${outcome.value}\n`, "");
        return;
      }
      const error = Object.assign(new Error("security failed"), {
        code: outcome.kind === "missing" ? 44 : outcome.kind === "denied" ? 51 : null,
        killed: outcome.kind === "timeout",
        signal: outcome.kind === "timeout" ? "SIGTERM" : null,
      });
      callback(error, "", "");
    };
    void (fakeSecurity.gate ?? Promise.resolve()).then(respond);
  };
  const execFile = Object.assign(
    (file: string, args: ReadonlyArray<string>, _options: unknown, callback: Callback) => {
      run(file, args, callback);
      return { stdin: { end() {} }, on() {}, once() {}, pid: 1 };
    },
    {
      [promisify.custom]: (file: string, args: ReadonlyArray<string>) =>
        new Promise((resolve, reject) =>
          run(file, args, (error, stdout, stderr) =>
            error ? reject(error) : resolve({ stdout, stderr }),
          ),
        ),
    },
  );
  return { ...actual, execFile, default: { ...actual, execFile } };
});

vi.mock("../providerUsageSnapshot", () => ({
  loadLocalProviderUsageLines: async () => [],
}));

const { __resetProviderUsageCacheForTests, collectProviderUsageSnapshots, listProviderUsage } =
  await import("./index");
const { ServerConfig } = await import("../config");
const { ServerSettingsService } = await import("../serverSettings");
const { __resetClaudeUsageRateLimitState, __setClaudeAuthNudgeDepsForTests } =
  await import("./providers/claude");
const { __resetDroidUsageRateLimitState } = await import("./providers/droid");
const { __resetKeychainReadsForTests } = await import("./keychainReads");

const NOW_MS = 1_780_000_000_000;
const MINUTE_MS = 60_000;
const CLAUDE_SERVICE = "Claude Code-credentials";
const FACTORY_SERVICE = "Factory CLI";
const FACTORY_ACCOUNT = "auth-encryption-key-security-cli";
const CURSOR_SAFE_STORAGE_SERVICE = "Cursor Safe Storage";
const tempDirs: string[] = [];

function makeHome(): string {
  const homeDir = mkdtempSync(nodePath.join(os.tmpdir(), "synara-keychain-prompts-"));
  tempDirs.push(homeDir);
  return homeDir;
}

function jwtExpiring(expiresAtMs: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expiresAtMs / 1000) })).toString(
    "base64url",
  );
  return `header.${payload}.signature`;
}

function writeFactoryLogin(homeDir: string, key: Buffer, accessToken: string): void {
  const factoryHome = nodePath.join(homeDir, ".factory");
  mkdirSync(factoryHome, { recursive: true });
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ access_token: accessToken }), "utf8"),
    cipher.final(),
  ]);
  writeFileSync(
    nodePath.join(factoryHome, "auth.v2.loginkeychain"),
    [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64")).join(":"),
    "utf8",
  );
}

// Cursor 3.27+ keeps its access token sealed with Electron safeStorage in state.vscdb: the
// "cursor-safe-storage:v1:" envelope around "v10" + AES-128-CBC under the Keychain key.
function writeSealedCursorLogin(
  homeDir: string,
  safeStoragePassword: string,
  expiresAtMs = NOW_MS + 24 * 60 * MINUTE_MS,
): void {
  const globalStorage = nodePath.join(
    homeDir,
    "Library",
    "Application Support",
    "Cursor",
    "User",
    "globalStorage",
  );
  mkdirSync(globalStorage, { recursive: true });
  const key = pbkdf2Sync(safeStoragePassword, "saltysalt", 1003, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  const sealed = Buffer.concat([
    Buffer.from("v10", "ascii"),
    cipher.update(jwtExpiring(expiresAtMs), "utf8"),
    cipher.final(),
  ]);
  const database = new DatabaseSync(nodePath.join(globalStorage, "state.vscdb"));
  database.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
  database
    .prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)")
    .run("cursorAuth/accessToken", `cursor-safe-storage:v1:${sealed.toString("base64")}`);
  database.close();
}

function claudeKeychainValue(accessToken: string): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken,
      expiresAt: NOW_MS + 8 * 60 * MINUTE_MS,
      scopes: ["user:profile"],
    },
  });
}

function stubUsageEndpoints(): void {
  vi.spyOn(outboundHttp, "request").mockImplementation(async (input) => {
    const url = String(input.url);
    const json = url.includes("anthropic.com")
      ? { five_hour: { utilization: 12 } }
      : {
          usesTokenRateLimitsBilling: true,
          limits: {
            standard: {
              fiveHour: { usedPercent: 15, windowEnd: "2026-09-04T02:36:34.535Z" },
            },
          },
        };
    return {
      status: 200,
      headers: new Headers({ "Content-Type": "application/json" }),
      body: new TextEncoder().encode(JSON.stringify(json)),
      url,
    };
  });
}

function callsFor(service: string): number {
  return fakeSecurity.calls.filter((call) => call.service === service).length;
}

async function refresh(homeDir: string, nowMs: number, forceRefresh = false) {
  return collectProviderUsageSnapshots(
    { homeDir, env: { USER: "tester", HOME: homeDir }, platform: "darwin", nowMs },
    { providers: ["claudeAgent", "droid"], forceRefresh },
  );
}

/** The usage panel and header chip poll; advance past every snapshot TTL between rounds. */
async function pollRounds(homeDir: string, rounds: number) {
  let last: Awaited<ReturnType<typeof refresh>> = [];
  for (let round = 0; round < rounds; round += 1) {
    last = await refresh(homeDir, NOW_MS + round * 6 * MINUTE_MS);
  }
  return last;
}

beforeEach(() => {
  fakeSecurity.calls.length = 0;
  fakeSecurity.items.clear();
  fakeSecurity.gate = null;
  __resetProviderUsageCacheForTests();
  __resetClaudeUsageRateLimitState();
  __resetDroidUsageRateLimitState();
  __resetKeychainReadsForTests();
  // No test may exec a real `claude` binary or take the process-wide auth-status lock.
  __setClaudeAuthNudgeDepsForTests({
    acquireLock: async () => () => {},
    runAuthStatus: async () => {},
  });
  stubUsageEndpoints();
});

afterEach(() => {
  vi.restoreAllMocks();
  __setClaudeAuthNudgeDepsForTests(null);
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("keychain prompts across usage refreshes", () => {
  it("reads each granted item once and keeps showing usage", async () => {
    const homeDir = makeHome();
    const factoryKey = randomBytes(32);
    writeFactoryLogin(homeDir, factoryKey, jwtExpiring(NOW_MS + 24 * 60 * MINUTE_MS));
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, "tester"), () => ({
      kind: "granted",
      value: claudeKeychainValue("claude-token"),
    }));
    fakeSecurity.items.set(itemKey(FACTORY_SERVICE, FACTORY_ACCOUNT), () => ({
      kind: "granted",
      value: factoryKey.toString("base64"),
    }));

    const snapshots = await pollRounds(homeDir, 10);

    expect(callsFor(CLAUDE_SERVICE)).toBe(1);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);
    expect(snapshots.find((snapshot) => snapshot.provider === "claudeAgent")?.status).toBe("ok");
    expect(snapshots.find((snapshot) => snapshot.provider === "droid")?.status).toBe("ok");
  });

  it.each([
    ["denied", { kind: "denied" } as const],
    ["timed out", { kind: "timeout" } as const],
  ])("does not retry a %s read on later polls or a forced refresh", async (_label, outcome) => {
    const homeDir = makeHome();
    writeFactoryLogin(homeDir, randomBytes(32), jwtExpiring(NOW_MS + 24 * 60 * MINUTE_MS));
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, "tester"), () => outcome);
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, null), () => outcome);
    fakeSecurity.items.set(itemKey(FACTORY_SERVICE, FACTORY_ACCOUNT), () => outcome);

    await pollRounds(homeDir, 10);

    // One prompt per item, and a refused account item never falls through to a second prompt.
    expect(callsFor(CLAUDE_SERVICE)).toBe(1);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);

    await refresh(homeDir, NOW_MS + 70 * MINUTE_MS, true);
    await pollRounds(homeDir, 3);
    expect(callsFor(CLAUDE_SERVICE)).toBe(1);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);
  });

  // lattice-writer/lattice#1515: a refused "Cursor Safe Storage" prompt came back after a later
  // refresh of every provider's usage.
  it("keeps a refused Cursor Safe Storage read through polls and a forced refresh of every provider", async () => {
    const homeDir = makeHome();
    writeSealedCursorLogin(homeDir, "cursor-safe-storage-password");
    fakeSecurity.items.set(itemKey(CURSOR_SAFE_STORAGE_SERVICE, "Cursor"), () => ({
      kind: "denied",
    }));
    const refreshEveryProvider = (nowMs: number, forceRefresh: boolean) =>
      collectProviderUsageSnapshots(
        { homeDir, env: { USER: "tester", HOME: homeDir }, platform: "darwin", nowMs },
        { providers: ["claudeAgent", "droid", "cursor"], forceRefresh },
      );

    await refreshEveryProvider(NOW_MS, false);
    expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(1);

    for (let round = 1; round <= 5; round += 1) {
      await refreshEveryProvider(NOW_MS + round * 6 * MINUTE_MS, false);
    }
    const forced = (await refreshEveryProvider(NOW_MS + 40 * MINUTE_MS, true)).find(
      (snapshot) => snapshot.provider === "cursor",
    );
    await refreshEveryProvider(NOW_MS + 46 * MINUTE_MS, true);

    expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(1);
    expect(forced?.status).toBe("needs-auth");
  });

  it("keeps a refused Factory key when droid rewrites its credential file", async () => {
    const homeDir = makeHome();
    writeFactoryLogin(homeDir, randomBytes(32), jwtExpiring(NOW_MS + 24 * 60 * MINUTE_MS));
    fakeSecurity.items.set(itemKey(FACTORY_SERVICE, FACTORY_ACCOUNT), () => ({ kind: "denied" }));

    await pollRounds(homeDir, 5);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);

    // A routine token refresh re-encrypts auth.v2.loginkeychain; it is not a reason to prompt.
    writeFactoryLogin(homeDir, randomBytes(32), jwtExpiring(NOW_MS + 48 * 60 * MINUTE_MS));
    await pollRounds(homeDir, 5);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);

    await refresh(homeDir, NOW_MS + 70 * MINUTE_MS, true);
    await pollRounds(homeDir, 3);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);
  });

  it("prompts once for a Factory key that does not open an unchanged credential file", async () => {
    const homeDir = makeHome();
    writeFactoryLogin(homeDir, randomBytes(32), jwtExpiring(NOW_MS + 24 * 60 * MINUTE_MS));
    let storedKey = randomBytes(32);
    fakeSecurity.items.set(itemKey(FACTORY_SERVICE, FACTORY_ACCOUNT), () => ({
      kind: "granted",
      value: storedKey.toString("base64"),
    }));

    await pollRounds(homeDir, 5);
    await refresh(homeDir, NOW_MS + 70 * MINUTE_MS, true);
    expect(callsFor(FACTORY_SERVICE)).toBe(1);

    // A re-login writes a new key and re-encrypts the file with it: re-read the key once.
    storedKey = randomBytes(32);
    writeFactoryLogin(homeDir, storedKey, jwtExpiring(NOW_MS + 48 * 60 * MINUTE_MS));
    const snapshots = await refresh(homeDir, NOW_MS + 80 * MINUTE_MS);
    await pollRounds(homeDir, 3);
    expect(callsFor(FACTORY_SERVICE)).toBe(2);
    expect(snapshots.find((snapshot) => snapshot.provider === "droid")?.status).toBe("ok");
  });

  it("re-reads a legacy Cursor Keychain token once after it expires", async () => {
    const homeDir = makeHome();
    let token = jwtExpiring(NOW_MS - MINUTE_MS);
    fakeSecurity.items.set(itemKey("cursor-access-token", null), () => ({
      kind: "granted",
      value: token,
    }));
    const refreshCursor = (nowMs: number) =>
      collectProviderUsageSnapshots(
        { homeDir, env: { USER: "tester", HOME: homeDir }, platform: "darwin", nowMs },
        { providers: ["cursor"] },
      );

    const [expired] = await refreshCursor(NOW_MS);
    expect(expired?.status).toBe("needs-auth");
    expect(callsFor("cursor-access-token")).toBe(1);

    token = jwtExpiring(NOW_MS + 24 * 60 * MINUTE_MS);
    let snapshots: Awaited<ReturnType<typeof refreshCursor>> = [];
    for (let round = 1; round <= 5; round += 1) {
      snapshots = await refreshCursor(NOW_MS + round * 6 * MINUTE_MS);
    }
    expect(snapshots[0]?.status).toBe("ok");
    expect(callsFor("cursor-access-token")).toBe(2);
  });

  it("re-reads the Claude item once after the CLI refreshes an expired token", async () => {
    const homeDir = makeHome();
    let stored = JSON.stringify({
      claudeAiOauth: {
        accessToken: "expired",
        expiresAt: NOW_MS - MINUTE_MS,
        scopes: ["user:profile"],
      },
    });
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, "tester"), () => ({
      kind: "granted",
      value: stored,
    }));
    __setClaudeAuthNudgeDepsForTests({
      acquireLock: async () => () => {},
      runAuthStatus: async () => {
        stored = claudeKeychainValue("rotated");
      },
    });

    const snapshots = await pollRounds(homeDir, 5);

    expect(callsFor(CLAUDE_SERVICE)).toBe(2);
    expect(snapshots.find((snapshot) => snapshot.provider === "claudeAgent")?.status).toBe("ok");
  });

  it("does not re-read a valid Claude Keychain item for a stale credentials file", async () => {
    const homeDir = makeHome();
    mkdirSync(nodePath.join(homeDir, ".claude"), { recursive: true });
    writeFileSync(
      nodePath.join(homeDir, ".claude", ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "leftover",
          expiresAt: NOW_MS - MINUTE_MS,
          scopes: ["user:profile"],
        },
      }),
      "utf8",
    );
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, "tester"), () => ({
      kind: "granted",
      value: claudeKeychainValue("claude-token"),
    }));

    await pollRounds(homeDir, 5);
    await refresh(homeDir, NOW_MS + 70 * MINUTE_MS, true);
    const snapshots = await refresh(homeDir, NOW_MS + 80 * MINUTE_MS, true);

    expect(callsFor(CLAUDE_SERVICE)).toBe(1);
    expect(snapshots.find((snapshot) => snapshot.provider === "claudeAgent")?.status).toBe("ok");
  });

  it("falls back to the service-only Claude item only when the account item is missing", async () => {
    const homeDir = makeHome();
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, null), () => ({
      kind: "granted",
      value: claudeKeychainValue("claude-token"),
    }));

    const snapshots = await pollRounds(homeDir, 10);

    expect(fakeSecurity.calls.filter((call) => call.account === "tester")).toHaveLength(1);
    expect(fakeSecurity.calls.filter((call) => call.account === null)).toHaveLength(1);
    expect(snapshots.find((snapshot) => snapshot.provider === "claudeAgent")?.status).toBe("ok");
  });

  it("shares one in-flight read between concurrent refreshes", async () => {
    const homeDir = makeHome();
    let release!: () => void;
    fakeSecurity.gate = new Promise((resolve) => {
      release = resolve;
    });
    fakeSecurity.items.set(itemKey(CLAUDE_SERVICE, "tester"), () => ({
      kind: "granted",
      value: claudeKeychainValue("claude-token"),
    }));

    const pending = Promise.all([
      refresh(homeDir, NOW_MS),
      refresh(homeDir, NOW_MS, true),
      refresh(homeDir, NOW_MS + MINUTE_MS),
    ]);
    await vi.waitFor(() => expect(callsFor(CLAUDE_SERVICE)).toBe(1));
    release();
    await pending;

    expect(callsFor(CLAUDE_SERVICE)).toBe(1);
  });
});

// Intent: a provider hidden with "Show X in the provider picker" is not polled for usage, so its
// Keychain item is never read. Clients send the hidden providers as excludeProviders; this goes
// through server.listProviderUsage with every enabled provider and the real Cursor fetcher.
describe("usage batches that leave Cursor out", () => {
  const originalPlatform = process.platform;

  // Two polls and the usage page's Refresh, as one window does while it stays open.
  async function pollAndRefresh(homeDir: string, input: ServerListProviderUsageInput) {
    const configLayer = ServerConfig.layerTest(process.cwd(), makeHome(), { homeDir }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const layer = Layer.mergeAll(
      NodeServices.layer,
      configLayer,
      ServerSettingsService.layerTest(),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* listProviderUsage(input);
        yield* listProviderUsage(input);
        yield* listProviderUsage({ ...input, forceRefresh: true });
      }).pipe(Effect.provide(layer), Effect.scoped),
    );
  }

  beforeEach(() => {
    // The prompt exists only on macOS; the batch takes its platform from the process.
    Object.defineProperty(process, "platform", { value: "darwin" });
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    vi.unstubAllEnvs();
  });

  it.each([
    ["the full batch with Cursor hidden", { excludeProviders: ["cursor"] }, 0],
    [
      "the other-providers batch with Cursor hidden",
      { excludeProvider: "antigravity", excludeProviders: ["cursor"] },
      0,
    ],
    ["the full batch with nothing hidden (control)", {}, 1],
  ] satisfies ReadonlyArray<[string, ServerListProviderUsageInput, number]>)(
    "%s",
    async (_label, input, expectedReads) => {
      const homeDir = makeHome();
      writeSealedCursorLogin(homeDir, "cursor-safe-storage-password");
      fakeSecurity.items.set(itemKey(CURSOR_SAFE_STORAGE_SERVICE, "Cursor"), () => ({
        kind: "denied",
      }));
      vi.stubEnv("HOME", homeDir);
      vi.stubEnv("USER", "tester");
      // An empty PATH: no provider CLI (agy, claude, codex) can start from this test.
      vi.stubEnv("PATH", makeHome());

      await pollAndRefresh(homeDir, input);

      expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(expectedReads);
    },
  );

  // Intent (lattice-writer/lattice#1515): a denied Cursor Keychain read reports why Keychain
  // access is needed, stays denied across global refreshes and restarts, and recovers on an
  // explicit Cursor-specific retry once the user grants access.
  it("reports Cursor Keychain denial, keeps it across restart, and recovers on Cursor-only retry", async () => {
    const homeDir = makeHome();
    const baseDir = makeHome();
    const password = "cursor-safe-storage-password";
    writeSealedCursorLogin(homeDir, password, Date.now() + 24 * 60 * MINUTE_MS);
    let allow = false;
    fakeSecurity.items.set(itemKey(CURSOR_SAFE_STORAGE_SERVICE, "Cursor"), () =>
      allow ? { kind: "granted", value: password } : { kind: "denied" },
    );
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("SYNARA_HOME", baseDir);
    vi.stubEnv("USER", "tester");
    vi.stubEnv("PATH", makeHome());

    const runWithFreshServer = (input: ServerListProviderUsageInput) => {
      const configLayer = ServerConfig.layerTest(process.cwd(), baseDir, { homeDir }).pipe(
        Layer.provide(NodeServices.layer),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        configLayer,
        ServerSettingsService.layerTest(),
      );
      return Effect.runPromise(listProviderUsage(input).pipe(Effect.provide(layer), Effect.scoped));
    };

    const first = (await runWithFreshServer({ provider: "cursor" }))[0];
    expect(first?.status).toBe("needs-auth");
    expect(first?.keychainAccessDenied).toBe(true);
    expect(first?.detail).toContain("Cursor Safe Storage");
    expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(1);

    // Simulated server restart + global refresh must not prompt again.
    __resetKeychainReadsForTests();
    __resetProviderUsageCacheForTests();
    const afterRestart = (await runWithFreshServer({ forceRefresh: true })).find(
      (snapshot) => snapshot.provider === "cursor",
    );
    expect(afterRestart?.keychainAccessDenied).toBe(true);
    expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(1);

    // Explicit Cursor-specific retry prompts again and succeeds once access is allowed.
    allow = true;
    const retried = (
      await runWithFreshServer({
        provider: "cursor",
        forceRefresh: true,
        retryKeychainAccess: true,
      })
    )[0];
    expect(retried?.status).toBe("ok");
    expect(retried?.keychainAccessDenied).toBeUndefined();
    expect(callsFor(CURSOR_SAFE_STORAGE_SERVICE)).toBe(2);
  });
});
