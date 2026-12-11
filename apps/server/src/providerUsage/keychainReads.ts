// FILE: providerUsage/keychainReads.ts
// Purpose: Remember macOS Keychain reads for the life of the server process. A
// `security find-generic-password` read of an item whose access list lacks `security` raises a
// SecurityAgent prompt, and "Allow" covers that one read only, so usage refreshes must not
// re-read on every poll. Granted secrets are reused for a long TTL (or until the caller reports
// the token they carried as expired or rejected, once per secret or explicit refresh); denied and
// failed reads are remembered until the server restarts. Concurrent callers share one in-flight
// read. A refused or unanswered prompt is also written to `keychain-denials.json` under
// SYNARA_HOME, so the next launch does not ask again; the host deletes that file when the writer
// presses Restart agent, which is the way to be asked once more (lattice-writer/lattice#1515).

import * as fs from "node:fs";
import * as path from "node:path";

export type KeychainReadOutcome =
  | { readonly kind: "granted"; readonly value: string }
  | { readonly kind: "missing" }
  | { readonly kind: "denied" }
  | { readonly kind: "failed"; readonly unanswered?: true };

export interface KeychainItem {
  readonly service: string;
  readonly account?: string | undefined;
  /** HOME the read runs under, when the caller pins it (keychain search lists follow HOME). */
  readonly scope?: string | undefined;
}

export interface KeychainReadOptions {
  /**
   * Fingerprint of the credential file this item unlocks. A change may be a new sign-in, so a
   * remembered absence is checked again (that never prompts). Denials and failures are kept:
   * CLIs rewrite these files on routine token refreshes. A re-read request reuses a secret
   * already read against this same file.
   */
  readonly generation?: string | undefined;
  /**
   * The caller found the token in the granted secret expired or rejected. Re-read once; when
   * the Keychain still returns the same secret, further re-read requests reuse it.
   */
  readonly reread?: boolean | undefined;
  /**
   * The usage refresh this read belongs to (its context object). A secret that `security`
   * already returned during the same refresh satisfies a re-read request without a prompt.
   */
  readonly refresh?: object | undefined;
}

// `security` waits while its SecurityAgent prompt is open. Killing it earlier leaves a prompt
// whose answer reaches no one, so give a person time to read and answer it.
export const KEYCHAIN_PROMPT_TIMEOUT_MS = 60_000;
// `security` exits with errSecItemNotFound's low byte when no item matches; no prompt is shown.
const SECURITY_ITEM_NOT_FOUND_EXIT_CODE = 44;
const GRANTED_TTL_MS = 12 * 60 * 60 * 1000;
// An absent item never prompts, so a sign-in made after startup is still picked up.
const MISSING_TTL_MS = 5 * 60 * 1000;

interface RememberedRead {
  readonly outcome: KeychainReadOutcome;
  readonly readAtMs: number;
  readonly generation: string | undefined;
  /** A re-read returned this same secret; another re-read request cannot change it. */
  readonly rereadConfirmed: boolean;
  readonly refresh: object | undefined;
}

// A refusal is not forgotten for a month, so a changed mind needs Restart agent, not a launch.
const PERSISTED_REFUSAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REFUSALS_FILE = "keychain-denials.json";

const rememberedReads = new Map<string, RememberedRead>();
let persistedRefusals: Map<string, number> | undefined;
const inFlightReads = new Map<string, Promise<KeychainReadOutcome>>();

function refusalsPath(): string | undefined {
  const home = process.env.SYNARA_HOME?.trim();
  return home ? path.join(home, REFUSALS_FILE) : undefined;
}

function loadRefusals(): Map<string, number> {
  if (persistedRefusals) {
    return persistedRefusals;
  }
  persistedRefusals = new Map();
  const file = refusalsPath();
  if (!file) {
    return persistedRefusals;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    const now = Date.now();
    if (parsed && typeof parsed === "object") {
      for (const [key, atMs] of Object.entries(parsed)) {
        if (typeof atMs === "number" && now - atMs < PERSISTED_REFUSAL_TTL_MS && now >= atMs) {
          persistedRefusals.set(key, atMs);
        }
      }
    }
  } catch {
    // No file, or one a person edited badly: ask again rather than guess.
  }
  return persistedRefusals;
}

function saveRefusals(refusals: Map<string, number>): void {
  const file = refusalsPath();
  if (!file) {
    return;
  }
  try {
    if (refusals.size === 0) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(refusals)), { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch {
    // The refusal still holds for this launch; the next one may ask once more.
  }
}

function persistOutcome(key: string, outcome: KeychainReadOutcome): void {
  const refusals = loadRefusals();
  const refused = outcome.kind === "denied" || (outcome.kind === "failed" && outcome.unanswered);
  if (refused) {
    refusals.set(key, Date.now());
  } else if (!refusals.delete(key)) {
    return;
  }
  saveRefusals(refusals);
}

function itemKey(item: KeychainItem): string {
  return JSON.stringify([item.scope ?? null, item.service, item.account ?? null]);
}

/** Map a finished `security find-generic-password -w` run to an outcome. */
export function classifySecurityResult(
  error: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null,
  stdout: string,
): KeychainReadOutcome {
  if (!error) {
    const value = stdout.trim();
    return value.length > 0 ? { kind: "granted", value } : { kind: "missing" };
  }
  if (error.killed || error.signal) {
    // `security` was killed while its prompt may still be open: nobody answered it.
    return { kind: "failed", unanswered: true };
  }
  if (error.code === SECURITY_ITEM_NOT_FOUND_EXIT_CODE) {
    return { kind: "missing" };
  }
  // Any other exit status is a refused or cancelled prompt; spawn errors carry string codes.
  return typeof error.code === "number" ? { kind: "denied" } : { kind: "failed" };
}

function canReuse(
  remembered: RememberedRead,
  options: KeychainReadOptions,
  nowMs: number,
): boolean {
  const ageMs = nowMs - remembered.readAtMs;
  switch (remembered.outcome.kind) {
    case "granted":
      return (
        ageMs < GRANTED_TTL_MS &&
        (!options.reread ||
          remembered.rereadConfirmed ||
          (options.generation !== undefined && remembered.generation === options.generation) ||
          (options.refresh !== undefined && remembered.refresh === options.refresh))
      );
    case "missing":
      return ageMs < MISSING_TTL_MS && remembered.generation === options.generation;
    case "denied":
    case "failed":
      return true;
  }
}

/** Read a Keychain item at most once per policy above; `read` runs `security` itself. */
export function readKeychainItemOnce(
  item: KeychainItem,
  read: () => Promise<KeychainReadOutcome>,
  options: KeychainReadOptions = {},
): Promise<KeychainReadOutcome> {
  const key = itemKey(item);
  const pending = inFlightReads.get(key);
  if (pending) {
    return pending;
  }
  let remembered = rememberedReads.get(key);
  if (!remembered) {
    const refusedAtMs = loadRefusals().get(key);
    if (refusedAtMs !== undefined) {
      remembered = {
        outcome: { kind: "denied" },
        readAtMs: refusedAtMs,
        generation: options.generation,
        rereadConfirmed: false,
        refresh: undefined,
      };
      rememberedReads.set(key, remembered);
    }
  }
  if (remembered && canReuse(remembered, options, Date.now())) {
    return Promise.resolve(remembered.outcome);
  }
  const previousSecret =
    options.reread && remembered?.outcome.kind === "granted" ? remembered.outcome.value : null;
  const promise = read()
    .catch((): KeychainReadOutcome => ({ kind: "failed" }))
    .then((outcome) => {
      rememberedReads.set(key, {
        outcome,
        readAtMs: Date.now(),
        generation: options.generation,
        rereadConfirmed: outcome.kind === "granted" && outcome.value === previousSecret,
        refresh: options.refresh,
      });
      persistOutcome(key, outcome);
      return outcome;
    })
    .finally(() => {
      if (inFlightReads.get(key) === promise) {
        inFlightReads.delete(key);
      }
    });
  inFlightReads.set(key, promise);
  return promise;
}

/**
 * Explicit usage refresh: check absent items again (that never prompts), and let a caller that
 * finds a granted token expired or rejected re-read it once more. Denied and failed reads stay:
 * the refresh covers every provider, so it is no answer to a prompt the user refused for one of
 * them, and re-reading would show that prompt again (lattice-writer/lattice#1515).
 */
export function resetKeychainReadsForExplicitRefresh(): void {
  for (const [key, remembered] of rememberedReads) {
    if (remembered.outcome.kind === "missing") {
      rememberedReads.delete(key);
    } else if (remembered.rereadConfirmed) {
      rememberedReads.set(key, { ...remembered, rereadConfirmed: false });
    }
  }
}

/** Test-only: drop every remembered and in-flight read. */
export function __resetKeychainReadsForTests(): void {
  rememberedReads.clear();
  inFlightReads.clear();
  persistedRefusals = undefined;
}
