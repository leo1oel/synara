// FILE: liveDatabaseCopy.test.ts
// Purpose: The thread home import must never read a torn database and WAL pair.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { copyLiveDatabase } from "./liveDatabaseCopy";

const roots: string[] = [];

function seedDbFile(): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), "synara-live-copy-test-"));
  roots.push(root);
  const dbPath = join(root, "state.sqlite");
  writeFileSync(dbPath, "db");
  writeFileSync(`${dbPath}-wal`, "wal");
  writeFileSync(`${dbPath}-shm`, "shm");
  return { root, dbPath };
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

describe("copyLiveDatabase", () => {
  it("retries a copy torn by a checkpoint and skips the shm index", async () => {
    const { root, dbPath } = seedDbFile();
    const stagingDir = join(root, "staging");
    const signatures = ["a", "b", "b", "b"];
    const staged = await copyLiveDatabase(
      dbPath,
      stagingDir,
      async () => signatures.shift() ?? "b",
    );
    expect(signatures).toEqual([]);
    expect(readFileSync(staged, "utf8")).toBe("db");
    expect(readdirSync(stagingDir).toSorted()).toEqual(["state.sqlite", "state.sqlite-wal"]);
  });

  it("fails instead of importing a torn pair when the database never settles", async () => {
    const { root, dbPath } = seedDbFile();
    let tick = 0;
    await expect(
      copyLiveDatabase(dbPath, join(root, "staging"), async () => String(tick++)),
    ).rejects.toThrow(/kept rewriting/);
  });
});
