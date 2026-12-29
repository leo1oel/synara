import "../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { initializeEmbedMode } from "../embedMode";
import ChatMarkdown from "./ChatMarkdown";
import { ProviderRuntimeInstallPanel } from "./ProviderRuntimeInstall";
import { Checkbox } from "./ui/checkbox";
import { Menu, MenuCheckboxItem, MenuPopupBase, MenuTrigger } from "./ui/menu";
import { Slider } from "./ui/slider";
import { Switch } from "./ui/switch";

const standaloneUrl = window.location.href;

// The same query handshake Lattice puts on the iframe URL, so the app applies its own theme.
function enterLatticeEmbed(theme: "light" | "dark") {
  const url = new URL(standaloneUrl);
  url.searchParams.set("embed", "1");
  url.searchParams.set("theme", theme);
  url.searchParams.set("workspaceRoot", "/tmp/research-writer");
  window.history.replaceState(null, "", url);
  initializeEmbedMode();
}

function resolveColor(color: string) {
  const probe = document.body.appendChild(document.createElement("span"));
  probe.style.color = color;
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved;
}

const one = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  expect(element, selector).not.toBeNull();
  return element!;
};

describe("control colors in the Lattice embed", () => {
  afterEach(() => {
    window.history.replaceState(null, "", standaloneUrl);
  });

  // Intent: in the Lattice embed, light and dark, checked and filled controls take Lattice's
  // primary color instead of near-black, and nothing is pure white; standalone is unchanged.
  it.each(["light", "dark"] as const)(
    "paints checked and filled controls with Lattice's primary color (%s)",
    async (theme) => {
      enterLatticeEmbed(theme);
      await render(
        <QueryClientProvider client={new QueryClient()}>
          <Checkbox defaultChecked aria-label="Plain" />
          <Switch defaultChecked aria-label="Switch" />
          <Slider aria-label="Slider" min={0} max={10} value={5} onValueChange={() => {}} />
          <ChatMarkdown
            text="- [x] Done"
            cwd={undefined}
            isStreaming={false}
            onTaskToggle={() => {}}
          />
          <ProviderRuntimeInstallPanel
            status={{
              driver: "opencode",
              instanceId: "opencode",
              provider: "opencode",
              status: "warning",
              available: false,
              authStatus: "unknown",
              checkedAt: "2026-01-01T00:00:00.000Z",
              runtimeInstall: { status: "installing", completedPackages: 6, totalPackages: 10 },
            }}
          />
          <Menu open>
            <MenuTrigger>Menu</MenuTrigger>
            <MenuPopupBase>
              <MenuCheckboxItem variant="checkbox" checked>
                Auto-fix CI
              </MenuCheckboxItem>
            </MenuPopupBase>
          </Menu>
        </QueryClientProvider>,
      );
      await expect.element(page.getByRole("menuitemcheckbox")).toBeVisible();
      await expect.element(page.getByRole("progressbar")).toBeVisible();

      const primary = resolveColor("var(--lattice-primary-fill)");
      const contrast = resolveColor("var(--lattice-primary-contrast)");
      const background = (selector: string) => () =>
        getComputedStyle(one(selector)).backgroundColor;
      const changed = [
        '[aria-label="Plain"] [data-slot="checkbox-indicator"]',
        '[data-slot="menu-checkbox-item"] [data-checked]:not([data-slot])',
        '[role="progressbar"] > div',
      ];
      for (const selector of [
        ...changed,
        '[data-slot="switch"]',
        '[data-slot="slider-indicator"]',
      ]) {
        await expect.poll(background(selector), { message: selector }).toBe(primary);
      }
      const taskBox = () => getComputedStyle(one(".chat-markdown-task-checkbox")).accentColor;
      await expect.poll(taskBox).toBe(primary);

      const checkMark = one(changed[0]!);
      expect(getComputedStyle(checkMark).color).toBe(contrast);
      expect(contrast).not.toBe("rgb(255, 255, 255)");
      const thumb = '[data-slot="slider-thumb"] > span';
      expect(background(thumb)()).toBe("rgb(250, 250, 250)");

      document.documentElement.removeAttribute("data-synara-embed");
      for (const selector of changed) {
        await expect.poll(background(selector), { message: selector }).not.toBe(primary);
      }
      await expect.poll(taskBox).not.toBe(primary);
      await expect.poll(background(thumb)).toBe("rgb(255, 255, 255)");
    },
  );
});
