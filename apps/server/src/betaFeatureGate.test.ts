// FILE: betaFeatureGate.test.ts
// Purpose: Verify the server host's shared feature policy: saved Inbox recaps ship on every
//          flavor, and Canvas follows Synara Pro on every flavor, adding no turn context without it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadId } from "@synara/contracts";
import {
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import {
  ACCOUNT_INBOX_BETA_FEATURE,
  CHAT_RECAPS_BETA_FEATURE,
  DESIGN_CANVAS_BETA_FEATURE,
  MATES_BETA_FEATURE,
} from "@synara/shared/betaFeatures";
import { DESIGN_CANVAS_OPT_IN_ENV } from "./designCanvasAccess";
import { registerProEntitlement, type ProEntitlementSource } from "./proEntitlementRegistry";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  registerProEntitlement(undefined);
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

// Lattice's loopback service has no bundle identity but ships the Stable boundary.
// Upstream 1.5 has no Beta-only feature left, so the flavor itself is the contract.
it.each(["lattice", "synara"])("applies the Stable boundary for the %s host", async (host) => {
  vi.stubEnv("AGENT_HOST_PROFILE", host);
  vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, "");
  vi.resetModules();
  const { SERVER_DESKTOP_FLAVOR, isServerBetaFeatureEnabled } =
    await import("./betaFeatureGate.ts");
  expect(SERVER_DESKTOP_FLAVOR).toBe(host === "lattice" ? "production" : "unknown");
  expect(isServerBetaFeatureEnabled("codex")).toBe(true);
});

// Lattice's minimal harness ships neither Mates nor Inbox chat recaps, although its
// "production" flavor leaves both on behind Synara Alto for the Synara app.
it.each([
  ["lattice", false],
  ["synara", true],
] as const)(
  "serves Mates and chat recaps only to the Synara host (%s host: %s)",
  async (host, enabled) => {
    vi.stubEnv("AGENT_HOST_PROFILE", host);
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, SYNARA_PRODUCTION_BUNDLE_ID);
    vi.resetModules();
    const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate.ts");
    const { isServerMatesEnabled } = await import("./mates/matesGate.ts");
    expect(isServerBetaFeatureEnabled(MATES_BETA_FEATURE)).toBe(enabled);
    expect(isServerBetaFeatureEnabled(CHAT_RECAPS_BETA_FEATURE)).toBe(enabled);
    expect(isServerMatesEnabled()).toBe(enabled);
  },
);

it.each([
  [SYNARA_PRODUCTION_BUNDLE_ID, true],
  [SYNARA_REMOTE_BUNDLE_ID, true],
] as const)("allows saved Inbox recaps on the host bundle (%s)", async (bundleId, enabled) => {
  vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
  vi.resetModules();
  const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
  expect(isServerBetaFeatureEnabled(ACCOUNT_INBOX_BETA_FEATURE)).toBe(enabled);
});

const proSource = (pro: boolean): ProEntitlementSource => ({
  current: () =>
    pro
      ? { pro: true, reason: "pro", validUntil: null }
      : { pro: false, reason: "not-subscribed", validUntil: null },
  refresh: async () => {},
  signedOut: () => {},
  observe: () => {},
});

it.each([
  [SYNARA_PRODUCTION_BUNDLE_ID, false],
  [SYNARA_PRODUCTION_BUNDLE_ID, true],
  [SYNARA_REMOTE_BUNDLE_ID, false],
  [SYNARA_REMOTE_BUNDLE_ID, true],
] as const)(
  "ships Canvas on every flavor and adds canvas context to a linked chat only with Synara Pro (%s, pro %s)",
  async (bundleId, pro) => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
    // A packaged flavor ignores the development opt-in: only Pro unlocks it.
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
    vi.resetModules();
    const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
    expect(isServerBetaFeatureEnabled(DESIGN_CANVAS_BETA_FEATURE)).toBe(true);
    // A chat linked to a work, as an agent's synara_create_canvas leaves it (written with Pro).
    const directory = await mkdtemp(path.join(tmpdir(), "synara-canvas-gate-"));
    directories.push(directory);
    const threadId = ThreadId.makeUnsafe("linked-chat");
    const registry = await import("./proEntitlementRegistry");
    registry.registerProEntitlement(proSource(true));
    const { makeCanvasLibraryStore } = await import("./canvasLibraryStore");
    await makeCanvasLibraryStore(directory).create(
      { id: "work", title: "Work" },
      undefined,
      threadId,
    );
    registry.registerProEntitlement(proSource(pro));
    const { canvasTurnContext } = await import("./canvasTurnContext");
    const context = await canvasTurnContext(directory, threadId);
    if (pro) expect(context).toContain('workId="work"');
    else expect(context).toBe("");
    registry.registerProEntitlement(undefined);
  },
);
