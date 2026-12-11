// FILE: providerUsage/keychainReads.test.ts
// Purpose: Covers the Keychain read memory policy: granted secrets are reused, refusals are
// remembered for the life of the server whatever refreshes come, absent items are re-checked after
// a short TTL, a credential-file change or an explicit refresh, and a re-read for a rejected token
// runs once per secret or explicit refresh, never twice within one usage refresh.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetKeychainReadsForTests,
  classifySecurityResult,
  type KeychainReadOutcome,
  readKeychainItemOnce,
  resetKeychainReadsForExplicitRefresh,
} from "./keychainReads";

const ITEM = { service: "Example", account: "tester" };

function reader(...outcomes: KeychainReadOutcome[]) {
  return vi.fn(async () => outcomes.shift() ?? { kind: "missing" as const });
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_780_000_000_000 });
  __resetKeychainReadsForTests();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("classifySecurityResult", () => {
  it.each([
    ["a secret", null, "secret\n", { kind: "granted", value: "secret" }],
    ["empty output", null, " \n", { kind: "missing" }],
    ["exit 44", Object.assign(new Error("x"), { code: 44 }), "", { kind: "missing" }],
    ["a refused prompt", Object.assign(new Error("x"), { code: 51 }), "", { kind: "denied" }],
    [
      "a timeout",
      Object.assign(new Error("x"), { killed: true }),
      "",
      { kind: "failed", unanswered: true },
    ],
    ["a spawn error", Object.assign(new Error("x"), { code: "ENOENT" }), "", { kind: "failed" }],
  ] as const)("maps %s", (_label, error, stdout, expected) => {
    expect(classifySecurityResult(error, stdout)).toEqual(expected);
  });
});

describe("readKeychainItemOnce", () => {
  it("reuses a granted secret until its long TTL", async () => {
    const read = reader({ kind: "granted", value: "a" }, { kind: "granted", value: "b" });
    await readKeychainItemOnce(ITEM, read);
    vi.advanceTimersByTime(11 * 60 * 60 * 1000);
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "a" });
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "b" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  // lattice-writer/lattice#1515: once the user refuses (or leaves unanswered) the prompt for an
  // item, no later request in this server reads it again. Every order of up to four later steps
  // runs on the real policy, after both a refused and a timed-out first read.
  it.each([["denied" as const], ["failed" as const]])(
    "never reads a %s item again, in any order of polls, re-reads, refreshes and time",
    async (kind) => {
      const refresh = {};
      const steps: ReadonlyArray<readonly [string, () => Promise<unknown> | void]> = [
        ["poll", () => readKeychainItemOnce(ITEM, read, { generation: "file-1" })],
        ["rewritten credential file", () => readKeychainItemOnce(ITEM, read, { generation: "f2" })],
        ["re-read for a rejected token", () => readKeychainItemOnce(ITEM, read, { reread: true })],
        [
          "re-read in the same refresh",
          () => readKeychainItemOnce(ITEM, read, { reread: true, refresh }),
        ],
        ["explicit refresh", () => resetKeychainReadsForExplicitRefresh()],
        ["a day passes", () => void vi.advanceTimersByTime(24 * 60 * 60 * 1000)],
      ];
      const orders: number[][] = [[]];
      for (let length = 1; length <= 4; length += 1) {
        for (const order of orders.filter((candidate) => candidate.length === length - 1)) {
          orders.push(...steps.map((_step, index) => [...order, index]));
        }
      }
      expect(orders).toHaveLength(1 + 6 + 36 + 216 + 1296);

      let read = reader();
      for (const order of orders) {
        __resetKeychainReadsForTests();
        read = reader({ kind }, { kind: "granted", value: "a" });
        await readKeychainItemOnce(ITEM, read, { generation: "file-1", refresh });
        for (const index of order) {
          await steps[index]![1]();
        }
        const last = await readKeychainItemOnce(ITEM, read, { generation: "f2" });
        if (read.mock.calls.length !== 1 || last.kind !== kind) {
          throw new Error(`read again after ${order.map((index) => steps[index]![0]).join(", ")}`);
        }
      }
    },
  );

  it.each([["denied" as const], ["failed" as const]])(
    "keeps a %s read when the credential file changes",
    async (kind) => {
      const read = reader({ kind }, { kind: "granted", value: "a" });
      await readKeychainItemOnce(ITEM, read, { generation: "token-1" });
      // CLIs rewrite their credential file on every routine token refresh.
      expect(await readKeychainItemOnce(ITEM, read, { generation: "token-2" })).toEqual({ kind });
      expect(await readKeychainItemOnce(ITEM, read, { generation: "token-3" })).toEqual({ kind });
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it("re-checks an absent item at once on an explicit refresh, which never prompts", async () => {
    const read = reader({ kind: "missing" }, { kind: "granted", value: "a" });
    await readKeychainItemOnce(ITEM, read);
    await readKeychainItemOnce(ITEM, read);
    resetKeychainReadsForExplicitRefresh();
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "a" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-checks an absent item when the credential file changes", async () => {
    const read = reader({ kind: "missing" }, { kind: "granted", value: "a" });
    await readKeychainItemOnce(ITEM, read, { generation: "login-1" });
    await readKeychainItemOnce(ITEM, read, { generation: "login-1" });
    expect(await readKeychainItemOnce(ITEM, read, { generation: "login-2" })).toEqual({
      kind: "granted",
      value: "a",
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-checks an absent item after a short TTL, which never prompts", async () => {
    const read = reader({ kind: "missing" }, { kind: "granted", value: "a" });
    await readKeychainItemOnce(ITEM, read);
    await readKeychainItemOnce(ITEM, read);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "a" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-reads once for a rejected token and stops when the Keychain still holds it", async () => {
    const read = reader(
      { kind: "granted", value: "old" },
      { kind: "granted", value: "old" },
      { kind: "granted", value: "new" },
    );
    await readKeychainItemOnce(ITEM, read);
    expect(await readKeychainItemOnce(ITEM, read, { reread: true })).toEqual({
      kind: "granted",
      value: "old",
    });
    await readKeychainItemOnce(ITEM, read, { reread: true });
    await readKeychainItemOnce(ITEM, read, { reread: true });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-reads a secret for a rejected token only once the credential file changes", async () => {
    const read = reader({ kind: "granted", value: "old" }, { kind: "granted", value: "new" });
    await readKeychainItemOnce(ITEM, read, { generation: "file-1" });
    await readKeychainItemOnce(ITEM, read, { generation: "file-1", reread: true });
    resetKeychainReadsForExplicitRefresh();
    expect(await readKeychainItemOnce(ITEM, read, { generation: "file-1", reread: true })).toEqual({
      kind: "granted",
      value: "old",
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(await readKeychainItemOnce(ITEM, read, { generation: "file-2", reread: true })).toEqual({
      kind: "granted",
      value: "new",
    });
    await readKeychainItemOnce(ITEM, read, { generation: "file-2", reread: true });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not re-read a secret that was read during the same usage refresh", async () => {
    const read = reader(
      { kind: "granted", value: "old" },
      { kind: "granted", value: "new" },
      { kind: "granted", value: "newer" },
    );
    const firstRefresh = {};
    await readKeychainItemOnce(ITEM, read, { refresh: firstRefresh });
    expect(await readKeychainItemOnce(ITEM, read, { reread: true, refresh: firstRefresh })).toEqual(
      { kind: "granted", value: "old" },
    );
    expect(read).toHaveBeenCalledTimes(1);

    const secondRefresh = {};
    expect(
      await readKeychainItemOnce(ITEM, read, { reread: true, refresh: secondRefresh }),
    ).toEqual({ kind: "granted", value: "new" });
    // The secret the re-read just returned is current for the rest of that refresh.
    await readKeychainItemOnce(ITEM, read, { reread: true, refresh: secondRefresh });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("lets an explicit refresh re-arm one re-read of a confirmed secret, without prompting", async () => {
    const read = reader(
      { kind: "granted", value: "old" },
      { kind: "granted", value: "old" },
      { kind: "granted", value: "new" },
    );
    await readKeychainItemOnce(ITEM, read);
    await readKeychainItemOnce(ITEM, read, { reread: true });
    resetKeychainReadsForExplicitRefresh();
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "old" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(await readKeychainItemOnce(ITEM, read, { reread: true })).toEqual({
      kind: "granted",
      value: "new",
    });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("shares one in-flight read and remembers a thrown reader as a failure", async () => {
    let fail!: (error: Error) => void;
    const read = vi.fn(
      () =>
        new Promise<KeychainReadOutcome>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const reads = [readKeychainItemOnce(ITEM, read), readKeychainItemOnce(ITEM, read)];
    fail(new Error("spawn failed"));
    expect(await Promise.all(reads)).toEqual([{ kind: "failed" }, { kind: "failed" }]);
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "failed" });
    expect(read).toHaveBeenCalledTimes(1);
  });
});

// lattice-writer/lattice#1515: each Lattice launch asked once more for a refused item. The
// refusal now outlives the server, until the host deletes the file (Restart agent) or a month
// passes. Resetting the module's memory stands in for a new launch.
describe("a refusal kept across launches", () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "keychain-refusals-"));
    vi.stubEnv("SYNARA_HOME", home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ["denied", { kind: "denied" }],
    ["unanswered", { kind: "failed", unanswered: true }],
  ] as const)("does not read a %s item on the next launch", async (_label, first) => {
    await readKeychainItemOnce(ITEM, reader(first));
    __resetKeychainReadsForTests();
    const read = reader({ kind: "granted", value: "x" });
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "denied" });
    expect(read).not.toHaveBeenCalled();
  });

  it("asks again once Restart agent has deleted the file", async () => {
    await readKeychainItemOnce(ITEM, reader({ kind: "denied" }));
    fs.rmSync(path.join(home, "keychain-denials.json"));
    __resetKeychainReadsForTests();
    const read = reader({ kind: "granted", value: "x" });
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "x" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("asks again after a month, and never keeps a spawn failure or an absent item", async () => {
    await readKeychainItemOnce(ITEM, reader({ kind: "denied" }));
    await readKeychainItemOnce({ service: "Other" }, reader({ kind: "failed" }));
    await readKeychainItemOnce({ service: "Gone" }, reader({ kind: "missing" }));
    expect(
      Object.keys(JSON.parse(fs.readFileSync(path.join(home, "keychain-denials.json"), "utf8"))),
    ).toHaveLength(1);
    vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000);
    __resetKeychainReadsForTests();
    const read = reader({ kind: "granted", value: "x" });
    expect(await readKeychainItemOnce(ITEM, read)).toEqual({ kind: "granted", value: "x" });
  });

  it("forgets the file entry when a later read is granted", async () => {
    await readKeychainItemOnce(ITEM, reader({ kind: "denied" }));
    fs.rmSync(path.join(home, "keychain-denials.json"));
    __resetKeychainReadsForTests();
    await readKeychainItemOnce(ITEM, reader({ kind: "granted", value: "x" }));
    expect(fs.existsSync(path.join(home, "keychain-denials.json"))).toBe(false);
  });
});
