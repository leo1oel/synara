// FILE: providerUsage/keychainReads.ts
// Purpose: Remember macOS Keychain reads for the life of the server process. A
// `security find-generic-password` read of an item whose access list lacks `security` raises a
// SecurityAgent prompt, and "Allow" covers that one read only, so usage refreshes must not
// re-read on every poll. Granted secrets are reused for a long TTL (or until the caller reports
// the token they carried as expired or rejected, once per secret or explicit refresh); denied and
// failed reads are remembered until the server restarts. Concurrent callers share one in-flight
// read. A refused or unanswered prompt is also written to `keychain-denials.json` under
// SYNARA_HOME for 30 days, so the next launch does not ask again; the host deletes that file on
// Restart agent, or an explicit provider-scoped retry clears that provider's entries
// (lattice-writer/lattice#1515).

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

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

// A refusal is not forgotten for a month, so a changed mind needs Restart agent or an explicit
// provider retry, not a launch.
const PERSISTED_REFUSAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REFUSALS_FILE = "keychain-denials.json";

const rememberedReads = new Map<string, RememberedRead>();
const inFlightReads = new Map<string, Promise<KeychainReadOutcome>>();
const persistedRefusalsByFile = new Map<string, Map<string, number>>();
const persistedRefusalLoadsByFile = new Map<string, Promise<Map<string, number>>>();
const persistedRefusalWritesByFile = new Map<string, Promise<void>>();

function refusalsPath(): string | undefined {
  const home = process.env.SYNARA_HOME?.trim();
  return home ? path.join(home, REFUSALS_FILE) : undefined;
}

function isPersistedRefusalActive(atMs: number, nowMs: number): boolean {
  return nowMs - atMs < PERSISTED_REFUSAL_TTL_MS && nowMs >= atMs;
}

function isRefusedOutcome(outcome: KeychainReadOutcome): boolean {
  return outcome.kind === "denied" || (outcome.kind === "failed" && outcome.unanswered === true);
}

async function loadRefusals(file: string): Promise<Map<string, number>> {
  const loaded = persistedRefusalsByFile.get(file);
  if (loaded) {
    return loaded;
  }
  const pending = persistedRefusalLoadsByFile.get(file);
  if (pending) {
    return pending;
  }
  const loadPromise = (async () => {
    const refusals = new Map<string, number>();
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      const now = Date.now();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, atMs] of Object.entries(parsed)) {
          if (typeof atMs === "number" && isPersistedRefusalActive(atMs, now)) {
            refusals.set(key, atMs);
          }
        }
      }
    } catch {
      // No file, or one a person edited badly: ask again rather than guess.
    }
    persistedRefusalsByFile.set(file, refusals);
    return refusals;
  })().finally(() => {
    if (persistedRefusalLoadsByFile.get(file) === loadPromise) {
      persistedRefusalLoadsByFile.delete(file);
    }
  });
  persistedRefusalLoadsByFile.set(file, loadPromise);
  return loadPromise;
}

function saveRefusals(file: string, refusals: Map<string, number>): Promise<void> {
  const snapshot = Object.fromEntries(refusals);
  const isEmpty = refusals.size === 0;
  const previous = persistedRefusalWritesByFile.get(file) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      try {
        if (isEmpty) {
          await fs.rm(file, { force: true });
          return;
        }
        const directory = path.dirname(file);
        const temp = path.join(directory, `.${REFUSALS_FILE}.${process.pid}.${randomUUID()}.tmp`);
        try {
          await fs.mkdir(directory, { recursive: true });
          await fs.writeFile(temp, JSON.stringify(snapshot), {
            encoding: "utf8",
            mode: 0o600,
            flag: "wx",
          });
          await fs.rename(temp, file);
        } catch {
          await fs.rm(temp, { force: true }).catch(() => {});
        }
      } catch {
        // The refusal still holds for this launch; the next one may ask once more.
      }
    })
    .finally(() => {
      if (persistedRefusalWritesByFile.get(file) === next) {
        persistedRefusalWritesByFile.delete(file);
      }
    });
  persistedRefusalWritesByFile.set(file, next);
  return next;
}

async function persistOutcome(key: string, outcome: KeychainReadOutcome): Promise<void> {
  const file = refusalsPath();
  if (!file) {
    return;
  }
  const refusals = await loadRefusals(file);
  if (isRefusedOutcome(outcome)) {
    refusals.set(key, Date.now());
  } else if (!refusals.delete(key)) {
    return;
  }
  await saveRefusals(file, refusals);
}

function itemKey(item: KeychainItem): string {
  return JSON.stringify([item.scope ?? null, item.service, item.account ?? null]);
}

function parseItemService(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[1] === "string" ? parsed[1] : null;
  } catch {
    return null;
  }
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
  const remembered = rememberedReads.get(key);
  if (remembered && canReuse(remembered, options, Date.now())) {
    return Promise.resolve(remembered.outcome);
  }
  const previousSecret =
    options.reread && remembered?.outcome.kind === "granted" ? remembered.outcome.value : null;
  const promise = (async (): Promise<KeychainReadOutcome> => {
    const file = refusalsPath();
    if (!remembered && file) {
      const refusedAtMs = (await loadRefusals(file)).get(key);
      if (refusedAtMs !== undefined && isPersistedRefusalActive(refusedAtMs, Date.now())) {
        const persisted: RememberedRead = {
          outcome: { kind: "denied" },
          readAtMs: refusedAtMs,
          generation: options.generation,
          rereadConfirmed: false,
          refresh: undefined,
        };
        rememberedReads.set(key, persisted);
        return persisted.outcome;
      }
    }
    const outcome = await read().catch((): KeychainReadOutcome => ({ kind: "failed" }));
    rememberedReads.set(key, {
      outcome,
      readAtMs: Date.now(),
      generation: options.generation,
      rereadConfirmed: outcome.kind === "granted" && outcome.value === previousSecret,
      refresh: options.refresh,
    });
    await persistOutcome(key, outcome);
    return outcome;
  })().finally(() => {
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

/** True when this item has a remembered or loaded persisted refusal/unanswered prompt. */
export function isKeychainItemRefused(item: KeychainItem): boolean {
  const key = itemKey(item);
  const remembered = rememberedReads.get(key);
  if (remembered) {
    return isRefusedOutcome(remembered.outcome);
  }
  const file = refusalsPath();
  if (file) {
    const atMs = persistedRefusalsByFile.get(file)?.get(key);
    if (atMs !== undefined) {
      return isPersistedRefusalActive(atMs, Date.now());
    }
  }
  return false;
}

/**
 * Provider-scoped Keychain retry: forget refused/failed reads only for the named services
 * (both in memory and in `keychain-denials.json`) so an explicit user retry can prompt again
 * without disturbing other providers or granted secrets.
 */
export async function clearKeychainRefusalsForServices(
  services: ReadonlyArray<string>,
): Promise<void> {
  const serviceSet = new Set(services);
  for (const [key, remembered] of rememberedReads) {
    if (
      (remembered.outcome.kind === "denied" || remembered.outcome.kind === "failed") &&
      serviceSet.has(parseItemService(key) ?? "")
    ) {
      rememberedReads.delete(key);
    }
  }
  const file = refusalsPath();
  if (!file) {
    return;
  }
  const refusals = await loadRefusals(file);
  let changed = false;
  for (const key of Array.from(refusals.keys())) {
    if (serviceSet.has(parseItemService(key) ?? "")) {
      refusals.delete(key);
      changed = true;
    }
  }
  if (changed) {
    await saveRefusals(file, refusals);
  }
}

/** Test-only: drop every remembered, persisted-cache, and in-flight read. */
export function __resetKeychainReadsForTests(): void {
  rememberedReads.clear();
  inFlightReads.clear();
  persistedRefusalsByFile.clear();
  persistedRefusalLoadsByFile.clear();
  persistedRefusalWritesByFile.clear();
}
