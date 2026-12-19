// Intent: a Cursor switched off in settings.json (`providers.cursor.enabled: false` or its
// instance entry) must never read "Cursor Safe Storage" on a usage poll, a forced refresh or
// any sidecar launch (LATT-16).
// `security` is faked at the exec boundary; the real Keychain is never touched. The settings file
// goes through the real ServerSettingsLive loader, and a "restart" is a new settings layer over
// the same file plus a cleared in-memory Keychain-read and usage cache, as a new sidecar has.

import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outboundHttp } from "@synara/shared/outboundHttp";

const fakeSecurity = vi.hoisted(() => ({
  calls: [] as Array<{ service: string; account: string | null }>,
}));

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
    fakeSecurity.calls.push({ service: flag("-s") ?? "", account: flag("-a") });
    // Every item is refused, as when the writer presses Deny on the prompt.
    queueMicrotask(() =>
      callback(Object.assign(new Error("security failed"), { code: 51 }), "", ""),
    );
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

const { ServerConfig } = await import("../config");
const { ServerSettingsLive, ServerSettingsService } = await import("../serverSettings");
const { __resetProviderUsageCacheForTests, listProviderUsage } = await import("./index");
const { __resetKeychainReadsForTests } = await import("./keychainReads");

const CURSOR_SAFE_STORAGE = "Cursor Safe Storage";
const tempDirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(nodePath.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSealedCursorLogin(homeDir: string): void {
  const globalStorage = nodePath.join(
    homeDir,
    "Library",
    "Application Support",
    "Cursor",
    "User",
    "globalStorage",
  );
  mkdirSync(globalStorage, { recursive: true });
  const key = pbkdf2Sync("not-the-real-key", "saltysalt", 1003, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  const sealed = Buffer.concat([
    Buffer.from("v10", "ascii"),
    cipher.update("header.payload.signature", "utf8"),
    cipher.final(),
  ]);
  const database = new DatabaseSync(nodePath.join(globalStorage, "state.vscdb"));
  database.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
  database
    .prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)")
    .run("cursorAuth/accessToken", `cursor-safe-storage:v1:${sealed.toString("base64")}`);
  database.close();
}

function cursorReads(): number {
  return fakeSecurity.calls.filter((call) => call.service === CURSOR_SAFE_STORAGE).length;
}

// One sidecar lifetime: load the settings file through the real loader, poll usage twice and
// press Refresh once. Returns what the loaded settings said about Cursor.
async function runSidecar(baseDir: string, homeDir: string) {
  __resetKeychainReadsForTests();
  __resetProviderUsageCacheForTests();
  const configLayer = ServerConfig.layerTest(process.cwd(), baseDir, { homeDir }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const base = Layer.merge(NodeServices.layer, configLayer);
  const layer = Layer.merge(base, ServerSettingsLive.pipe(Layer.provide(base)));
  return Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      yield* service.start;
      const settings = yield* service.getSettings;
      yield* listProviderUsage({});
      yield* listProviderUsage({});
      yield* listProviderUsage({ forceRefresh: true });
      return {
        loadedProvidersCursorEnabled: settings.providers.cursor.enabled,
        loadedInstanceCursor: settings.providerInstances.cursor ?? null,
      };
    }).pipe(Effect.scoped, Effect.provide(layer)) as Effect.Effect<
      {
        loadedProvidersCursorEnabled: boolean;
        loadedInstanceCursor: unknown;
      },
      never,
      never
    >,
  );
}

async function writeSettingsFile(baseDir: string, settings: unknown): Promise<string> {
  // Ask the config layer where it keeps settings.json for this base directory.
  const configLayer = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const settingsPath = await Effect.runPromise(
    Effect.gen(function* () {
      return (yield* ServerConfig).settingsPath;
    }).pipe(Effect.scoped, Effect.provide(configLayer)) as Effect.Effect<string, never, never>,
  );
  mkdirSync(nodePath.dirname(settingsPath), { recursive: true });
  writeFileSync(
    settingsPath,
    JSON.stringify({ revision: 1, migrationVersion: 3, settings }, null, 2),
    "utf8",
  );
  return settingsPath;
}

beforeEach(() => {
  // "Cursor Safe Storage" is a macOS Keychain item, and the usage poll takes its platform from
  // the process: on a Linux runner Cursor is looked for under ~/.config and the Keychain is never
  // asked, so every count would be 0 and the switched-off cases would pass without checking
  // anything.
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  fakeSecurity.calls.length = 0;
  vi.spyOn(outboundHttp, "request").mockRejectedValue(new Error("no network in this test"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Cursor switched off in settings.json", () => {
  // Reads after the first launch and after the second. Disabled Cursor never reads at all;
  // enabled Cursor reads once on the first launch and stays refused across the second launch
  // because Keychain refusals now persist in keychain-denials.json under SYNARA_HOME (lattice-writer/lattice#1515).
  it.each([
    ["providers.cursor.enabled false", { providers: { cursor: { enabled: false } } }, [0, 0]],
    [
      "providerInstances.cursor enabled false",
      { providerInstances: { cursor: { driver: "cursor", enabled: false } } },
      [0, 0],
    ],
    [
      "an explicit enabled instance wins over providers.cursor.enabled false",
      {
        providers: { cursor: { enabled: false } },
        providerInstances: { cursor: { driver: "cursor", enabled: true } },
      },
      [1, 1],
    ],
    ["nothing switched off (control)", {}, [1, 1]],
  ])("%s", async (_label, settings, [expectedFirst, expectedSecond]) => {
    const homeDir = makeDir("synara-cursor-off-home-");
    const baseDir = makeDir("synara-cursor-off-base-");
    writeSealedCursorLogin(homeDir);
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("SYNARA_HOME", baseDir);
    await writeSettingsFile(baseDir, settings);

    await runSidecar(baseDir, homeDir);
    const afterFirstLaunch = cursorReads();
    await runSidecar(baseDir, homeDir);

    expect([afterFirstLaunch, cursorReads()]).toEqual([expectedFirst, expectedSecond]);
  });

  it("stays refused across launches until an explicit Cursor-specific Keychain retry", async () => {
    const homeDir = makeDir("synara-cursor-retry-home-");
    const baseDir = makeDir("synara-cursor-retry-base-");
    writeSealedCursorLogin(homeDir);
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("SYNARA_HOME", baseDir);
    await writeSettingsFile(baseDir, {});

    await runSidecar(baseDir, homeDir);
    expect(cursorReads()).toBe(1);

    // Second launch: routine polls + global forceRefresh (even with retryKeychainAccess without
    // a specific provider) must not re-prompt Cursor Safe Storage.
    __resetKeychainReadsForTests();
    __resetProviderUsageCacheForTests();
    const configLayer = ServerConfig.layerTest(process.cwd(), baseDir, { homeDir }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const base = Layer.merge(NodeServices.layer, configLayer);
    const layer = Layer.merge(base, ServerSettingsLive.pipe(Layer.provide(base)));
    const snapshotsAfterGlobal = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.start;
        yield* listProviderUsage({});
        return yield* listProviderUsage({ forceRefresh: true, retryKeychainAccess: true });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
    expect(cursorReads()).toBe(1);
    const cursorSnapshot = snapshotsAfterGlobal.find((s) => s.provider === "cursor");
    expect(cursorSnapshot?.keychainAccessDenied).toBe(true);
    expect(cursorSnapshot?.detail).toContain("Cursor Safe Storage");

    // Explicit Cursor-specific retry clears Cursor's persisted refusal and triggers a second read.
    await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.start;
        yield* listProviderUsage({
          provider: "cursor",
          forceRefresh: true,
          retryKeychainAccess: true,
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
    expect(cursorReads()).toBe(2);
  });
});
