// Intent (lattice-writer/lattice#1899, part C): Lattice's history menu offers "Refresh from
// Antigravity", which adds the turns continued in the agy CLI and says how many it added.

import "../../index.css";

import { ThreadId } from "@synara/contracts";
import { page } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const api = vi.hoisted(() => ({
  refreshThreadFromProvider: vi.fn(),
}));
const toast = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => ({ orchestration: api }) }));
vi.mock("~/components/ui/toast", () => ({ toastManager: toast }));

import { Menu, MenuItem, MenuTrigger } from "../ui/menu";
import { ComposerPickerMenuPopup } from "./ComposerPickerMenuPopup";
import { RefreshFromProviderMenuItem } from "./RefreshFromProviderMenuItem";

const THREAD_ID = ThreadId.makeUnsafe("chat-agy");

function HistoryMenu(props: { turnRunning?: boolean }) {
  return (
    <Menu modal={false}>
      <MenuTrigger render={<button type="button">History</button>} />
      <ComposerPickerMenuPopup align="start" side="bottom">
        <MenuItem>Lattice chat</MenuItem>
        <RefreshFromProviderMenuItem
          threadId={THREAD_ID}
          turnRunning={props.turnRunning ?? false}
        />
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("refresh from Antigravity in the history menu", () => {
  it("adds the CLI turns to the active chat and says how many", async () => {
    api.refreshThreadFromProvider.mockResolvedValue({ status: "updated", addedMessageCount: 4 });
    await render(<HistoryMenu />);

    await page.getByRole("button", { name: "History" }).click();
    await expect.element(page.getByText("Add turns continued in the agy CLI.")).toBeVisible();
    await page.getByRole("menuitem", { name: /Refresh from Antigravity/ }).click();

    expect(api.refreshThreadFromProvider).toHaveBeenCalledWith({ threadId: THREAD_ID });
    await vi.waitFor(() =>
      expect(toast.add).toHaveBeenCalledWith({
        type: "success",
        title: "Added 4 messages from Antigravity",
      }),
    );
  });

  it("says when the chat already shows the whole conversation", async () => {
    api.refreshThreadFromProvider.mockResolvedValue({ status: "up-to-date", addedMessageCount: 0 });
    await render(<HistoryMenu />);

    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("menuitem", { name: /Refresh from Antigravity/ }).click();

    await vi.waitFor(() =>
      expect(toast.add).toHaveBeenCalledWith({
        type: "success",
        title: "Already up to date with Antigravity",
      }),
    );
  });

  it("shows why a refresh was refused", async () => {
    api.refreshThreadFromProvider.mockRejectedValue(
      new Error("This chat has no Antigravity conversation yet. Send a message first."),
    );
    await render(<HistoryMenu />);

    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("menuitem", { name: /Refresh from Antigravity/ }).click();

    await vi.waitFor(() =>
      expect(toast.add).toHaveBeenCalledWith({
        type: "error",
        title: "Could not refresh from Antigravity",
        description: "This chat has no Antigravity conversation yet. Send a message first.",
      }),
    );
  });

  it("is disabled, with the reason, while a turn runs", async () => {
    await render(<HistoryMenu turnRunning />);

    await page.getByRole("button", { name: "History" }).click();
    const item = page.getByRole("menuitem", { name: /Refresh from Antigravity/ });
    await expect.element(item).toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByText("Wait for the current turn to finish.")).toBeVisible();
  });
});
