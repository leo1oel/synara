// FILE: settingsPanelStyles.ts
// Purpose: Shared layout tokens for the settings content panel (page, groups, rows).
// Layer: Settings UI styling
// Exports: page, group, row, and inset list class names

export const SETTINGS_RADIUS_CLASS_NAME = "rounded-xl";

export const SETTINGS_INSET_RADIUS_CLASS_NAME = "rounded-lg";

export const SETTINGS_CONTROL_RADIUS_CLASS_NAME = "rounded-lg!";

export const SETTINGS_CONTROL_BORDER_CLASS_NAME = "border border-[color:var(--color-border)]";

/** Main settings shell — opaque and matched to the chat surface (see `--app-settings-surface`). */
export const SETTINGS_PAGE_BACKGROUND_CLASS_NAME = "app-settings-surface";

/** Group heading above a settings block. The embedded host adds the divider and type scale. */
export const SETTINGS_SECTION_LABEL_CLASS_NAME = "settings-group-heading";

/** The gap above every settings group but a page's first. Also set on anything that wraps a
 *  group (an anchor `div`) or stacks a second panel's groups on the same page, where the
 *  group itself is a first child and would otherwise lose it. */
export const SETTINGS_PANEL_SECTION_GAP_CLASS_NAME = "not-first:mt-7";

/** Vertical rhythm between stacked settings groups in the content panel. */
export const SETTINGS_PANEL_SECTION_CLASS_NAME = `settings-group flex flex-col gap-1.5 ${SETTINGS_PANEL_SECTION_GAP_CLASS_NAME}`;

/** Unframed settings group. Rows sit directly on the page surface. */
export const SETTINGS_CARD_CLASS_NAME = "settings-group-rows";

/** Row padding inside a settings group. */
export const SETTINGS_CARD_ROW_CLASS_NAME =
  "settings-row px-0 py-[var(--app-density-settings-row-padding-y,0.625rem)]";

export const SETTINGS_CARD_ROW_TITLE_CLASS_NAME = "text-ui font-medium text-foreground";

export const SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME = "text-ui text-muted-foreground";

export const SETTINGS_CARD_ROW_DIVIDER_CLASS_NAME = "border-t border-[color:var(--color-border)]";

/** Hairlines between the stacked children of a card or inset list. Applied by
 *  {@link SETTINGS_CARD_CLASS_NAME} consumers (`SettingsCard`) and by any surface that
 *  stacks rows itself, so every settings group separates its rows the same way. */
export const SETTINGS_STACKED_ROWS_DIVIDER_CLASS_NAME = "";

export const SETTINGS_OUTLINED_SURFACE_CLASS_NAME = [
  "bg-transparent",
  SETTINGS_CONTROL_BORDER_CLASS_NAME,
  SETTINGS_INSET_RADIUS_CLASS_NAME,
].join(" ");

export const SETTINGS_INSET_LIST_CLASS_NAME = `overflow-hidden ${SETTINGS_OUTLINED_SURFACE_CLASS_NAME}`;

export const SETTINGS_EMPTY_STATE_CLASS_NAME = [
  "bg-transparent",
  SETTINGS_CONTROL_BORDER_CLASS_NAME,
  SETTINGS_RADIUS_CLASS_NAME,
  "border-dashed",
].join(" ");
