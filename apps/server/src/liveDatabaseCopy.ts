// FILE: liveDatabaseCopy.ts
// Purpose: File-level snapshot of a SQLite database another process holds open.
// Layer: Server utility, used by the thread home import.

import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

/** Sidecars that carry committed state. `-shm` is only a rebuildable index. */
const SNAPSHOT_SIDECAR_SUFFIXES = ["-wal", "-journal"] as const;
const LIVE_COPY_ATTEMPTS = 5;

/**
 * Identifies the moments a live copy can tear: a checkpoint rewrites the main
 * file (size/mtime change) and a WAL restart rewrites the WAL header salts.
 */
function liveDatabaseSignature(sourceDbPath: string): string {
  const main = statSync(sourceDbPath);
  let walHeader = "none";
  try {
    const fd = openSync(`${sourceDbPath}-wal`, "r");
    try {
      const header = Buffer.alloc(32);
      walHeader = header.subarray(0, readSync(fd, header, 0, 32, 0)).toString("hex");
    } finally {
      closeSync(fd);
    }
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
export function copyLiveDatabase(
  sourceDbPath: string,
  stagingDir: string,
  signature: (dbPath: string) => string = liveDatabaseSignature,
): string {
  const stagedDbPath = join(stagingDir, "state.sqlite");
  for (let attempt = 0; attempt < LIVE_COPY_ATTEMPTS; attempt += 1) {
    rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });
    const before = signature(sourceDbPath);
    cpSync(sourceDbPath, stagedDbPath, { force: true });
    for (const suffix of SNAPSHOT_SIDECAR_SUFFIXES) {
      const sidecarPath = `${sourceDbPath}${suffix}`;
      if (existsSync(sidecarPath) && statSync(sidecarPath).isFile()) {
        cpSync(sidecarPath, join(stagingDir, `state.sqlite${suffix}`), { force: true });
      }
    }
    if (signature(sourceDbPath) === before) return stagedDbPath;
  }
  throw new Error("Synara kept rewriting its database during the copy. Try again in a moment.");
}
