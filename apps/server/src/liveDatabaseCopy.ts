// FILE: liveDatabaseCopy.ts
// Purpose: File-level snapshot of a SQLite database another process holds open.
// Layer: Server utility, used by the thread home import.

import { copyFile, mkdir, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** Sidecars that carry committed state. `-shm` is only a rebuildable index. */
const SNAPSHOT_SIDECAR_SUFFIXES = ["-wal", "-journal"] as const;
const LIVE_COPY_ATTEMPTS = 5;

/**
 * Identifies the moments a live copy can tear: a checkpoint rewrites the main
 * file (size/mtime change) and a WAL restart rewrites the WAL header salts.
 */
async function liveDatabaseSignature(sourceDbPath: string): Promise<string> {
  const main = await stat(sourceDbPath);
  let walHeader = "none";
  try {
    await using wal = await open(`${sourceDbPath}-wal`, "r");
    const header = Buffer.alloc(32);
    const { bytesRead } = await wal.read(header, 0, 32, 0);
    walHeader = header.subarray(0, bytesRead).toString("hex");
  } catch {
    // No WAL: nothing to tear against.
  }
  return `${main.size}:${main.mtimeMs}:${walHeader}`;
}

/**
 * The source server keeps `state.sqlite` under `PRAGMA locking_mode = EXCLUSIVE`,
 * so no second connection can `VACUUM INTO` it while it runs. The main file and
 * WAL are only a consistent pair if no checkpoint or WAL restart lands between
 * the two copies, so the copy is retried until the database signature is the
 * same before and after, and fails rather than import a torn pair. Appends to
 * the WAL during the copy are fine: a torn tail frame fails its checksum and
 * is discarded on recovery.
 */
export async function copyLiveDatabase(
  sourceDbPath: string,
  stagingDir: string,
  signature: (dbPath: string) => Promise<string> = liveDatabaseSignature,
): Promise<string> {
  const stagedDbPath = join(stagingDir, "state.sqlite");
  for (let attempt = 0; attempt < LIVE_COPY_ATTEMPTS; attempt += 1) {
    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true });
    const before = await signature(sourceDbPath);
    await copyFile(sourceDbPath, stagedDbPath);
    for (const suffix of SNAPSHOT_SIDECAR_SUFFIXES) {
      const sidecar = await stat(`${sourceDbPath}${suffix}`).catch(() => undefined);
      if (sidecar?.isFile()) {
        await copyFile(`${sourceDbPath}${suffix}`, `${stagedDbPath}${suffix}`);
      }
    }
    if ((await signature(sourceDbPath)) === before) return stagedDbPath;
  }
  throw new Error("Synara kept rewriting its database during the copy. Try again in a moment.");
}
