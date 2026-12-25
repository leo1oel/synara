// FILE: betaFeatureGate.ts
// Purpose: The server's read of the shared pre-release feature list (historical "Beta" name).
// Layer: Runtime gate (consumed by settings projection and provider messaging)
// Exports: SERVER_DESKTOP_FLAVOR, isServerBetaFeatureEnabled

import {
  CHAT_RECAPS_BETA_FEATURE,
  INFINITY_BETA_FEATURE,
  MATES_BETA_FEATURE,
  SWARMS_BETA_FEATURE,
  desktopFlavorFromBundleId,
  isBetaFeatureEnabled,
} from "@synara/shared/betaFeatures";
import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

/**
 * The hosting desktop's flavor; "unknown" (non-desktop hosts) keeps listed features on.
 * Lattice's loopback service has no Synara bundle identity, but ships the Stable
 * feature boundary rather than the upstream standalone server's Beta defaults.
 */
export const SERVER_DESKTOP_FLAVOR =
  process.env.AGENT_HOST_PROFILE === "lattice"
    ? "production"
    : desktopFlavorFromBundleId(process.env[SYNARA_DESKTOP_BUNDLE_ID_ENV]);

// Lattice's minimal harness has no Mates, Inbox chat recaps, Swarm or Infinity. Its "production"
// flavor would leave them on, so the host seam turns them off outright: their RPCs, tools,
// streams and background loops all read this gate.
const LATTICE_OFF_FEATURES: ReadonlySet<string> = new Set([
  MATES_BETA_FEATURE,
  CHAT_RECAPS_BETA_FEATURE,
  SWARMS_BETA_FEATURE,
  INFINITY_BETA_FEATURE,
]);

export const isServerBetaFeatureEnabled = (feature: string): boolean =>
  !(process.env.AGENT_HOST_PROFILE === "lattice" && LATTICE_OFF_FEATURES.has(feature)) &&
  isBetaFeatureEnabled(feature, SERVER_DESKTOP_FLAVOR);
