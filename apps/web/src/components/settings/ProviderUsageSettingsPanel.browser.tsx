import "../../index.css";

import {
  DEFAULT_SERVER_SETTINGS_VIEW,
  type ProviderKind,
  type ServerListProviderUsageInput,
  type ServerProviderUsageSnapshot,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const settings = vi.hoisted(() => ({
  codexHomePath: "",
  hiddenProviders: [] as ProviderKind[],
  railUsageProviders: ["codex"],
  railUsageInstanceIds: null as string[] | null,
  railUsageWindow: "both",
}));
vi.mock("~/appSettings", () => ({
  useAppSettings: () => ({ settings, updateSettings: vi.fn() }),
}));

import { serverQueryKeys, setProviderUsageQueryData } from "~/lib/serverReactQuery";

import { ProviderUsageSettingsPanel } from "./ProviderUsageSettingsPanel";

describe("ProviderUsageSettingsPanel Cursor Keychain retry", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Intent (lattice-writer/lattice#1515): clicking Cursor's Keychain retry button sends a
  // Cursor-only request with retryKeychainAccess=true and updates the card once granted.
  it("explains Keychain access and retries only Cursor when Retry Keychain access is clicked", async () => {
    const codex: ServerProviderUsageSnapshot = {
      provider: "codex",
      instanceId: "codex",
      updatedAt: "2026-12-09T18:00:00.000Z",
      limits: [],
      usageLines: [{ label: "Personal allowance", value: "7 credits" }],
      source: "test",
      status: "ok",
    };
    const cursorDenied: ServerProviderUsageSnapshot = {
      provider: "cursor",
      instanceId: "cursor",
      updatedAt: "2026-12-09T18:00:00.000Z",
      limits: [],
      usageLines: [],
      source: "cursor-dashboard",
      status: "needs-auth",
      keychainAccessDenied: true,
      detail:
        'Allow macOS Keychain access to "Cursor Safe Storage" to decrypt your local Cursor session token and read usage.',
    };
    const cursorRecovered: ServerProviderUsageSnapshot = {
      provider: "cursor",
      instanceId: "cursor",
      updatedAt: "2026-12-09T18:01:00.000Z",
      limits: [{ window: "Current", usedPercent: 25 }],
      usageLines: [],
      source: "cursor-dashboard",
      status: "ok",
      planName: "Pro",
    };

    const listProviderUsage = vi.fn(async (input: ServerListProviderUsageInput) => {
      if (input.provider === "cursor" && input.retryKeychainAccess === true) {
        return [cursorRecovered];
      }
      return [codex, cursorDenied];
    });
    vi.stubGlobal("nativeApi", { server: { listProviderUsage } });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, enabled: false } },
    });
    setProviderUsageQueryData(client, [codex, cursorDenied], []);
    client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);

    await render(
      <QueryClientProvider client={client}>
        <div className="w-[520px] p-4">
          <ProviderUsageSettingsPanel />
        </div>
      </QueryClientProvider>,
    );

    await expect.element(page.getByText(/Cursor Safe Storage/)).toBeVisible();
    const retryButton = page.getByRole("button", { name: "Retry Keychain access" });
    await expect.element(retryButton).toBeVisible();

    await userEvent.click(retryButton);

    await expect.element(page.getByText("Pro", { exact: true })).toBeVisible();
    await expect.element(retryButton).not.toBeInTheDocument();
    await expect.element(page.getByText("Personal allowance")).toBeVisible();
    expect(listProviderUsage).toHaveBeenCalledWith({
      provider: "cursor",
      forceRefresh: true,
      retryKeychainAccess: true,
    });
  });
});
