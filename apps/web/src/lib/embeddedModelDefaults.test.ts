import { DEFAULT_MODEL_BY_PROVIDER, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  resolveComposerDefaultModelSelection,
  resolveEmbeddedNewThreadModelSelection,
  resolveEmbeddedProjectModelPreference,
} from "./embeddedModelDefaults";

describe("resolveEmbeddedProjectModelPreference", () => {
  it("treats the legacy embedded static Codex default as an implicit fallback", () => {
    expect(
      resolveEmbeddedProjectModelPreference({
        embedded: true,
        selection: { provider: "codex", model: "gpt-5.5" },
      }),
    ).toBeNull();
  });

  it("preserves an explicit embedded model and its traits", () => {
    const selection = {
      provider: "codex" as const,
      model: "gpt-5.6-sol",
      options: { reasoningEffort: "max", fastMode: true },
    };
    expect(resolveEmbeddedProjectModelPreference({ embedded: true, selection })).toBe(selection);
  });

  it("does not reinterpret standalone project defaults", () => {
    const selection = { provider: "codex" as const, model: "gpt-5.5" };
    expect(resolveEmbeddedProjectModelPreference({ embedded: false, selection })).toBe(selection);
  });
});

describe("resolveComposerDefaultModelSelection", () => {
  it("retains OMP thinking effort when inheriting a standalone chat model", () => {
    expect(
      resolveComposerDefaultModelSelection({
        embedded: false,
        projectSelection: null,
        threadSummaries: [
          {
            latestUserMessageAt: "2026-09-25T10:00:00.000Z",
            modelSelection: {
              provider: "omp",
              model: "anthropic/claude-opus-4-6",
              options: { thinkingLevel: "high" },
            },
          },
        ],
      }),
    ).toEqual({
      provider: "omp",
      model: "anthropic/claude-opus-4-6",
      options: { thinkingLevel: "high" },
    });
  });

  it("uses the model from the most recent chat when an embed only has the legacy default", () => {
    expect(
      resolveComposerDefaultModelSelection({
        embedded: true,
        projectSelection: { provider: "codex", model: "gpt-5.5" },
        threadSummaries: [
          {
            latestUserMessageAt: "2026-08-26T10:00:00.000Z",
            modelSelection: { provider: "codex", model: "gpt-5.4" },
          },
          {
            latestUserMessageAt: "2026-08-26T11:00:00.000Z",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-opus-4-6",
              supportsAutoMode: true,
              options: { effort: "max", autoCompactWindow: "1m" },
            },
          },
        ],
      }),
    ).toEqual({
      provider: "claudeAgent",
      model: "claude-opus-4-6",
      supportsAutoMode: true,
      options: { effort: "max" },
    });
  });

  it("keeps an explicit project model ahead of recent chat history", () => {
    const projectSelection = {
      provider: "codex" as const,
      model: "gpt-5.6-sol",
      options: { reasoningEffort: "max" },
    };

    expect(
      resolveComposerDefaultModelSelection({
        embedded: true,
        projectSelection,
        threadSummaries: [
          {
            latestUserMessageAt: "2026-08-26T11:00:00.000Z",
            modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
          },
        ],
      }),
    ).toBe(projectSelection);
  });

  it("does not inherit a newer subagent model over the latest ordinary chat", () => {
    expect(
      resolveComposerDefaultModelSelection({
        embedded: true,
        projectSelection: { provider: "codex", model: "gpt-5.5" },
        threadSummaries: [
          {
            latestUserMessageAt: "2026-08-26T10:00:00.000Z",
            modelSelection: { provider: "codex", model: "gpt-5.6-sol" },
          },
          {
            latestUserMessageAt: "2026-08-26T11:00:00.000Z",
            modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
            parentThreadId: ThreadId.makeUnsafe("parent-thread"),
          },
        ],
      }),
    ).toEqual({ provider: "codex", model: "gpt-5.6-sol" });
  });
});

describe("resolveEmbeddedNewThreadModelSelection", () => {
  const providerStatus = (
    provider: "codex" | "claudeAgent" | "cursor",
    overrides?: {
      available?: boolean;
      authStatus?: "authenticated" | "unauthenticated";
      version?: string;
    },
  ) => ({
    provider,
    ...(overrides?.version ? { version: overrides.version } : {}),
    instanceId: provider,
    driver: provider,
    status: overrides?.available === false ? ("warning" as const) : ("ready" as const),
    available: overrides?.available ?? true,
    authStatus: overrides?.authStatus ?? ("authenticated" as const),
    checkedAt: "2026-08-26T12:00:00.000Z",
  });

  it("starts on Claude's default model when there is no previous chat", () => {
    expect(
      resolveEmbeddedNewThreadModelSelection({
        projectSelection: { provider: "codex", model: "gpt-5.5" },
        threadSummaries: [],
        providerStatuses: [providerStatus("codex"), providerStatus("claudeAgent")],
        providerStatusesReconciled: true,
        providerOrder: ["codex", "claudeAgent"],
        hiddenProviders: [],
      }),
    ).toEqual({ provider: "claudeAgent", model: "claude-opus-5-6" });
  });

  it.each([
    ["2.1.354", "claude-opus-5-6"],
    ["2.1.353", "claude-sonnet-5-5"],
    ["2.1.284", "claude-sonnet-5-5"],
    ["2.1.283", "claude-sonnet-5"],
  ])("starts a first chat on Claude Code %s on %s", (version, model) => {
    expect(
      resolveEmbeddedNewThreadModelSelection({
        projectSelection: null,
        threadSummaries: [],
        providerStatuses: [providerStatus("claudeAgent", { version })],
        providerStatusesReconciled: true,
        providerOrder: ["claudeAgent"],
        hiddenProviders: [],
      }),
    ).toEqual({ provider: "claudeAgent", model });
  });

  it("keeps the model of the user's last chat, Codex included", () => {
    expect(
      resolveEmbeddedNewThreadModelSelection({
        projectSelection: null,
        threadSummaries: [
          {
            latestUserMessageAt: "2026-08-26T12:00:00.000Z",
            modelSelection: { provider: "codex", model: "gpt-5.6-sol" },
            parentThreadId: null,
            sidechatSourceThreadId: null,
          },
        ],
        providerStatuses: [providerStatus("codex"), providerStatus("claudeAgent")],
        providerStatusesReconciled: true,
        providerOrder: ["codex", "claudeAgent"],
        hiddenProviders: [],
      }),
    ).toMatchObject({ provider: "codex", model: "gpt-5.6-sol" });
  });

  it("falls back to a visible authenticated subscription when Claude is unavailable", () => {
    expect(
      resolveEmbeddedNewThreadModelSelection({
        projectSelection: { provider: "codex", model: "gpt-5.5" },
        threadSummaries: [],
        providerStatuses: [
          providerStatus("claudeAgent", { authStatus: "unauthenticated" }),
          providerStatus("codex"),
          providerStatus("cursor"),
        ],
        providerStatusesReconciled: true,
        providerOrder: ["cursor", "codex", "claudeAgent"],
        hiddenProviders: ["cursor"],
      }),
    ).toEqual({ provider: "codex", model: DEFAULT_MODEL_BY_PROVIDER.codex });
  });
});
