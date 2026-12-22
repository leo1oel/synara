import { isBetaFeatureEnabled, MCP_CONNECTORS_BETA_FEATURE } from "@synara/shared/betaFeatures";
import { describe, expect, it } from "vitest";

import {
  isHostSettingsSection,
  isSettingsSectionAvailable,
  normalizeSettingsSection,
  resolveSettingsTarget,
  SETTINGS_NAV_ITEMS,
  SETTINGS_SECTION_IDS,
  SETTINGS_TARGETS,
} from "./settingsNavigation";
import { rankSettingsSearchEntries } from "./settingsSearchIndex";

describe("settings sections", () => {
  it("hides Connectors where its Beta feature is off", () => {
    expect(isSettingsSectionAvailable("connectors", () => false)).toBe(false);
    expect(
      isSettingsSectionAvailable(
        "connectors",
        (feature) => feature === MCP_CONNECTORS_BETA_FEATURE,
      ),
    ).toBe(true);
    expect(isSettingsSectionAvailable("integrations", () => false)).toBe(true);
  });

  it("lists Connectors without a Beta badge and allows them on Stable", () => {
    expect(
      isSettingsSectionAvailable("connectors", (feature) =>
        isBetaFeatureEnabled(feature, "production"),
      ),
    ).toBe(true);
    const ids = SETTINGS_NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.toSorted()).toEqual(SETTINGS_SECTION_IDS.toSorted());
    expect(normalizeSettingsSection("connectors")).toBe("connectors");
    expect(SETTINGS_NAV_ITEMS.find((item) => item.id === "connectors")?.badge).toBeUndefined();
  });

  it("falls back to General for unknown sections", () => {
    expect(normalizeSettingsSection("nope")).toBe("general");
    expect(normalizeSettingsSection(undefined)).toBe("general");
  });
});

// Review of the v2.5.0 merge: this build keeps the Worktrees page that upstream folded into Storage.
describe("Worktrees page", () => {
  it("keeps its old links and search results and offers no Storage page", () => {
    expect(normalizeSettingsSection("worktrees")).toBe("worktrees");
    expect(isHostSettingsSection("worktrees")).toBe(true);
    expect(normalizeSettingsSection("storage")).toBe("general");
    expect(SETTINGS_NAV_ITEMS.map((item) => item.id)).not.toContain("storage");
    expect(rankSettingsSearchEntries("worktree", 20).map((entry) => entry.section)).toContain(
      "worktrees",
    );
  });
});

describe("resolveSettingsTarget", () => {
  it("opens Claude Code's and Codex's tool rows for the binary paths, at Claude's field", () => {
    expect(resolveSettingsTarget(SETTINGS_TARGETS.providerBinaryPaths, null)).toEqual({
      elementId: "provider-install-claudeBinaryPath",
      openProviders: ["claudeAgent", "codex"],
    });
  });

  it("keeps any other target as an element id, opening the named provider's row", () => {
    expect(resolveSettingsTarget(SETTINGS_TARGETS.providerInstalls, "cursor")).toEqual({
      elementId: SETTINGS_TARGETS.providerInstalls,
      openProviders: ["cursor"],
    });
    expect(resolveSettingsTarget(null, null)).toEqual({ elementId: null, openProviders: [] });
  });
});
