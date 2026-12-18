import type { ModelSlug, ProviderInstanceId, ProviderKind } from "@synara/contracts";
import {
  claudeCliVersionNeededForModel,
  isKnownVersionBelow,
  resolveSelectableModel,
} from "@synara/shared/model";

import { t } from "~/i18n";
import { type StarredModel, starredModelInstanceId, starredModelKey } from "~/lib/starredModels";
import {
  formatProviderModelOptionName,
  getOmpModelSelectionIssue,
  groupProviderModelOptions,
  type ProviderModelOption,
} from "../../providerModelOptions";
import {
  type getComposerTraitSelection,
  planComposerEffortChange,
  supportsComposerFastModeControl,
} from "./composerTraits";

type ComposerTraitSelection = ReturnType<typeof getComposerTraitSelection>;
type StarredTraits = Pick<StarredModel, "effort" | "fastMode" | "serviceTier" | "thinking">;

// The colon keeps it outside the account id alphabet, so no account can claim it.
export const STARRED_TAB = ":starred";
export type ComposerModelPickerTab = typeof STARRED_TAB | ProviderInstanceId;

const COMPOSER_MODEL_FAMILY_PREFIX_BY_PROVIDER: Partial<Record<ProviderKind, RegExp>> = {
  claudeAgent: /^claude\s+(?=\S)/iu,
  codex: /^gpt-(?=\S)/iu,
};

export function composerModelDisplayName(provider: ProviderKind, name: string): string {
  const prefix = COMPOSER_MODEL_FAMILY_PREFIX_BY_PROVIDER[provider];
  return prefix ? name.replace(prefix, "") : name;
}

/** Marks the open picker so global mod+digit handlers (thread jump) yield to its rows. */
export const MODEL_PICKER_POPUP_ATTRIBUTE = "data-model-picker-popup";

// Codex's own catalog gates each model on `minimal_client_version`, so an older
// installed Codex leaves the newer models out of `model/list`. The picker shows
// Codex's list as-is (an old client lacks the tool modes they need), and names the
// newest model and the release that lists it instead. Codex 0.177.3's catalog gates
// GPT-6.3 Astra on 0.177.0 and every older listed model on less, so one note covers
// them all; move both values together when Codex's catalog leads with a newer model.
export const CODEX_NEWEST_MODEL_NAME = "GPT-6.3 Astra";
export const CODEX_NEWEST_MODEL_MINIMUM_VERSION = "0.177.0";

/** True only for a known Codex version below the one that can list the newest model. */
export function codexNeedsUpdateForNewestModel(
  provider: ProviderKind,
  version: string | null | undefined,
): boolean {
  return provider === "codex" && isKnownVersionBelow(version, CODEX_NEWEST_MODEL_MINIMUM_VERSION);
}

/**
 * The Claude Code version `model` needs when the installed one is known to be older;
 * null for other providers, or when it can run the model, the version is unknown, or no
 * minimum applies. The table lives in shared/model, beside the alias resolution.
 */
export function claudeCliVersionNeededFor(
  provider: ProviderKind,
  model: string,
  version: string | null | undefined,
): string | null {
  return provider === "claudeAgent" ? claudeCliVersionNeededForModel(model, version) : null;
}

export function isModelPickerShortcutScopeActive(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector(`[${MODEL_PICKER_POPUP_ATTRIBUTE}]`) !== null
  );
}

export const MODEL_PICKER_SHORTCUT_ROW_LIMIT = 9;

// Controls the model does not expose stay `null` so applying a preset never invents an option the provider would reject.
export function resolveStarredTraits(
  selection: Pick<
    ComposerTraitSelection,
    | "caps"
    | "effort"
    | "effortLevels"
    | "fastModeDescriptor"
    | "fastModeEnabled"
    | "supportsUltrafastMode"
    | "ultrafastModeEnabled"
    | "thinkingEnabled"
  >,
): StarredTraits {
  return {
    effort: selection.effortLevels.length > 0 ? selection.effort : null,
    fastMode:
      supportsComposerFastModeControl(selection) || selection.supportsUltrafastMode
        ? selection.fastModeEnabled
        : null,
    ...(selection.ultrafastModeEnabled ? { serviceTier: "ultrafast" } : {}),
    thinking: selection.thinkingEnabled,
  };
}

export function buildStarredModelOptionsPatch(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  starred: StarredTraits;
}): Record<string, unknown> {
  const { provider, selection, starred } = input;
  const patch: Record<string, unknown> = {};
  if (starred.effort !== null) {
    const plan = planComposerEffortChange({
      provider,
      selection: { ...selection, ultrathinkPromptControlled: false },
      prompt: "",
      value: starred.effort,
    });
    if (plan?.kind === "options") {
      Object.assign(patch, plan.patch);
    }
  }
  if (provider === "codex" && starred.serviceTier === "ultrafast") {
    if (selection.supportsUltrafastMode) patch.serviceTier = starred.serviceTier;
    else patch.fastMode = false;
  } else if (
    starred.fastMode !== null &&
    (supportsComposerFastModeControl(selection) ||
      (starred.fastMode === false && selection.supportsUltrafastMode))
  ) {
    patch.fastMode = starred.fastMode;
  }
  if (starred.thinking !== null && selection.thinkingEnabled !== null) {
    patch.thinking = starred.thinking;
  }
  return patch;
}

// "High · Fast" style summary of a preset, labelled through the target model's ladder.
// `localizeLabel` translates each fixed English word; the default leaves them as they are.
export function formatStarredTraitsLabel(
  starred: StarredTraits,
  effortLevels: ComposerTraitSelection["effortLevels"],
  localizeLabel: (label: string) => string = (label) => label,
): string {
  const effortLabel =
    starred.effort !== null
      ? (effortLevels.find((level) => level.value === starred.effort)?.label ?? starred.effort)
      : null;
  return [
    effortLabel,
    effortLabel === null && starred.thinking !== null
      ? `Thinking ${starred.thinking ? "On" : "Off"}`
      : null,
    starred.serviceTier === "ultrafast"
      ? t("chat:traitsPicker_ultrafast")
      : starred.fastMode
        ? "Fast"
        : null,
  ]
    .filter((part): part is string => part !== null)
    .map(localizeLabel)
    .join(" · ");
}

export function starredTraitsMatch(starred: StarredTraits, current: StarredTraits): boolean {
  return (
    (starred.effort === null || starred.effort === current.effort) &&
    (starred.serviceTier || starred.fastMode !== null
      ? starred.serviceTier === current.serviceTier && starred.fastMode === current.fastMode
      : true) &&
    (starred.thinking === null || starred.thinking === current.thinking)
  );
}

export type ComposerModelPickerRow = {
  key: string;
  provider: ProviderKind;
  instanceId?: string;
  model: string;
  selectableModel: ModelSlug | null;
  name: string;
  detail: string | null;
  selected: boolean;
  groupLabel: string | null;
  preset: StarredModel | null;
};

export function buildProviderTabRows(input: {
  provider: ProviderKind;
  instanceId?: string;
  options: ReadonlyArray<ProviderModelOption>;
  query: string;
  selectedModel: string | null;
  /** Label for a model the account refused at run time; null keeps the row usable. */
  unavailableModelLabelFor?: (model: string) => string | null;
}): ComposerModelPickerRow[] {
  const { provider, query } = input;
  const filteredOptions =
    query.length > 0
      ? input.options.filter((option) =>
          [option.name, option.slug, option.upstreamProviderName, option.upstreamProviderId]
            .join(" ")
            .toLowerCase()
            .includes(query),
        )
      : input.options;
  return groupProviderModelOptions(filteredOptions).flatMap((group) =>
    group.options.map((option) => {
      const unavailableLabel = input.unavailableModelLabelFor?.(option.slug) ?? null;
      return {
        key: `${input.instanceId ?? provider}:${option.slug}`,
        provider,
        ...(input.instanceId && input.instanceId !== provider
          ? { instanceId: input.instanceId }
          : {}),
        model: option.slug,
        selectableModel:
          unavailableLabel !== null ||
          (provider === "omp" && getOmpModelSelectionIssue(option.slug, input.options))
            ? null
            : option.slug,
        name: option.name,
        detail: unavailableLabel,
        selected: unavailableLabel === null && option.slug === input.selectedModel,
        groupLabel: group.label,
        preset: null,
      };
    }),
  );
}

export function buildStarredTabRows(input: {
  starredModels: ReadonlyArray<StarredModel>;
  modelOptionsFor: (
    provider: ProviderKind,
    instanceId: string,
  ) => ReadonlyArray<ProviderModelOption>;
  accountLabelFor?: (instanceId: string) => string | undefined;
  query: string;
  current: { provider: ProviderKind; instanceId: string; model: string } & StarredTraits;
  effortLevelsFor: (
    provider: ProviderKind,
    model: string,
    instanceId: string,
  ) => ComposerTraitSelection["effortLevels"];
  /** Translates the fixed English words of a row's detail (traits, "Unavailable"). */
  localizeLabel?: (label: string) => string;
  /** Label for a model its account refused at run time; null keeps the row usable. */
  unavailableModelLabelFor?: (
    provider: ProviderKind,
    instanceId: string,
    model: string,
  ) => string | null;
  supportsUltrafastFor?: (model: string, instanceId: string) => boolean;
}): ComposerModelPickerRow[] {
  const localizeLabel = input.localizeLabel ?? ((label: string) => label);
  return input.starredModels.flatMap((entry) => {
    const instanceId = starredModelInstanceId(entry);
    const options = input.modelOptionsFor(entry.provider, instanceId);
    const accountLabel = input.accountLabelFor?.(instanceId);
    const catalogModel =
      entry.provider === "omp" && getOmpModelSelectionIssue(entry.model, options)
        ? null
        : resolveSelectableModel(entry.provider, entry.model, options);
    const refusedLabel =
      catalogModel === null
        ? null
        : (input.unavailableModelLabelFor?.(entry.provider, instanceId, catalogModel) ?? null);
    const selectableModel = refusedLabel === null ? catalogModel : null;
    const name =
      options.find((option) => option.slug === catalogModel)?.name ??
      formatProviderModelOptionName({ provider: entry.provider, slug: entry.model });
    if (
      input.query.length > 0 &&
      !`${name} ${entry.model} ${entry.provider} ${accountLabel ?? ""}`
        .toLowerCase()
        .includes(input.query)
    ) {
      return [];
    }
    const traitsLabel = formatStarredTraitsLabel(
      entry.serviceTier && !input.supportsUltrafastFor?.(entry.model, instanceId)
        ? { ...entry, serviceTier: undefined }
        : entry,
      input.effortLevelsFor(entry.provider, entry.model, instanceId),
      localizeLabel,
    );
    return [
      {
        key: starredModelKey(entry),
        provider: entry.provider,
        ...(instanceId !== entry.provider ? { instanceId } : {}),
        model: entry.model,
        selectableModel,
        name,
        detail:
          refusedLabel ??
          (selectableModel === null
            ? localizeLabel("Unavailable")
            : [accountLabel, traitsLabel].filter(Boolean).join(" · ") || null),
        selected:
          selectableModel !== null &&
          entry.provider === input.current.provider &&
          instanceId === input.current.instanceId &&
          selectableModel === input.current.model &&
          starredTraitsMatch(entry, input.current),
        groupLabel: null,
        preset: entry,
      },
    ];
  });
}

export function modelPickerShortcutRowIndex(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): number | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  if (!/^[1-9]$/u.test(event.key)) return null;
  return Number(event.key) - 1;
}
