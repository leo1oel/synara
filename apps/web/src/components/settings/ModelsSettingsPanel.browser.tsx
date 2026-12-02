import "../../index.css";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: { cwd: "/tmp" } }),
}));
// What the Codex instance's model/list returned; empty until a test loads it.
const codexCatalog = vi.hoisted(() => ({ models: [] as unknown[] }));
// The panel reads the instance-keyed catalog for Git writing and proofreading,
// and the provider-keyed catalog for Lattice's compile repair model.
vi.mock("~/hooks/useProviderModelCatalog", () => ({
  useProviderModelCatalog: () => ({
    modelOptionsByProviderInstance: {
      codex: [
        { slug: "gpt-5.4", name: "GPT-5.4" },
        { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
        { slug: "gpt-6.2-sol", name: "GPT-6.2-Sol" },
        { slug: "gpt-6.2-astra", name: "GPT-6.2-Astra" },
      ],
    },
    runtimeModelsByProviderInstance: { codex: codexCatalog.models },
    modelOptionsByProvider: {
      codex: [{ slug: "discovered-model", name: "Discovered model" }],
      claudeAgent: [],
      cursor: [],
      devin: [],
      antigravity: [],
      grok: [],
      droid: [],
      opencode: [],
      pi: [],
      omp: [],
    },
  }),
}));

import { PROVIDER_DISPLAY_NAMES } from "@synara/contracts";

import { AppSettingsSchema, type AppSettings } from "~/appSettings";
import { t, setLanguagePreference } from "~/i18n";
import { ModelsSettingsPanel } from "./ModelsSettingsPanel";

const defaults = AppSettingsSchema.makeUnsafe({});

function Harness() {
  const [settings, setSettings] = useState(defaults);
  return (
    <>
      <div className="p-4">
        <ModelsSettingsPanel
          settings={settings}
          defaults={defaults}
          updateSettings={(patch: Partial<AppSettings>) =>
            setSettings((current) => ({ ...current, ...patch }))
          }
          resetEpoch={0}
          active
        />
      </div>
    </>
  );
}

afterEach(() => {
  cleanup();
  codexCatalog.models = [];
});

it("switches descriptions, saves custom text, preserves it across styles, and resets the row", async () => {
  await page.viewport(1280, 800);
  setLanguagePreference("en");
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Source control writing style" });
  expect(document.body.textContent).toContain(
    "In each project, matches recent change descriptions and change request titles.",
  );
  await picker.click();
  await page.getByRole("option", { name: "Conventional Commits", exact: true }).click();
  expect(document.body.textContent).toContain(
    "Use Conventional Commit prefixes and keep change request text concise.",
  );
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Custom source control writing instructions" });
  await field.fill("Use concise titles.\nUse short bullets.");
  await picker.click();
  await page.getByRole("option", { name: "Repository conventions", exact: true }).click();
  expect(document.querySelector("textarea")?.closest("[inert]")).not.toBeNull();
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  expect((field.element() as HTMLTextAreaElement).value).toBe(
    "Use concise titles.\nUse short bullets.",
  );
  await page.getByRole("button", { name: "Reset source control writing style to default" }).click();
  expect(picker.element().textContent).toContain("Repository conventions");
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  expect((field.element() as HTMLTextAreaElement).value).toBe("");
});

it("supports keyboard selection and keeps the custom editor within a narrow viewport", async () => {
  await page.viewport(360, 800);
  setLanguagePreference("en");
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Source control writing style" });
  (picker.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const selectedOption = page.getByRole("option", { name: "Repository conventions", exact: true });
  await expect.element(selectedOption).toHaveFocus();
  await userEvent.keyboard("{End}");
  const customOption = page.getByRole("option", { name: "Custom instructions", exact: true });
  await expect.element(customOption).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const field = page.getByRole("textbox", { name: "Custom source control writing instructions" });
  await expect.element(field).toBeVisible();
  await field.fill("Keep titles concise.");
  await userEvent.tab();
  const row = picker.element().closest('[data-slot="settings-row"]')!;
  expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(360);
  expect(field.element().getBoundingClientRect().right).toBeLessThanOrEqual(360);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
});

it("selects discovered, custom and transient repair models independently and resets the row", async () => {
  await page.viewport(900, 800);
  setLanguagePreference("en");
  const settings = {
    ...defaults,
    compileRepairProvider: "codex" as const,
    compileRepairModel: "transient-model",
    customCodexModels: ["custom-model"],
  };
  const updateSettings = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const host = document.createElement("div");
  host.className = "app-settings-surface p-6";
  document.body.append(host);
  const mounted = await render(
    <>
      <QueryClientProvider client={client}>
        <ModelsSettingsPanel
          active
          resetEpoch={0}
          settings={settings}
          defaults={defaults}
          updateSettings={updateSettings}
        />
      </QueryClientProvider>
    </>,
    { container: host },
  );
  try {
    expect(host.textContent).toContain("Compile repair model");
    const picker = page.getByRole("combobox", { name: "Compile repair model", exact: true });
    expect(picker.element()).toBeDefined();
    await picker.click();
    await expect.element(page.getByRole("option", { name: /Transient Model/ })).toBeVisible();
    await expect.element(page.getByRole("option", { name: /Custom Model/ })).toBeInTheDocument();
    await page.getByRole("option", { name: /Discovered model/ }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      compileRepairProvider: "codex",
      compileRepairModel: "discovered-model",
      compileRepairEffort: undefined,
      compileRepairSpeed: undefined,
    });
    await page.getByRole("button", { name: "Reset compile repair model to default" }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      compileRepairProvider: defaults.compileRepairProvider,
      compileRepairModel: defaults.compileRepairModel,
      compileRepairEffort: undefined,
      compileRepairSpeed: undefined,
    });
    await page.screenshot();
  } finally {
    await mounted.unmount();
    client.clear();
    host.remove();
  }
});

it("inherits the Git writing model for proofreading until a model is chosen, then resets", async () => {
  await page.viewport(900, 800);
  setLanguagePreference("en");
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Proofreading model", exact: true });
  const inherited = "Same as Git writing (";
  expect(picker.element().textContent).toContain(inherited);
  expect(document.querySelector('[aria-label="Reset proofreading model to default"]')).toBeNull();

  await picker.click();
  await page.getByRole("option", { name: "Codex / GPT-5.4 Mini", exact: true }).click();
  expect(picker.element().textContent).toBe("Codex / GPT-5.4 Mini");

  await page.getByRole("button", { name: "Reset proofreading model to default" }).click();
  expect(picker.element().textContent).toContain(inherited);

  await picker.click();
  await page.getByRole("option", { name: "Codex / GPT-5.4", exact: true }).click();
  await picker.click();
  await page.getByRole("option", { name: new RegExp(`^${inherited.replace("(", "\\(")}`) }).click();
  expect(picker.element().textContent).toContain(inherited);
});

it("offers Antigravity's default model for proofreading while agy lists no models", async () => {
  await page.viewport(900, 800);
  setLanguagePreference("en");
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Proofreading model", exact: true });
  await picker.click();
  await page.getByRole("option", { name: "Antigravity / Gemini 3.5 Flash", exact: true }).click();
  expect(picker.element().textContent).toBe("Antigravity / Gemini 3.5 Flash");
});

it("saves each task's own effort and speed, and says what a model without one does", async () => {
  await page.viewport(900, 900);
  setLanguagePreference("en");
  const updateSettings = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const host = document.createElement("div");
  host.className = "app-settings-surface p-6";
  document.body.append(host);
  const mounted = await render(
    <QueryClientProvider client={client}>
      <ModelsSettingsPanel
        active
        resetEpoch={0}
        settings={defaults}
        defaults={defaults}
        updateSettings={updateSettings}
      />
    </QueryClientProvider>,
    { container: host },
  );
  try {
    // Codex offers effort levels and Fast: both selects are live.
    const effort = page.getByRole("combobox", {
      name: "Reasoning effort for Git writing",
    });
    expect(host.textContent).toContain(
      "At Default, the task uses the reasoning effort the model itself chooses.",
    );
    await effort.click();
    await page.getByRole("option", { name: "High", exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      textGenerationEffort: "high",
      textGenerationSpeed: undefined,
    });

    const speed = page.getByRole("combobox", { name: "Speed for Git writing" });
    await speed.click();
    await page.getByRole("option", { name: "Fast", exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      textGenerationEffort: undefined,
      textGenerationSpeed: "fast",
    });

    // Compile repair keeps its own, independently.
    const repairEffort = page.getByRole("combobox", {
      name: "Reasoning effort for Compile repair",
    });
    await repairEffort.click();
    await page.getByRole("option", { name: "Low", exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      compileRepairEffort: "low",
      compileRepairSpeed: undefined,
    });
  } finally {
    await mounted.unmount();
    client.clear();
    host.remove();
  }

  // Sonnet has no Fast speed and Haiku no effort level: each row explains that
  // the task falls back to the model's own value instead of offering it.
  const plain = document.createElement("div");
  plain.className = "app-settings-surface p-6";
  document.body.append(plain);
  const second = await render(
    <QueryClientProvider client={client}>
      <ModelsSettingsPanel
        active
        resetEpoch={0}
        settings={{
          ...defaults,
          textGenerationProvider: "claudeAgent",
          textGenerationProviderInstanceId: "claudeAgent",
          textGenerationModel: "claude-sonnet-4-6",
          compileRepairProvider: "claudeAgent",
          compileRepairModel: "claude-haiku-4-5",
        }}
        defaults={defaults}
        updateSettings={vi.fn()}
      />
    </QueryClientProvider>,
    { container: plain },
  );
  try {
    expect(plain.textContent).toContain(
      "This model has no Fast speed, so the task runs at its normal speed.",
    );
    expect(plain.textContent).toContain(
      "This model has no reasoning effort choice, so the task runs at its own default.",
    );
    const speed = page.getByRole("combobox", {
      name: "Speed for Compile repair",
    });
    expect((speed.element() as HTMLButtonElement).disabled).toBe(true);
  } finally {
    await second.unmount();
    client.clear();
    plain.remove();
  }
});

// Codex CLI 0.172's own catalog: Sol declares Extra High, Fast and Ultrafast,
// Astra Extra High and Fast only. Synara's static table knows neither model.
const SOL = {
  slug: "gpt-6.2-sol",
  name: "GPT-6.2-Sol",
  supportedReasoningEfforts: [
    { value: "low" },
    { value: "medium" },
    { value: "high" },
    { value: "xhigh" },
  ],
  defaultReasoningEffort: "low",
  supportsFastMode: true,
  supportsUltrafastMode: true,
};
const ASTRA = {
  slug: "gpt-6.2-astra",
  name: "GPT-6.2-Astra",
  supportedReasoningEfforts: [{ value: "low" }, { value: "high" }, { value: "xhigh" }],
  defaultReasoningEffort: "low",
  supportsFastMode: true,
};

async function renderTaskPanel(
  settings: AppSettings,
  updateSettings: (patch: Partial<AppSettings>) => void,
) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const host = document.createElement("div");
  host.className = "app-settings-surface p-6";
  document.body.append(host);
  const mounted = await render(
    <QueryClientProvider client={client}>
      <ModelsSettingsPanel
        active
        resetEpoch={0}
        settings={settings}
        defaults={defaults}
        updateSettings={updateSettings}
      />
    </QueryClientProvider>,
    { container: host },
  );
  return {
    host,
    dispose: async () => {
      await mounted.unmount();
      client.clear();
      host.remove();
    },
  };
}

it("offers a Codex model's own efforts and speeds from its instance catalog", async () => {
  await page.viewport(900, 900);
  setLanguagePreference("en");
  codexCatalog.models = [SOL, ASTRA];
  const updateSettings = vi.fn();
  const panel = await renderTaskPanel(
    {
      ...defaults,
      textGenerationProvider: "codex",
      textGenerationProviderInstanceId: "codex",
      textGenerationModel: "gpt-6.2-sol",
      compileRepairProvider: "codex",
      compileRepairModel: "gpt-6.2-sol",
    },
    updateSettings,
  );
  try {
    await page.getByRole("combobox", { name: "Reasoning effort for Git writing" }).click();
    await page.getByRole("option", { name: "Extra High", exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      textGenerationEffort: "xhigh",
      textGenerationSpeed: undefined,
    });
    await page.getByRole("combobox", { name: "Speed for Compile repair" }).click();
    await expect.element(page.getByRole("option", { name: "Fast", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "Ultrafast", exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith({
      compileRepairEffort: undefined,
      compileRepairSpeed: "ultrafast",
    });
  } finally {
    await panel.dispose();
  }
});

it("narrows a Codex task's speed to what the newly chosen model's catalog lists", async () => {
  await page.viewport(900, 900);
  setLanguagePreference("en");
  codexCatalog.models = [SOL, ASTRA];
  const updateSettings = vi.fn();
  const panel = await renderTaskPanel(
    {
      ...defaults,
      textGenerationProvider: "codex",
      textGenerationProviderInstanceId: "codex",
      textGenerationModel: "gpt-6.2-sol",
      textGenerationEffort: "xhigh",
      textGenerationSpeed: "ultrafast",
    },
    updateSettings,
  );
  try {
    await page.getByRole("combobox", { name: "Git text generation model" }).click();
    await page.getByRole("option", { name: "Codex / GPT-6.2-Astra", exact: true }).click();
    // Astra keeps Extra High but has no Ultrafast tier.
    expect(updateSettings).toHaveBeenLastCalledWith({
      textGenerationProvider: "codex",
      textGenerationProviderInstanceId: "codex",
      textGenerationModel: "gpt-6.2-astra",
      textGenerationEffort: "xhigh",
      textGenerationSpeed: undefined,
    });
  } finally {
    await panel.dispose();
  }
});

it("shows a saved Codex effort and speed while the catalog is still loading", async () => {
  await page.viewport(900, 900);
  setLanguagePreference("en");
  const updateSettings = vi.fn();
  const panel = await renderTaskPanel(
    {
      ...defaults,
      compileRepairProvider: "codex",
      compileRepairModel: "gpt-6.2-sol",
      compileRepairEffort: "xhigh",
      compileRepairSpeed: "ultrafast",
    },
    updateSettings,
  );
  try {
    const effort = page.getByRole("combobox", { name: "Reasoning effort for Compile repair" });
    const speed = page.getByRole("combobox", { name: "Speed for Compile repair" });
    expect(effort.element().textContent).toContain("Extra High");
    expect(speed.element().textContent).toContain("Ultrafast");
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    await panel.dispose();
  }
});

it("sets the provider new chats start on, and resets it, in Lattice's Providers page", async () => {
  await page.viewport(360, 800);
  setLanguagePreference("en");
  await render(<Harness />);
  const initial = PROVIDER_DISPLAY_NAMES[defaults.defaultProvider];
  const other =
    PROVIDER_DISPLAY_NAMES[defaults.defaultProvider === "codex" ? "claudeAgent" : "codex"];
  const picker = page.getByRole("combobox", { name: "Default provider" });
  expect(picker.element().textContent).toContain(initial);
  await picker.click();
  await page.getByRole("option", { name: other, exact: true }).click();
  expect(picker.element().textContent).toContain(other);
  const row = picker.element().closest('[data-slot="settings-row"]')!;
  expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(360);
  await page.getByRole("button", { name: "Reset default provider to default" }).click();
  expect(picker.element().textContent).toContain(initial);
});
