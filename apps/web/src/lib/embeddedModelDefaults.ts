import {
  DEFAULT_MODEL_BY_PROVIDER,
  type ModelSelection,
  type ProviderKind,
  type ServerProviderStatus,
} from "@synara/contracts";
import { getDefaultModelForClaudeCliVersion } from "@synara/shared/model";

import { makeModelSelection } from "../composerDraftModels";
import { isProviderKind } from "../providerOrdering";
import type { SidebarThreadSummary } from "../types";
import {
  findFirstUsableDefaultProvider,
  findProviderStatus,
  isProviderUsable,
} from "./providerAvailability";

/**
 * Older project creation persisted the static Codex fallback as though the user
 * had selected it. In Lattice embeds that value is only bootstrap data; explicit
 * composer choices live in the sticky draft state and must continue to win.
 */
export function resolveEmbeddedProjectModelPreference(input: {
  embedded: boolean;
  selection: ModelSelection | null | undefined;
}): ModelSelection | null {
  const selection = input.selection ?? null;
  if (
    !input.embedded ||
    selection?.provider !== "codex" ||
    (selection.model !== "gpt-5.5" && selection.model !== DEFAULT_MODEL_BY_PROVIDER.codex) ||
    selection.options !== undefined
  ) {
    return selection;
  }
  return null;
}

// A new chat inherits the last reasoning level without carrying thread-scoped
// controls such as context windows, agent variants, or Fast Mode with it.
function keepReasoningEffort(selection: ModelSelection): ModelSelection {
  switch (selection.provider) {
    case "codex":
    case "cursor":
    case "devin":
    case "antigravity":
    case "grok":
    case "droid":
      return makeModelSelection(
        selection.provider,
        selection.model,
        selection.options?.reasoningEffort
          ? { reasoningEffort: selection.options.reasoningEffort }
          : undefined,
      );
    case "claudeAgent":
      return makeModelSelection(
        selection.provider,
        selection.model,
        selection.options?.effort ? { effort: selection.options.effort } : undefined,
        selection.supportsAutoMode,
      );
    case "pi":
    case "omp":
      return makeModelSelection(
        selection.provider,
        selection.model,
        selection.options?.thinkingLevel
          ? { thinkingLevel: selection.options.thinkingLevel }
          : undefined,
      );
    case "opencode":
      return makeModelSelection(
        selection.provider,
        selection.model,
        selection.options?.variant ? { variant: selection.options.variant } : undefined,
      );
  }
}

export function resolveComposerDefaultModelSelection(input: {
  embedded: boolean;
  projectSelection: ModelSelection | null | undefined;
  threadSummaries: ReadonlyArray<
    Pick<
      SidebarThreadSummary,
      "latestUserMessageAt" | "modelSelection" | "parentThreadId" | "sidechatSourceThreadId"
    >
  >;
}): ModelSelection | null {
  const projectSelection = resolveEmbeddedProjectModelPreference({
    embedded: input.embedded,
    selection: input.projectSelection,
  });
  if (projectSelection) {
    return projectSelection;
  }

  let latestSelection: ModelSelection | null = null;
  let latestMessageAt = Number.NEGATIVE_INFINITY;
  for (const thread of input.threadSummaries) {
    if (thread.parentThreadId || thread.sidechatSourceThreadId || !thread.latestUserMessageAt) {
      continue;
    }
    const messageAt = Date.parse(thread.latestUserMessageAt);
    if (!Number.isFinite(messageAt) || messageAt <= latestMessageAt) {
      continue;
    }
    latestMessageAt = messageAt;
    latestSelection = thread.modelSelection;
  }

  if (!latestSelection) {
    return null;
  }
  return keepReasoningEffort(latestSelection);
}

/**
 * Lattice starts a new embedded chat with the last model the user actually used.
 * A legacy project bootstrap default is ignored by the resolver above; if there
 * is no chat history yet, start on Claude's default model, the Claude Code
 * harness Lattice users compare the panel with (stepped down to one the installed
 * Claude Code can run, when its status names an older version). Once provider health
 * is authoritative, fall back to the first visible authenticated provider so a
 * stale Codex default cannot strand the new draft on an unusable subscription.
 */
export function resolveEmbeddedNewThreadModelSelection(input: {
  projectSelection: ModelSelection | null | undefined;
  threadSummaries: ReadonlyArray<
    Pick<
      SidebarThreadSummary,
      "latestUserMessageAt" | "modelSelection" | "parentThreadId" | "sidechatSourceThreadId"
    >
  >;
  providerStatuses: readonly ServerProviderStatus[];
  providerStatusesReconciled: boolean;
  providerOrder: readonly ProviderKind[];
  hiddenProviders: readonly ProviderKind[];
}): ModelSelection {
  const runnableDefaultModel = (provider: ProviderKind) =>
    getDefaultModelForClaudeCliVersion(
      provider,
      provider === "claudeAgent"
        ? findProviderStatus(input.providerStatuses, provider)?.version
        : undefined,
    );
  const preferredSelection =
    resolveComposerDefaultModelSelection({
      embedded: true,
      projectSelection: input.projectSelection,
      threadSummaries: input.threadSummaries,
    }) ??
    makeModelSelection(
      "claudeAgent",
      runnableDefaultModel("claudeAgent") ?? DEFAULT_MODEL_BY_PROVIDER.claudeAgent,
    );

  if (
    !input.providerStatusesReconciled ||
    isProviderUsable(findProviderStatus(input.providerStatuses, preferredSelection.provider))
  ) {
    return preferredSelection;
  }

  const hiddenProviders = new Set(input.hiddenProviders);
  // A status names its driver as an open slug since #1165; only known providers can
  // be offered as a fallback.
  const statusProviders = input.providerStatuses
    .map((status) => status.provider)
    .filter(isProviderKind);
  const orderedProviders = [...new Set([...input.providerOrder, ...statusProviders])];
  const visibleProviders = orderedProviders.filter((provider) => !hiddenProviders.has(provider));
  const fallbackProvider =
    findFirstUsableDefaultProvider(input.providerStatuses, visibleProviders) ??
    findFirstUsableDefaultProvider(input.providerStatuses, orderedProviders);
  const fallbackModel = fallbackProvider ? runnableDefaultModel(fallbackProvider) : null;
  return fallbackProvider && fallbackModel
    ? makeModelSelection(fallbackProvider, fallbackModel)
    : preferredSelection;
}
