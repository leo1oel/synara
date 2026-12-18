// FILE: settingsNavigation.ts
// Purpose: Share the settings topic taxonomy between the main sidebar and the settings screen.
// Layer: Route/UI support
// Exports: section ids, nav items, and search normalization helper

import type { ProviderKind } from "@synara/contracts";
import { MCP_CONNECTORS_BETA_FEATURE, MATES_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { isBetaFeatureOn } from "~/betaFeatures";
import { ACCOUNT_BILLING_ENABLED } from "~/lib/accountBillingFlag";
import { KEYBINDINGS_ICON_NAME } from "~/lib/icons";

export const SETTINGS_SECTION_IDS = [
  "general",
  "profile",
  "accounts",
  "appearance",
  "layout",
  "notifications",
  "behavior",
  "appsnap",
  "computer",
  "shortcuts",
  "worktrees",
  "archived",
  "providers",
  "skills",
  "mates",
  "usage",
  "connectors",
  "integrations",
  "connections",
  "privacy",
  "advanced",
  "about",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];
export type SettingsNavGroupId =
  | "pinned"
  | "synara"
  | "agents"
  | "connections"
  | "workspace"
  | "system";

export const SETTINGS_TARGETS = {
  providerUpdates: "provider-updates",
  providerInstalls: "provider-installs",
  /** Provider tools with the Claude Code and Codex rows open on their binary path fields. */
  providerBinaryPaths: "provider-binary-paths",
  environmentPanel: "environment-panel",
  matesRecap: "setting-mates-recap",
  matesControlChats: "setting-mates-control-chats",
  matesMergeProof: "setting-mates-merge-proof",
  matesParallelTasks: "setting-mates-parallel-tasks",
} as const;

/**
 * Where a deep link's `target` (and `provider`) lands: the element to bring into view and
 * the Provider tools rows to open. The binary-path target opens Claude Code's and Codex's
 * rows and lands on Claude Code's binary path field (Lattice's default agent); Codex's sits
 * in the row above.
 */
/** The DOM id of a Provider tools field (`claudeBinaryPath`, `codexHomePath`, …). */
export function providerInstallFieldId(settingsKey: string): string {
  return `provider-install-${settingsKey}`;
}

export function resolveSettingsTarget(
  target: string | null,
  provider: ProviderKind | null,
): { readonly elementId: string | null; readonly openProviders: ReadonlyArray<ProviderKind> } {
  if (target === SETTINGS_TARGETS.providerBinaryPaths) {
    return {
      elementId: providerInstallFieldId("claudeBinaryPath"),
      openProviders: ["claudeAgent", "codex"],
    };
  }
  return { elementId: target, openProviders: provider ? [provider] : [] };
}

/**
 * The two fields that reach the screen are descriptors, not finished strings:
 * this table is module state built once at import, so a locale switch would
 * never reach it. Every consumer resolves them through `i18n._`.
 */
export type SettingsNavItem = {
  id: SettingsSectionId;
  group: SettingsNavGroupId;
  label: string;
  description: string;
  icon: string;
  eyebrow: string;
  badge?: string;
};

export const SETTINGS_NAV_GROUPS: ReadonlyArray<{
  id: SettingsNavGroupId;
  label: string;
  hideLabel?: boolean;
}> = [
  { id: "pinned", label: "settings:navGroup_you", hideLabel: true },
  // The app's own settings sit under the name Lattice ships as.
  { id: "synara", label: "lattice:navGroup_lattice" },
  { id: "agents", label: "settings:navGroup_agents" },
  { id: "connections", label: "settings:navGroup_connections" },
  { id: "workspace", label: "settings:navGroup_workspace" },
  { id: "system", label: "common:themeOptions_system" },
] as const;

const SETTINGS_SECTION_BETA_FEATURES: Partial<Record<SettingsSectionId, string>> = {
  connectors: MCP_CONNECTORS_BETA_FEATURE,
  mates: MATES_BETA_FEATURE,
};

export function isSettingsSectionAvailable(
  section: SettingsSectionId,
  isOn: (feature: string) => boolean = isBetaFeatureOn,
): boolean {
  const feature = SETTINGS_SECTION_BETA_FEATURES[section];
  return feature === undefined || isOn(feature);
}

const ALL_SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = [
  {
    id: "profile",
    group: "pinned",
    label: "computer:nav_profile",
    description: "settings:nav_profileDescription",
    icon: "user",
    eyebrow: "Your stats",
  },
  {
    id: "accounts",
    group: "pinned",
    label: "settings:nav_accounts",
    description: "settings:nav_accountsDescription",
    icon: "people-id-card",
    eyebrow: "Agent sign-ins",
  },
  {
    id: "general",
    group: "synara",
    label: "settings:nav_general",
    description: "settings:nav_generalDescription",
    icon: "settings-gear-4",
    eyebrow: "Workflow defaults",
  },
  {
    id: "appearance",
    group: "synara",
    label: "common:nav_appearance",
    description: "settings:customizeTheThemeTypographyDensityAndTimeFormat",
    icon: "color-palette",
    eyebrow: "Visual language",
  },
  {
    id: "layout",
    group: "synara",
    label: "settings:nav_layout",
    description: "settings:nav_layoutDescription",
    icon: "layout-sidebar",
    eyebrow: "Sidebar and panels",
  },
  {
    id: "behavior",
    group: "synara",
    label: "settings:nav_chats",
    description: "settings:controlLiveResponsesFollowUpsReviewDefaultsAndSafety",
    icon: "chat-bubbles",
    eyebrow: "Interaction rules",
  },
  {
    id: "notifications",
    group: "synara",
    label: "settings:nav_notifications",
    description: "lattice:chooseHowLatticeTellsYouWhenWork",
    icon: "bell",
    eyebrow: "Alerts",
  },
  {
    id: "shortcuts",
    group: "synara",
    label: "settings:nav_keyboardShortcuts",
    description: "lattice:captureCustomizeAndAddShortcutsForEvery",
    icon: KEYBINDINGS_ICON_NAME,
    eyebrow: "Key bindings",
  },
  {
    id: "providers",
    group: "agents",
    label: "settings:agentProviders",
    description: "lattice:chooseCodingAgentsTheirInstalledToolsAnd",
    icon: "puzzle",
    eyebrow: "Agents & models",
  },
  {
    id: "skills",
    group: "agents",
    label: "settings:nav_skillsEyebrow",
    description: "lattice:createImportAndManageTheSkillsLattice",
    icon: "building-blocks",
    eyebrow: "Reusable workflows",
  },
  {
    id: "usage",
    group: "agents",
    // The Synara plan is the Billing tab here, so builds that ship it say so.
    label: ACCOUNT_BILLING_ENABLED ? "settings:usageAndBilling" : "settings:usageLimits",
    description: "settings:seeRemainingQuotaAndCreditsForEverySignedIn",
    icon: "gauge",
    eyebrow: "Provider limits",
  },
  {
    id: "connectors",
    group: "connections",
    label: "settings:connectors",
    description: "settings:connectorsDescription",
    icon: "connectors-1",
    eyebrow: "Remote MCP servers",
  },
  {
    id: "integrations",
    group: "connections",
    label: "settings:mCPConnections",
    description: "lattice:giveCodexClaudeAndOtherLocalAgents",
    icon: "plugin-1",
    eyebrow: "External agents",
  },
  {
    id: "connections",
    group: "connections",
    label: "settings:nav_devices",
    description:
      "Control this computer from your other devices, or control other computers from here.",
    icon: "globe",
    eyebrow: "Remote access",
  },
  {
    id: "computer",
    group: "connections",
    label: "settings:computerUse",
    description: "settings:letAgentsSeeAndControlThisComputerSDesktop",
    icon: "computer-use",
    eyebrow: "Desktop control",
    badge: "workspace:beta",
  },
  {
    id: "appsnap",
    group: "connections",
    label: "settings:appSnap",
    description: "settings:captureAnotherAppSFrontmostWindowDirectlyIntoA",
    icon: "screen-capture",
    eyebrow: "Screen capture",
  },
  {
    id: "mates",
    group: "agents",
    label: "matesEditor:settingsNavLabel",
    description: "matesEditor:settingsNavDescription",
    icon: "robot",
    eyebrow: "Mates",
    badge: "workspace:beta",
  },
  {
    id: "worktrees",
    group: "workspace",
    label: "settings:nav_worktrees",
    description: "lattice:reviewAndCleanUpIsolatedWorkspacesCreated",
    icon: "branch-simple",
    eyebrow: "Workspace management",
  },
  {
    id: "archived",
    group: "workspace",
    label: "settings:nav_archive",
    description: "settings:findAndRestoreThreadsYouPreviouslyArchived",
    icon: "archive",
    eyebrow: "Thread management",
  },
  {
    id: "privacy",
    group: "system",
    label: "settings:nav_privacy",
    description: "settings:nav_privacyDescription",
    icon: "shield",
    eyebrow: "Sharing and access",
  },
  {
    id: "advanced",
    group: "system",
    label: "settings:nav_advanced",
    description: "settings:nav_advancedDescription",
    icon: "toolbox",
    eyebrow: "System tools",
  },
  {
    id: "about",
    group: "system",
    label: "settings:nav_about",
    description: "settings:nav_aboutDescription",
    icon: "circle-info",
    eyebrow: "Version and releases",
  },
] as const;

export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = ALL_SETTINGS_NAV_ITEMS.filter(
  (item) => isSettingsSectionAvailable(item.id),
);

export function settingRowAnchorId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `setting-${slug}`;
}

export function providerAccountAnchorId(instanceId: string): string {
  return `setting-account-${instanceId.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

export function settingsPageSearch(section: SettingsSectionId | undefined, target?: string) {
  return {
    section: section === "general" ? undefined : section,
    target,
    account: undefined,
    provider: undefined,
  };
}

export function providerAccountsSectionId(provider: string): string {
  return `accounts-${provider.toLowerCase()}`;
}

export function normalizeSettingsSection(value: unknown): SettingsSectionId {
  // Models & writing was folded into Agent providers. Keep old bookmarks and
  // host messages working instead of dropping them on General.
  if (value === "models") {
    return "providers";
  }
  if (typeof value !== "string") {
    return "general";
  }
  return (
    SETTINGS_SECTION_IDS.find(
      (candidate) => candidate === value && isSettingsSectionAvailable(candidate),
    ) ?? "general"
  );
}

const HOST_SETTINGS_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  "accounts",
  "worktrees",
  "archived",
  "providers",
  "skills",
  "usage",
  "connectors",
  "integrations",
]);

export function isHostSettingsSection(section: SettingsSectionId): boolean {
  return HOST_SETTINGS_SECTIONS.has(section);
}
