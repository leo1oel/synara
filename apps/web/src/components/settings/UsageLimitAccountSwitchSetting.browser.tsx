import "../../index.css";

import { DEFAULT_SERVER_SETTINGS_VIEW } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { serverQueryKeys } from "~/lib/serverReactQuery";

const harness = vi.hoisted(() => ({ supported: true, update: vi.fn() }));
vi.mock("~/nativeApi", async (importOriginal) => {
  const api = { server: { updateSettings: harness.update } };
  return {
    ...(await importOriginal<typeof import("~/nativeApi")>()),
    readNativeApi: () => api,
    ensureNativeApi: () => api,
    readNativeApiServerCapability: () => harness.supported,
    onNativeApiServerCapabilitiesChange: () => () => undefined,
  };
});

import { UsageLimitAccountSwitchSetting } from "./UsageLimitAccountSwitchSetting";

const clients: QueryClient[] = [];
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);
  return render(
    <QueryClientProvider client={client}>
      <UsageLimitAccountSwitchSetting />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  harness.supported = true;
  harness.update.mockReset();
});
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  document.body.innerHTML = "";
});

// Intent: LATT-744's approved plan - automatic account switching is a server setting that starts off.
describe("usage-limit account switching setting", () => {
  it("starts off, says it uses the other account's allowance, and persists the choice", async () => {
    harness.update.mockImplementation(async (patch) => ({
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      ...patch,
    }));
    await mount();
    const toggle = page.getByRole("switch", { name: "Switch account when a usage limit is hit" });
    expect(toggle.element().getAttribute("aria-checked")).toBe("false");
    await expect
      .element(page.getByText("uses the other account's allowance", { exact: false }))
      .toBeVisible();
    await toggle.click();
    await vi.waitFor(() => expect(toggle.element().getAttribute("aria-checked")).toBe("true"));
    expect(harness.update).toHaveBeenCalledExactlyOnceWith({ autoSwitchAccountOnUsageLimit: true });
  });

  it("is hidden on hosts without the capability", async () => {
    harness.supported = false;
    await mount();
    await expect
      .element(page.getByRole("switch", { name: "Switch account when a usage limit is hit" }))
      .not.toBeInTheDocument();
  });
});
