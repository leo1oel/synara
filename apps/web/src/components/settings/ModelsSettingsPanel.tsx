import {
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  GIT_TEXT_GENERATION_PROVIDERS,
  PROVIDER_DISPLAY_NAMES,
  MAX_SOURCE_CONTROL_CUSTOM_INSTRUCTIONS_LENGTH,
  type GitTextGenerationProvider,
  type ProviderInstanceId,
  type ProviderKind,
  type SourceControlWritingStyle,
} from "@synara/contracts";
import {
  getModelOptions,
  normalizeModelSlug,
  sanitizeTaskModelOptions,
  taskModelEffort,
  taskModelEffortOptionId,
  taskModelEffortOptions,
  taskModelSpeed,
  taskModelSpeedOptions,
  taskModelSpeedOptionValues,
  type TaskModelCapabilities,
  type TaskModelPath,
  type TaskModelSpeed,
} from "@synara/shared/model";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import {
  CUSTOM_MODEL_EDITOR_PROVIDER_SETTINGS,
  type AppSettingsBinding,
  MAX_CUSTOM_MODEL_LENGTH,
  getAppModelOptions,
  getCustomModelsForProvider,
  getDefaultCustomModelsForProvider,
  getProviderInstanceOptions,
  isGitTextGenerationSettingsDirty,
  patchCustomModels,
} from "~/appSettings";
import { isSynaraEmbedMode } from "~/embedMode";
import {
  getTaskModelRuntimeCapabilities,
  runtimeEffortLabel,
} from "~/components/chat/runtimeModelCapabilities";
import { useProviderModelCatalog } from "~/hooks/useProviderModelCatalog";
import { PlusIcon, XIcon } from "~/lib/icons";
import { resolveProviderDiscoveryCwd } from "~/lib/providerDiscovery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import { SETTINGS_INSET_LIST_CLASS_NAME } from "~/settingsPanelStyles";

import { Button } from "../ui/button";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import {
  SettingResetButton,
  SettingsSelectControl,
  useSettingsRestoreSignal,
} from "./SettingControls";
import { SettingsRow, SettingsSection, SettingsSelectPopup } from "./SettingsPanelPrimitives";
import { BooleanSettingRow } from "./BooleanSettingRow";
import { DebouncedSettingTextarea } from "./DebouncedSettingTextInput";
import { DefaultProviderSettingsRow } from "./DefaultProviderSettingsRow";
import { t, useTranslation } from "~/i18n";

const SOURCE_CONTROL_WRITING_OPTIONS: readonly {
  value: SourceControlWritingStyle;
  label: string;
  description: string;
}[] = [
  {
    value: "repository",
    label: "settings:repositoryConventions",
    description: "settings:inEachProjectMatchesRecentChangeDescriptionsAndChange",
  },
  {
    value: "conventional",
    label: "settings:conventionalCommits",
    description: "settings:useConventionalCommitPrefixesAndKeepChangeRequestText",
  },
  {
    value: "custom",
    label: "settings:customInstructions",
    description: "settings:useYourInstructionsForChangeDescriptionsAndChangeRequests",
  },
];

// Picker values are "instance:provider:model"; this one has no colon, so it
// never collides with a model choice.
const PROOFREAD_INHERIT_VALUE = "inherit";
const SYNONYMS_AUTOMATIC_VALUE = "automatic";

// A signed-out agy lists no models and Antigravity has no built-in list, so
// offer its default model; a task run on it then says how to sign in.
function listedGitWritingOptions<Option extends { slug: string; name: string }>(
  provider: ProviderKind,
  options: readonly Option[],
): ReadonlyArray<Option | { slug: string; name: string }> {
  if (provider !== "antigravity" || options.length > 0) return options;
  const model = DEFAULT_MODEL_BY_PROVIDER.antigravity;
  return [{ slug: model, name: model }];
}

type CustomModelValidationResult =
  | { readonly model: string; readonly error?: never }
  | { readonly model?: never; readonly error: string };

export function validateCustomModelInput(input: {
  readonly provider: ProviderKind;
  readonly value: string;
  readonly savedModels: readonly string[];
}): CustomModelValidationResult {
  const normalized = normalizeModelSlug(input.value, input.provider);
  if (!normalized) {
    return { error: "settings:modelSlugRequired" };
  }
  if (getModelOptions(input.provider).some((option) => option.slug === normalized)) {
    return { error: "settings:modelAlreadyBuiltIn" };
  }
  if (normalized.length > MAX_CUSTOM_MODEL_LENGTH) {
    return { error: "settings:modelSlugTooLong" };
  }
  if (input.savedModels.includes(normalized)) {
    return { error: "settings:customModelAlreadySaved" };
  }
  return { model: normalized };
}

function isCustomModelEditorProvider(value: string | null): value is ProviderKind {
  return CUSTOM_MODEL_EDITOR_PROVIDER_SETTINGS.some((config) => config.provider === value);
}

// Task efforts and speeds (Settings → Models: Git writing, proofreading, compile
// repair). Each task keeps its own beside its model; a model that cannot take
// one of them (no such effort level, no Fast speed) runs the task at its own
// default instead, and the row says so. What a Codex model offers comes from
// the discovered catalog of the instance the task runs on.
const TASK_OPTION_DEFAULT = "default";

type TaskModelChoice = {
  readonly provider: ProviderKind;
  readonly model: string;
  readonly path: TaskModelPath;
  readonly effort: string | undefined;
  readonly speed: TaskModelSpeed | undefined;
  readonly capabilities: TaskModelCapabilities | undefined;
};

/**
 * The effort and speed a task keeps after the writer picks `model`: the chosen
 * ones while the new model still offers them, the model's own default for the
 * ones it does not.
 */
function narrowTaskModelChoice(choice: TaskModelChoice): {
  readonly effort: string | undefined;
  readonly speed: TaskModelSpeed | undefined;
} {
  const requested: Record<string, unknown> = {
    ...(choice.effort ? { [taskModelEffortOptionId(choice.provider)]: choice.effort } : {}),
    ...taskModelSpeedOptionValues(choice.speed),
  };
  const input = {
    provider: choice.provider,
    model: choice.model,
    path: choice.path,
    capabilities: choice.capabilities,
  };
  const options = sanitizeTaskModelOptions({ ...input, options: requested });
  return {
    effort: taskModelEffort({ ...input, options }),
    speed: taskModelSpeed({ ...input, options }),
  };
}

/** What a task's two selects offer, and what the row says they mean. */
function taskModelOptionHints(
  provider: ProviderKind,
  model: string,
  path: TaskModelPath,
  capabilities: TaskModelCapabilities | undefined,
): string {
  const effort =
    taskModelEffortOptions(provider, model, path, capabilities).length > 0
      ? t("lattice:atDefaultTheTaskUsesTheReasoningEffortTheModel")
      : t("lattice:thisModelHasNoReasoningEffortChoiceSoTheTaskRunsAtItsOwn");
  const speed =
    taskModelSpeedOptions(provider, model, path, capabilities).length > 0
      ? t("lattice:atDefaultTheTaskRunsAtTheModelsOwnSpeed")
      : t("lattice:thisModelHasNoFastSpeedSoTheTaskRunsAtItsNormal");
  return `${effort} ${speed}`;
}

function taskModelSpeedLabel(speed: TaskModelSpeed): string {
  return speed === "ultrafast" ? t("chat:traitsPicker_ultrafast") : t("lattice:fast");
}

/** The effort and speed selects of one task, beside its model. */
function TaskModelOptionSelects(input: {
  readonly label: string;
  readonly choice: TaskModelChoice;
  readonly disabled?: boolean;
  readonly onChange: (next: {
    readonly effort: string | undefined;
    readonly speed: TaskModelSpeed | undefined;
  }) => void;
}) {
  const { provider, model, path, effort, speed, capabilities } = input.choice;
  const effortLevels = taskModelEffortOptions(provider, model, path, capabilities);
  const speeds = taskModelSpeedOptions(provider, model, path, capabilities);
  // A saved value the list does not show yet (the catalog is still loading)
  // keeps its own name rather than reading as the default.
  const effortLabel = effort
    ? (effortLevels.find((level) => level.value === effort)?.label ?? runtimeEffortLabel(effort))
    : t("lattice:modelDefault");
  // One task keeps two controls (effort, speed) where a settings row expects
  // one, so they travel together in their own slot: Lattice's embedded trailing
  // column is 170px, and a pair laid straight into it overflowed back over the
  // row's own description.
  return (
    <div data-slot="task-model-options" className="flex items-center gap-2">
      <SettingsSelectControl
        value={effort ?? TASK_OPTION_DEFAULT}
        disabled={input.disabled || effortLevels.length === 0}
        onValueChange={(value) =>
          input.onChange({
            effort: value === TASK_OPTION_DEFAULT ? undefined : value,
            speed,
          })
        }
        ariaLabel={t("lattice:reasoningEffortFor", { value0: input.label })}
        triggerClassName="w-36"
        valueContent={effortLabel}
      >
        <SelectItem value={TASK_OPTION_DEFAULT}>{t("lattice:modelDefault")}</SelectItem>
        {effortLevels.map((level) => (
          <SelectItem key={level.value} value={level.value}>
            {level.label}
          </SelectItem>
        ))}
      </SettingsSelectControl>
      <SettingsSelectControl
        value={speed ?? TASK_OPTION_DEFAULT}
        disabled={input.disabled || speeds.length === 0}
        onValueChange={(value) =>
          input.onChange({
            effort,
            speed: speeds.find((option) => option === value),
          })
        }
        ariaLabel={t("lattice:speedFor", { value0: input.label })}
        triggerClassName="w-32"
        valueContent={speed ? taskModelSpeedLabel(speed) : t("lattice:modelDefault")}
      >
        <SelectItem value={TASK_OPTION_DEFAULT}>{t("lattice:modelDefault")}</SelectItem>
        {speeds.map((option) => (
          <SelectItem key={option} value={option}>
            {taskModelSpeedLabel(option)}
          </SelectItem>
        ))}
      </SettingsSelectControl>
    </div>
  );
}

export function ModelsSettingsPanel({
  settings,
  defaults,
  updateSettings,
  resetEpoch,
  active,
}: AppSettingsBinding & { readonly resetEpoch: number; readonly active: boolean }) {
  const { t } = useTranslation();

  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const [selectedCustomModelProvider, setSelectedCustomModelProvider] =
    useState<ProviderKind>("codex");
  const [customModelInputByProvider, setCustomModelInputByProvider] = useState<
    Partial<Record<ProviderKind, string>>
  >({});
  const [customModelErrorByProvider, setCustomModelErrorByProvider] = useState<
    Partial<Record<ProviderKind, string | null>>
  >({});
  const [showAllCustomModels, setShowAllCustomModels] = useState(false);
  // Lattice has no provider enablement gate, so every custom-model provider stays editable.
  const enabledCustomModelProviderSettings = CUSTOM_MODEL_EDITOR_PROVIDER_SETTINGS;

  useSettingsRestoreSignal(resetEpoch, () => {
    setSelectedCustomModelProvider("codex");
    setCustomModelInputByProvider({});
    setCustomModelErrorByProvider({});
    setShowAllCustomModels(false);
  });

  const { textGenerationModel, textGenerationProvider, textGenerationProviderInstanceId } =
    settings;
  const currentGitTextGenerationProvider = textGenerationProvider ?? "codex";
  const currentGitTextGenerationInstanceId =
    textGenerationProviderInstanceId ?? currentGitTextGenerationProvider;
  const currentGitTextGenerationModel = textGenerationModel ?? DEFAULT_GIT_TEXT_GENERATION_MODEL;
  const currentCompileRepairProvider = settings.compileRepairProvider ?? "codex";
  const currentCompileRepairModel =
    settings.compileRepairModel ?? DEFAULT_GIT_TEXT_GENERATION_MODEL;
  const gitWritingModelHintByProvider = useMemo<Partial<Record<ProviderKind, string | null>>>(
    () => ({ [currentGitTextGenerationProvider]: currentGitTextGenerationModel }),
    [currentGitTextGenerationModel, currentGitTextGenerationProvider],
  );
  const providerModelDiscoveryCwd = resolveProviderDiscoveryCwd({
    activeThreadWorktreePath: null,
    activeProjectCwd: null,
    serverCwd: serverConfigQuery.data?.cwd ?? null,
  });
  const {
    modelOptionsByProviderInstance: gitWritingCatalogOptionsByInstance,
    runtimeModelsByProviderInstance: gitWritingRuntimeModelsByInstance,
  } = useProviderModelCatalog({
    selectedProvider: currentGitTextGenerationProvider,
    selectedProviderInstanceId: currentGitTextGenerationInstanceId,
    discoveryEnabled: active,
    cwd: providerModelDiscoveryCwd,
    modelHintByProvider: gitWritingModelHintByProvider,
    prefetchProviders: GIT_TEXT_GENERATION_PROVIDERS,
  });
  const providerInstanceOptions = useMemo(() => getProviderInstanceOptions(settings), [settings]);
  const gitTextGenerationPickerOptions = useMemo(
    () =>
      providerInstanceOptions.flatMap((instance) =>
        (instance.enabled || instance.instanceId === currentGitTextGenerationInstanceId) &&
        GIT_TEXT_GENERATION_PROVIDERS.includes(instance.provider as GitTextGenerationProvider)
          ? listedGitWritingOptions(
              instance.provider,
              gitWritingCatalogOptionsByInstance[instance.instanceId] ?? [],
            ).map((option) => ({
              key: `${instance.instanceId}:${instance.provider}:${option.slug}`,
              value: `${instance.instanceId}:${instance.provider}:${option.slug}`,
              instance,
              option: { ...option, provider: instance.provider },
            }))
          : [],
      ),
    [
      currentGitTextGenerationInstanceId,
      gitWritingCatalogOptionsByInstance,
      providerInstanceOptions,
    ],
  );
  const currentGitTextGenerationValue = `${currentGitTextGenerationInstanceId}:${currentGitTextGenerationProvider}:${currentGitTextGenerationModel}`;
  const repairProviders = useMemo(
    () => CUSTOM_MODEL_EDITOR_PROVIDER_SETTINGS.map((config) => config.provider),
    [],
  );
  const repairModelHintByProvider = useMemo(
    () => ({ [currentCompileRepairProvider]: currentCompileRepairModel }),
    [currentCompileRepairProvider, currentCompileRepairModel],
  );
  const {
    modelOptionsByProvider: repairCatalogOptionsByProvider,
    runtimeModelsByProviderInstance: repairRuntimeModelsByInstance,
  } = useProviderModelCatalog({
    selectedProvider: currentCompileRepairProvider,
    discoveryEnabled: active,
    cwd: providerModelDiscoveryCwd,
    modelHintByProvider: repairModelHintByProvider,
    prefetchProviders: repairProviders,
  });
  const compileRepairModelOptions = repairProviders.flatMap((provider) => {
    const options = repairCatalogOptionsByProvider[provider];
    const fallback = getAppModelOptions(
      provider,
      getCustomModelsForProvider(settings, provider),
      provider === currentCompileRepairProvider ? currentCompileRepairModel : null,
    );
    return [
      ...options.map((option) => ({ ...option, provider })),
      ...fallback.filter((option) => !options.some((known) => known.slug === option.slug)),
    ];
  });
  // What each task's model offers, from the catalog of the instance it runs on.
  const gitWritingCapabilitiesFor = (
    provider: ProviderKind,
    instanceId: string,
    model: string,
  ): TaskModelCapabilities | undefined =>
    getTaskModelRuntimeCapabilities({
      provider,
      model,
      runtimeModels: gitWritingRuntimeModelsByInstance[instanceId as ProviderInstanceId],
    });
  const currentCompileRepairInstanceId =
    settings.compileRepairProviderInstanceId ?? currentCompileRepairProvider;
  const compileRepairCapabilitiesFor = (
    provider: ProviderKind,
    model: string,
  ): TaskModelCapabilities | undefined =>
    getTaskModelRuntimeCapabilities({
      provider,
      model,
      // A new provider runs the repair on its default instance.
      runtimeModels:
        repairRuntimeModelsByInstance[
          (provider === currentCompileRepairProvider
            ? currentCompileRepairInstanceId
            : provider) as ProviderInstanceId
        ],
    });
  const gitWritingCapabilities = gitWritingCapabilitiesFor(
    currentGitTextGenerationProvider,
    currentGitTextGenerationInstanceId,
    currentGitTextGenerationModel,
  );
  const compileRepairCapabilities = compileRepairCapabilitiesFor(
    currentCompileRepairProvider,
    currentCompileRepairModel,
  );
  const isGitTextGenerationModelDirty = isGitTextGenerationSettingsDirty(settings, defaults);
  const selectedGitTextGenerationPickerOption = gitTextGenerationPickerOptions.find(
    (entry) => entry.value === currentGitTextGenerationValue,
  );
  const selectedGitTextGenerationModelName =
    selectedGitTextGenerationPickerOption?.option.name ??
    gitWritingCatalogOptionsByInstance[currentGitTextGenerationInstanceId]?.find(
      (option) => option.slug === currentGitTextGenerationModel,
    )?.name ??
    currentGitTextGenerationModel;
  const selectedGitTextGenerationInstanceLabel =
    selectedGitTextGenerationPickerOption?.instance.label ??
    providerInstanceOptions.find(
      (option) => option.instanceId === currentGitTextGenerationInstanceId,
    )?.label;
  const selectedGitTextGenerationModelLabel =
    selectedGitTextGenerationInstanceLabel &&
    selectedGitTextGenerationInstanceLabel !==
      PROVIDER_DISPLAY_NAMES[currentGitTextGenerationProvider]
      ? t("common:symbol9", {
          value0: selectedGitTextGenerationInstanceLabel,
          value1: selectedGitTextGenerationModelName,
        })
      : selectedGitTextGenerationModelName;
  // Proofreading offers the Git writing choices, since both run on the same
  // tool-free text-generation path, plus inheriting whatever Git writing uses.
  const proofreadOverrideValue = settings.proofreadModel
    ? `${settings.proofreadProviderInstanceId ?? settings.proofreadProvider ?? "codex"}:${settings.proofreadProvider ?? "codex"}:${settings.proofreadModel}`
    : null;
  const proofreadCapabilities = proofreadOverrideValue
    ? gitWritingCapabilitiesFor(
        settings.proofreadProvider ?? "codex",
        settings.proofreadProviderInstanceId ?? settings.proofreadProvider ?? "codex",
        settings.proofreadModel ?? currentGitTextGenerationModel,
      )
    : gitWritingCapabilities;
  const selectedProofreadPickerOption = proofreadOverrideValue
    ? gitTextGenerationPickerOptions.find((entry) => entry.value === proofreadOverrideValue)
    : undefined;
  const inheritedProofreadLabel = t("lattice:sameAsGitWriting", {
    model: selectedGitTextGenerationModelLabel,
  });
  const selectedProofreadModelLabel = !proofreadOverrideValue
    ? inheritedProofreadLabel
    : selectedProofreadPickerOption
      ? `${selectedProofreadPickerOption.instance.label} / ${selectedProofreadPickerOption.option.name}`
      : (settings.proofreadModel ?? "");
  const synonymsOverrideValue = settings.synonymsModel
    ? `${settings.synonymsProviderInstanceId ?? settings.synonymsProvider ?? "codex"}:${settings.synonymsProvider ?? "codex"}:${settings.synonymsModel}`
    : null;
  const selectedSynonymsPickerOption = synonymsOverrideValue
    ? gitTextGenerationPickerOptions.find((entry) => entry.value === synonymsOverrideValue)
    : undefined;
  const selectedSynonymsModelLabel = !synonymsOverrideValue
    ? t("settings:automatic")
    : selectedSynonymsPickerOption
      ? `${selectedSynonymsPickerOption.instance.label} / ${selectedSynonymsPickerOption.option.name}`
      : (settings.synonymsModel ?? "");
  const selectedCustomModelProviderSettings =
    enabledCustomModelProviderSettings.find(
      (config) => config.provider === selectedCustomModelProvider,
    ) ?? enabledCustomModelProviderSettings[0];
  const activeCustomModelProvider =
    selectedCustomModelProviderSettings?.provider ?? selectedCustomModelProvider;
  const selectedCustomModelInput = customModelInputByProvider[activeCustomModelProvider] ?? "";
  const selectedCustomModelError = customModelErrorByProvider[activeCustomModelProvider] ?? null;
  const savedCustomModelRows = useMemo(
    () =>
      enabledCustomModelProviderSettings.flatMap((config) =>
        getCustomModelsForProvider(settings, config.provider).map((slug) => ({
          key: `${config.provider}:${slug}`,
          provider: config.provider,
          providerTitle: config.title,
          slug,
        })),
      ),
    [enabledCustomModelProviderSettings, settings],
  );
  const visibleCustomModelRows = savedCustomModelRows.slice(0, 5);
  const overflowCustomModelRows = savedCustomModelRows.slice(5);

  const addCustomModel = useCallback(
    (provider: ProviderKind) => {
      const customModels = getCustomModelsForProvider(settings, provider);
      const result = validateCustomModelInput({
        provider,
        value: customModelInputByProvider[provider] ?? "",
        savedModels: customModels,
      });
      if ("error" in result) {
        setCustomModelErrorByProvider((existing) => ({
          ...existing,
          [provider]: result.error,
        }));
        return;
      }

      updateSettings(patchCustomModels(provider, [...customModels, result.model]));
      setCustomModelInputByProvider((existing) => ({ ...existing, [provider]: "" }));
      setCustomModelErrorByProvider((existing) => ({ ...existing, [provider]: null }));
    },
    [customModelInputByProvider, t, settings, updateSettings],
  );

  const removeCustomModel = useCallback(
    (provider: ProviderKind, slug: string) => {
      const customModels = getCustomModelsForProvider(settings, provider);
      updateSettings(
        patchCustomModels(
          provider,
          customModels.filter((model) => model !== slug),
        ),
      );
      setCustomModelErrorByProvider((existing) => ({ ...existing, [provider]: null }));
    },
    [settings, updateSettings],
  );

  const resetCustomModels = useCallback(() => {
    const patch = Object.assign(
      {},
      ...enabledCustomModelProviderSettings.map((config) =>
        patchCustomModels(config.provider, [
          ...getDefaultCustomModelsForProvider(defaults, config.provider),
        ]),
      ),
    );
    updateSettings(patch);
    setCustomModelErrorByProvider({});
    setShowAllCustomModels(false);
  }, [defaults, enabledCustomModelProviderSettings, updateSettings]);

  const renderCustomModelRow = (
    row: (typeof savedCustomModelRows)[number],
    removeFirstBorder: boolean,
  ) => (
    <div
      key={row.key}
      className={cn(
        "group grid grid-cols-[minmax(5rem,6rem)_minmax(0,1fr)_auto] items-center gap-3 border-t border-[color:var(--color-border)] px-4 py-2",
        removeFirstBorder && "first:border-t-0",
      )}
    >
      <span className="truncate text-ui leading-snug text-muted-foreground">
        {row.providerTitle}
      </span>
      <code className="min-w-0 truncate text-ui-lg leading-snug text-foreground">{row.slug}</code>
      <button
        type="button"
        className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 hover:opacity-100"
        aria-label={t("workspace:remove", { value0: row.slug })}
        onClick={() => removeCustomModel(row.provider, row.slug)}
      >
        <XIcon className="size-3.5 text-muted-foreground hover:text-foreground" />
      </button>
    </div>
  );

  if (!active) return null;

  const writingOption = SOURCE_CONTROL_WRITING_OPTIONS.find(
    (option) => option.value === settings.sourceControlWritingStyle,
  )!;
  const isWritingStyleDirty =
    settings.sourceControlWritingStyle !== defaults.sourceControlWritingStyle ||
    settings.sourceControlCustomInstructions !== defaults.sourceControlCustomInstructions;

  return (
    <div className="space-y-6">
      <SettingsSection title="settings:models_generationDefaults">
        {/* Lattice shows this page instead of General, so the provider new chats
            start on is set here. */}
        <DefaultProviderSettingsRow
          settings={settings}
          defaults={defaults}
          updateSettings={updateSettings}
        />
        <SettingsRow
          id="setting-source-control-writing-style"
          title="settings:sourceControlWritingStyle"
          description={t(writingOption.description)}
          resetAction={
            isWritingStyleDirty ? (
              <SettingResetButton
                label={t("settings:sourceControlWritingStyle2")}
                onClick={() =>
                  updateSettings({
                    sourceControlWritingStyle: defaults.sourceControlWritingStyle,
                    sourceControlCustomInstructions: defaults.sourceControlCustomInstructions,
                  })
                }
              />
            ) : null
          }
          control={
            <SettingsSelectControl
              value={settings.sourceControlWritingStyle}
              onValueChange={(value) => {
                const option = SOURCE_CONTROL_WRITING_OPTIONS.find(
                  (option) => option.value === value,
                );
                if (option) updateSettings({ sourceControlWritingStyle: option.value });
              }}
              ariaLabel={t("settings:sourceControlWritingStyle")}
              triggerClassName="w-full sm:w-60"
              valueContent={t(writingOption.label)}
            >
              {SOURCE_CONTROL_WRITING_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.label)}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        >
          <DisclosureRegion open={settings.sourceControlWritingStyle === "custom"}>
            <DebouncedSettingTextarea
              key={resetEpoch}
              className="mt-3 [&_textarea]:min-h-28 [&_textarea]:resize-y"
              aria-label={t("settings:customSourceControlWritingInstructions")}
              placeholder={t("settings:keepTitlesConciseUseShortBulletPointsInDescriptions")}
              maxLength={MAX_SOURCE_CONTROL_CUSTOM_INSTRUCTIONS_LENGTH}
              value={settings.sourceControlCustomInstructions}
              onCommit={(value) => updateSettings({ sourceControlCustomInstructions: value })}
            />
          </DisclosureRegion>
        </SettingsRow>
        {/* Lattice never adds the footer (pullRequestAttributionUnavailableInHost). */}
        {isSynaraEmbedMode() ? null : (
          <BooleanSettingRow
            settings={settings}
            defaults={defaults}
            updateSettings={updateSettings}
            id="setting-synara-attribution"
            settingKey="gitAttributionEnabled"
            title="settings:addSynaraAttribution"
            description="settings:addsCreatedWithSynaraToTheEndOfPullRequests"
            resetLabel="settings:addSynaraAttribution2"
            ariaLabel="settings:addSynaraAttributionToPullRequests"
          />
        )}
        <SettingsRow
          id="setting-git-writing-model"
          title="settings:changed_gitWritingModel"
          description={t("lattice:usedForGeneratedCommitMessagesPRTitles")}
          resetAction={
            isGitTextGenerationModelDirty ? (
              <SettingResetButton
                label={t("settings:gitWritingModel")}
                onClick={() => {
                  const provider = defaults.textGenerationProvider ?? "codex";
                  const model = defaults.textGenerationModel ?? DEFAULT_GIT_TEXT_GENERATION_MODEL;
                  const narrowed = narrowTaskModelChoice({
                    provider,
                    model,
                    path: "text-generation",
                    effort: settings.textGenerationEffort,
                    speed: settings.textGenerationSpeed,
                    capabilities: gitWritingCapabilitiesFor(
                      provider,
                      defaults.textGenerationProviderInstanceId ?? provider,
                      model,
                    ),
                  });
                  updateSettings({
                    textGenerationProvider: defaults.textGenerationProvider,
                    textGenerationProviderInstanceId: defaults.textGenerationProviderInstanceId,
                    textGenerationModel: defaults.textGenerationModel,
                    textGenerationEffort: narrowed.effort,
                    textGenerationSpeed: narrowed.speed,
                  });
                }}
              />
            ) : null
          }
          control={
            <SettingsSelectControl
              value={currentGitTextGenerationValue}
              onValueChange={(value) => {
                if (!value) return;
                const [instanceId, provider, ...modelParts] = value.split(":");
                const model = modelParts.join(":");
                if (!instanceId || !provider || !model) return;
                const narrowed = narrowTaskModelChoice({
                  provider: provider as ProviderKind,
                  model,
                  path: "text-generation",
                  effort: settings.textGenerationEffort,
                  speed: settings.textGenerationSpeed,
                  capabilities: gitWritingCapabilitiesFor(
                    provider as ProviderKind,
                    instanceId,
                    model,
                  ),
                });
                updateSettings({
                  textGenerationProvider: provider as ProviderKind,
                  textGenerationProviderInstanceId: instanceId,
                  textGenerationModel: model,
                  textGenerationEffort: narrowed.effort,
                  textGenerationSpeed: narrowed.speed,
                });
              }}
              ariaLabel={t("settings:gitTextGenerationModel")}
              triggerClassName="w-full sm:w-52"
              valueContent={selectedGitTextGenerationModelLabel}
            >
              {gitTextGenerationPickerOptions.map(({ instance, key, option, value }) => (
                <SelectItem key={key} value={value}>
                  {instance.label} / {option.name}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        />
        <SettingsRow
          id="setting-git-writing-effort"
          title="lattice:gitWritingEffortAndSpeed"
          description={taskModelOptionHints(
            currentGitTextGenerationProvider,
            currentGitTextGenerationModel,
            "text-generation",
            gitWritingCapabilities,
          )}
          resetAction={
            settings.textGenerationEffort || settings.textGenerationSpeed ? (
              <SettingResetButton
                label={t("lattice:gitWriting")}
                onClick={() =>
                  updateSettings({
                    textGenerationEffort: undefined,
                    textGenerationSpeed: undefined,
                  })
                }
              />
            ) : null
          }
          control={
            <TaskModelOptionSelects
              label={t("lattice:gitWriting")}
              choice={{
                provider: currentGitTextGenerationProvider,
                model: currentGitTextGenerationModel,
                path: "text-generation",
                effort: settings.textGenerationEffort,
                speed: settings.textGenerationSpeed,
                capabilities: gitWritingCapabilities,
              }}
              onChange={({ effort, speed }) =>
                updateSettings({
                  textGenerationEffort: effort,
                  textGenerationSpeed: speed,
                })
              }
            />
          }
        />
        <SettingsRow
          title={t("lattice:proofreadingModel")}
          description={t("lattice:usedByLatticeToProofreadASelection")}
          resetAction={
            proofreadOverrideValue ? (
              <SettingResetButton
                label={t("lattice:proofreadingModelResetLabel")}
                onClick={() =>
                  updateSettings({
                    proofreadProvider: undefined,
                    proofreadProviderInstanceId: undefined,
                    proofreadModel: undefined,
                  })
                }
              />
            ) : null
          }
          control={
            <SettingsSelectControl
              value={proofreadOverrideValue ?? PROOFREAD_INHERIT_VALUE}
              onValueChange={(value) => {
                if (!value) return;
                if (value === PROOFREAD_INHERIT_VALUE) {
                  updateSettings({
                    proofreadProvider: undefined,
                    proofreadProviderInstanceId: undefined,
                    proofreadModel: undefined,
                  });
                  return;
                }
                const [instanceId, provider, ...modelParts] = value.split(":");
                const model = modelParts.join(":");
                if (!instanceId || !provider || !model) return;
                const narrowed = narrowTaskModelChoice({
                  provider: provider as ProviderKind,
                  model,
                  path: "text-generation",
                  effort: settings.proofreadEffort,
                  speed: settings.proofreadSpeed,
                  capabilities: gitWritingCapabilitiesFor(
                    provider as ProviderKind,
                    instanceId,
                    model,
                  ),
                });
                updateSettings({
                  proofreadProvider: provider as ProviderKind,
                  proofreadProviderInstanceId: instanceId,
                  proofreadModel: model,
                  proofreadEffort: narrowed.effort,
                  proofreadSpeed: narrowed.speed,
                });
              }}
              ariaLabel={t("lattice:proofreadingModel")}
              triggerClassName="w-full sm:w-52"
              valueContent={selectedProofreadModelLabel}
            >
              <SelectItem value={PROOFREAD_INHERIT_VALUE}>{inheritedProofreadLabel}</SelectItem>
              {gitTextGenerationPickerOptions.map(({ instance, key, option, value }) => (
                <SelectItem key={key} value={value}>
                  {instance.label} / {option.name}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        />
        <SettingsRow
          id="setting-proofreading-effort"
          title="lattice:proofreadingEffortAndSpeed"
          description={
            proofreadOverrideValue
              ? taskModelOptionHints(
                  settings.proofreadProvider ?? "codex",
                  settings.proofreadModel ?? currentGitTextGenerationModel,
                  "text-generation",
                  proofreadCapabilities,
                )
              : t("lattice:proofreadingFollowsTheGitWritingModelEffortAndSpeed")
          }
          resetAction={
            proofreadOverrideValue && (settings.proofreadEffort || settings.proofreadSpeed) ? (
              <SettingResetButton
                label={t("lattice:proofreading")}
                onClick={() =>
                  updateSettings({ proofreadEffort: undefined, proofreadSpeed: undefined })
                }
              />
            ) : null
          }
          control={
            <TaskModelOptionSelects
              label={t("lattice:proofreading")}
              choice={{
                provider: settings.proofreadProvider ?? currentGitTextGenerationProvider,
                model: settings.proofreadModel ?? currentGitTextGenerationModel,
                path: "text-generation",
                // Inheriting shows the Git writing effort and speed, which is
                // what the task then runs on.
                effort: proofreadOverrideValue
                  ? settings.proofreadEffort
                  : settings.textGenerationEffort,
                speed: proofreadOverrideValue
                  ? settings.proofreadSpeed
                  : settings.textGenerationSpeed,
                capabilities: proofreadCapabilities,
              }}
              disabled={!proofreadOverrideValue}
              onChange={({ effort, speed }) =>
                updateSettings({ proofreadEffort: effort, proofreadSpeed: speed })
              }
            />
          }
        />
        <SettingsRow
          title={t("lattice:synonymsModel")}
          description={t("lattice:usedByLatticeToSuggestSynonyms")}
          resetAction={
            synonymsOverrideValue ? (
              <SettingResetButton
                label={t("lattice:synonymsModelResetLabel")}
                onClick={() =>
                  updateSettings({
                    synonymsProvider: undefined,
                    synonymsProviderInstanceId: undefined,
                    synonymsModel: undefined,
                  })
                }
              />
            ) : null
          }
          control={
            <SettingsSelectControl
              value={synonymsOverrideValue ?? SYNONYMS_AUTOMATIC_VALUE}
              onValueChange={(value) => {
                if (!value) return;
                const [instanceId, provider, ...modelParts] = value.split(":");
                const model = modelParts.join(":");
                updateSettings(
                  instanceId && provider && model
                    ? {
                        synonymsProvider: provider as ProviderKind,
                        synonymsProviderInstanceId: instanceId,
                        synonymsModel: model,
                      }
                    : {
                        synonymsProvider: undefined,
                        synonymsProviderInstanceId: undefined,
                        synonymsModel: undefined,
                      },
                );
              }}
              ariaLabel={t("lattice:synonymsModel")}
              triggerClassName="w-full sm:w-52"
              valueContent={selectedSynonymsModelLabel}
            >
              <SelectItem value={SYNONYMS_AUTOMATIC_VALUE}>{t("settings:automatic")}</SelectItem>
              {gitTextGenerationPickerOptions.map(({ instance, key, option, value }) => (
                <SelectItem key={key} value={value}>
                  {instance.label} / {option.name}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        />
        <SettingsRow
          title={t("lattice:compileRepairModel")}
          description={t("lattice:usedByLatticeToRepairOneCompile")}
          resetAction={
            settings.compileRepairProvider !== defaults.compileRepairProvider ||
            settings.compileRepairModel !== defaults.compileRepairModel ? (
              <SettingResetButton
                label={t("lattice:compileRepairModelResetLabel")}
                onClick={() => {
                  const provider = defaults.compileRepairProvider ?? "codex";
                  const model = defaults.compileRepairModel ?? DEFAULT_GIT_TEXT_GENERATION_MODEL;
                  const narrowed = narrowTaskModelChoice({
                    provider,
                    model,
                    path: "agent-turn",
                    effort: settings.compileRepairEffort,
                    speed: settings.compileRepairSpeed,
                    capabilities: compileRepairCapabilitiesFor(provider, model),
                  });
                  updateSettings({
                    compileRepairProvider: defaults.compileRepairProvider,
                    compileRepairModel: defaults.compileRepairModel,
                    compileRepairEffort: narrowed.effort,
                    compileRepairSpeed: narrowed.speed,
                  });
                }}
              />
            ) : null
          }
          control={
            <SettingsSelectControl
              value={`${currentCompileRepairProvider}:${currentCompileRepairModel}`}
              onValueChange={(value) => {
                if (!value) return;
                const separatorIndex = value.indexOf(":");
                const provider = value.slice(0, separatorIndex) as ProviderKind;
                const model = value.slice(separatorIndex + 1);
                if (!provider || !model) return;
                const narrowed = narrowTaskModelChoice({
                  provider,
                  model,
                  path: "agent-turn",
                  effort: settings.compileRepairEffort,
                  speed: settings.compileRepairSpeed,
                  capabilities: compileRepairCapabilitiesFor(provider, model),
                });
                updateSettings({
                  compileRepairProvider: provider,
                  compileRepairModel: model,
                  compileRepairEffort: narrowed.effort,
                  compileRepairSpeed: narrowed.speed,
                });
              }}
              ariaLabel={t("lattice:compileRepairModel")}
              triggerClassName="w-full sm:w-52"
              valueContent={
                compileRepairModelOptions.find(
                  (option) =>
                    option.provider === currentCompileRepairProvider &&
                    option.slug === currentCompileRepairModel,
                )?.name ?? currentCompileRepairModel
              }
            >
              {compileRepairModelOptions.map((option) => (
                <SelectItem
                  key={`${option.provider}:${option.slug}`}
                  value={`${option.provider}:${option.slug}`}
                >
                  {PROVIDER_DISPLAY_NAMES[option.provider]} / {option.name}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        />
        <SettingsRow
          id="setting-compile-repair-effort"
          title="lattice:compileRepairEffortAndSpeed"
          description={taskModelOptionHints(
            currentCompileRepairProvider,
            currentCompileRepairModel,
            "agent-turn",
            compileRepairCapabilities,
          )}
          resetAction={
            settings.compileRepairEffort || settings.compileRepairSpeed ? (
              <SettingResetButton
                label={t("lattice:compileRepair")}
                onClick={() =>
                  updateSettings({
                    compileRepairEffort: undefined,
                    compileRepairSpeed: undefined,
                  })
                }
              />
            ) : null
          }
          control={
            <TaskModelOptionSelects
              label={t("lattice:compileRepair")}
              choice={{
                provider: currentCompileRepairProvider,
                model: currentCompileRepairModel,
                path: "agent-turn",
                effort: settings.compileRepairEffort,
                speed: settings.compileRepairSpeed,
                capabilities: compileRepairCapabilities,
              }}
              onChange={({ effort, speed }) =>
                updateSettings({
                  compileRepairEffort: effort,
                  compileRepairSpeed: speed,
                })
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="settings:changed_customModels">
        <SettingsRow
          id="setting-saved-model-slugs"
          title={t("lattice:addModelsManually")}
          description={t("lattice:ifAModelDoesNotAppearAutomatically")}
          resetAction={
            savedCustomModelRows.length > 0 ? (
              <SettingResetButton label={t("settings:customModels")} onClick={resetCustomModels} />
            ) : null
          }
        >
          <div className="mt-4">
            {selectedCustomModelProviderSettings ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Select
                  value={activeCustomModelProvider}
                  onValueChange={(value) => {
                    if (isCustomModelEditorProvider(value)) {
                      setSelectedCustomModelProvider(value);
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full sm:w-40"
                    aria-label={t("settings:customModelProvider")}
                  >
                    <SelectValue>{selectedCustomModelProviderSettings.title}</SelectValue>
                  </SelectTrigger>
                  <SettingsSelectPopup align="start">
                    {enabledCustomModelProviderSettings.map((config) => (
                      <SelectItem key={config.provider} value={config.provider}>
                        {config.title}
                      </SelectItem>
                    ))}
                  </SettingsSelectPopup>
                </Select>
                <Input
                  id="custom-model-slug"
                  aria-labelledby="setting-saved-model-slugs-title"
                  size="sm"
                  variant="soft"
                  value={selectedCustomModelInput}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCustomModelInputByProvider((existing) => ({
                      ...existing,
                      [activeCustomModelProvider]: value,
                    }));
                    if (selectedCustomModelError) {
                      setCustomModelErrorByProvider((existing) => ({
                        ...existing,
                        [activeCustomModelProvider]: null,
                      }));
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    addCustomModel(activeCustomModelProvider);
                  }}
                  placeholder={selectedCustomModelProviderSettings.example}
                  spellCheck={false}
                />
                <Button
                  className="shrink-0"
                  variant="outline"
                  onClick={() => addCustomModel(activeCustomModelProvider)}
                >
                  <PlusIcon className="size-3.5" />
                  {t("workspace:models_add")}
                </Button>
              </div>
            ) : (
              <p className="text-ui text-muted-foreground">
                {t("settings:enableAProviderInSettingsProvidersToAddCustom")}
              </p>
            )}

            {selectedCustomModelError ? (
              <p className="mt-2 text-ui leading-snug text-destructive">
                {t(selectedCustomModelError, { limit: MAX_CUSTOM_MODEL_LENGTH })}
              </p>
            ) : null}

            {savedCustomModelRows.length > 0 ? (
              <div className={cn("mt-3", SETTINGS_INSET_LIST_CLASS_NAME)}>
                {visibleCustomModelRows.map((row) => renderCustomModelRow(row, true))}
                {overflowCustomModelRows.length > 0 ? (
                  <>
                    <DisclosureRegion open={showAllCustomModels}>
                      <div>
                        {overflowCustomModelRows.map((row) => renderCustomModelRow(row, false))}
                      </div>
                    </DisclosureRegion>
                    <button
                      type="button"
                      className="mt-2 text-ui leading-snug text-muted-foreground transition-colors hover:text-foreground"
                      aria-expanded={showAllCustomModels}
                      onClick={() => setShowAllCustomModels((value) => !value)}
                    >
                      {showAllCustomModels
                        ? t("workspace:timeline_showLess")
                        : t("settings:showMore", { value0: overflowCustomModelRows.length })}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}
