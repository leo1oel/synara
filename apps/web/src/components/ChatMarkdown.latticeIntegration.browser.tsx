import "../index.css";

import { render } from "vitest-browser-react";
import { afterEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  openExternalLink: vi.fn(),
  resolvedTheme: "light" as "light" | "dark",
}));
vi.mock("../lib/linkChips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/linkChips")>()),
  openExternalLink: host.openExternalLink,
}));
vi.mock("../hooks/useTheme", () => ({
  useTheme: () => ({ resolvedTheme: host.resolvedTheme }),
}));
// Links go to the host only in an embed session (readEmbedMode, since bcf96ff69), not on
// the attribute alone; the session follows the attribute this test sets.
vi.mock("../embedMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../embedMode")>()),
  readEmbedMode: (): import("../embedMode").EmbedModeConfig | null =>
    document.documentElement.dataset.synaraEmbed === "true"
      ? {
          workspaceRoot: "/workspace",
          theme: host.resolvedTheme,
          surface: "chrome",
          hostOrigin: null,
          locale: "en",
        }
      : null,
}));

import { applyEmbedTheme, type EmbedModeConfig } from "../embedMode";
import type { LatticeHostTheme } from "../latticeHostTheme";
import {
  buildThemeCssVariables,
  DEFAULT_THEME_STATE,
  resolveThemePack,
} from "../theme/theme.logic";
import { WorkspaceFileOpenerContext } from "../lib/workspaceFileOpener";
import { toastManager } from "./ui/toast";
import ChatMarkdown from "./ChatMarkdown";

afterEach(() => {
  host.resolvedTheme = "light";
  document.documentElement.removeAttribute("style");
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.synaraEmbed;
  host.openExternalLink.mockClear();
});

it("preserves Lattice math, table scrolling and host links while prose streams", async () => {
  document.documentElement.dataset.synaraEmbed = "true";
  const text = [
    "## 实验结果",
    "",
    "模型满足 \\(E = mc^2\\)，详细说明见 [研究资料](https://example.com/research)。",
    "",
    "| 项目名称 | 当前状态 | 下一步操作 |",
    "| --- | --- | --- |",
    "| 研究计划与实验设计 | 正在进行详细分析 | 完成结果复核并提交报告 |",
    "",
    "```javascript\nconst answer = 42;\n```",
    "",
    "结果分析正在生成。",
  ].join("\n");
  const view = (content: string) => (
    <div style={{ width: 360, padding: 16 }}>
      <ChatMarkdown text={content} cwd={undefined} isStreaming />
    </div>
  );
  const screen = await render(view(text));
  await expect.poll(() => document.querySelector(".katex")).not.toBeNull();
  await screen.getByRole("button", { name: "Enable soft wrap" }).click();
  const code = document.querySelector(".chat-markdown-codeblock");
  const table = document.querySelector<HTMLElement>(".chat-markdown-table__scroll")!;
  expect(table.scrollWidth).toBeGreaterThan(table.clientWidth);
  table.scrollLeft = table.scrollWidth - table.clientWidth;
  const scrollLeft = table.scrollLeft;
  await screen.rerender(view(`${text} 新增内容不应重置代码块或表格。`));
  expect(document.querySelector(".chat-markdown-codeblock")).toBe(code);
  expect(code?.getAttribute("data-wrap")).toBe("true");
  expect(document.querySelector(".chat-markdown-table__scroll")).toBe(table);
  expect(table.scrollLeft).toBe(scrollLeft);
  await screen.getByRole("link", { name: "研究资料" }).click();
  expect(host.openExternalLink).toHaveBeenCalledExactlyOnceWith("https://example.com/research");
  await screen.unmount();
});

// Intent: a reply's `path:line` link must survive Markdown's URL sanitizer, and a target
// with nowhere to open must not look like a link.
it("opens line links in an embed and leaves unopenable targets as text", async () => {
  document.documentElement.dataset.synaraEmbed = "true";
  const openFile = vi.fn(() => true);
  const screen = await render(
    <WorkspaceFileOpenerContext.Provider
      value={{ openFile, canOpenFile: (path) => path !== "/workspace/" }}
    >
      <ChatMarkdown
        text={[
          "[第 24 行](main.tex:24)",
          ':codex-file-citation{path="/workspace/章节/引言.tex" line="7"}',
          "[项目根目录](/workspace/)",
          "[未知协议](zotero://select/item)",
        ].join("\n\n")}
        cwd="/workspace"
      />
    </WorkspaceFileOpenerContext.Provider>,
  );
  await screen.getByRole("link", { name: "第 24 行" }).click();
  await screen.getByRole("link", { name: "引言.tex:L7" }).click();
  expect(openFile.mock.calls.map((call: unknown[]) => call[0])).toEqual([
    "/workspace/main.tex:24",
    "/workspace/章节/引言.tex:7",
  ]);
  expect(screen.getByRole("link").elements()).toHaveLength(2);
  await expect.element(screen.getByText("项目根目录")).toBeVisible();
  await expect.element(screen.getByText("未知协议")).toBeVisible();
  await screen.unmount();
});

// Intent: Lattice drops a mailto: the frame navigates to, so a click must still do something.
it("copies the address of a mailto: link in an embed and says so", async () => {
  document.documentElement.dataset.synaraEmbed = "true";
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const toast = vi.spyOn(toastManager, "add");
  const screen = await render(
    <ChatMarkdown
      text={"[联系作者](mailto:first%20last@example.com?subject=Hi)，或 editor@example.org"}
      cwd="/workspace"
    />,
  );
  await screen.getByRole("link", { name: "联系作者" }).click();
  await screen.getByRole("link", { name: "editor@example.org" }).click();
  expect(writeText.mock.calls).toEqual([["first last@example.com"], ["editor@example.org"]]);
  await expect
    .poll(() => toast.mock.calls.map(([added]) => added.description))
    .toEqual(["first last@example.com", "editor@example.org"]);
  vi.restoreAllMocks();
  await screen.unmount();
});

it.each([
  {
    theme: "light" as const,
    expectedAccent: "rgb(78, 92, 29)",
    expectedBody: "rgb(36, 36, 38)",
    hostTheme: {
      type: "lattice:host-theme",
      version: 1,
      theme: "light",
      tint: "graphite",
      accent: "#4e5c1d",
      translucency: "off",
      translucent: false,
      colors: {
        chrome: "rgb(239, 239, 240)",
        drawer: "rgb(249, 249, 250)",
        panel: "rgb(250, 250, 250)",
        editor: "rgb(250, 250, 250)",
        elevated: "rgb(250, 250, 250)",
        foreground: "rgb(36, 36, 38)",
        muted: "rgb(95, 95, 100)",
        faint: "rgb(108, 108, 114)",
        border: "rgba(28, 28, 31, 0.09)",
        strongBorder: "rgba(28, 28, 31, 0.14)",
        accent: "rgb(78, 92, 29)",
        accentSoft: "rgba(78, 92, 29, 0.08)",
        accentContrast: "rgb(250, 250, 250)",
        focusRing: "rgb(59, 91, 214)",
        controlHover: "rgba(36, 36, 38, 0.07)",
      },
    } satisfies LatticeHostTheme,
  },
  {
    theme: "dark" as const,
    expectedAccent: "rgb(138, 156, 62)",
    expectedBody: "rgb(233, 233, 231)",
    hostTheme: {
      type: "lattice:host-theme",
      version: 1,
      theme: "dark",
      tint: "graphite",
      accent: "#8a9c3e",
      translucency: "off",
      translucent: false,
      colors: {
        chrome: "rgb(20, 20, 22)",
        drawer: "rgb(27, 27, 29)",
        panel: "rgb(26, 26, 28)",
        editor: "rgb(32, 32, 35)",
        elevated: "rgb(32, 32, 35)",
        foreground: "rgb(233, 233, 231)",
        muted: "rgb(160, 160, 167)",
        faint: "rgb(136, 136, 143)",
        border: "rgba(255, 255, 255, 0.075)",
        strongBorder: "rgba(255, 255, 255, 0.12)",
        accent: "rgb(138, 156, 62)",
        accentSoft: "rgba(138, 156, 62, 0.14)",
        accentContrast: "rgb(23, 23, 24)",
        focusRing: "rgb(127, 151, 255)",
        controlHover: "rgba(255, 255, 255, 0.07)",
      },
    } satisfies LatticeHostTheme,
  },
])(
  "paints file links, external links, and markdown links in Lattice's $theme accent instead of Synara orange",
  async ({ theme, expectedAccent, expectedBody, hostTheme }) => {
    host.resolvedTheme = theme;
    const pack = resolveThemePack(DEFAULT_THEME_STATE, theme);
    const { variables } = buildThemeCssVariables(pack, theme);
    const root = document.documentElement;
    for (const [name, value] of Object.entries(variables)) {
      if (value.trim().length > 0) root.style.setProperty(name, value);
    }

    const config: EmbedModeConfig = {
      workspaceRoot: "/workspace",
      theme,
      surface: "chrome",
      hostOrigin: "http://127.0.0.1:1420",
      locale: "zh-CN",
    };
    applyEmbedTheme(config, hostTheme);

    const screen = await render(
      <div style={{ width: 420, padding: 16 }}>
        <ChatMarkdown
          text={[
            "正文段落。",
            "",
            "[中期考核登记表-v4.docx](/workspace/中期考核登记表-v4.docx)",
            "",
            "[Lattice 文档](https://example.com/docs)",
            "",
            "[联系支持](mailto:support@example.com)",
          ].join("\n")}
          cwd="/workspace"
          knownAbsoluteFilePaths={["/workspace/中期考核登记表-v4.docx"]}
        />
      </div>,
    );

    const bodyParagraph = screen.getByText("正文段落。").element();
    const fileLink = screen.getByText("中期考核登记表-v4.docx").element();
    const externalLink = screen.getByRole("link", { name: "Lattice 文档" }).element();
    const plainLink = screen.getByText("联系支持").element();

    expect(getComputedStyle(bodyParagraph).color).toBe(expectedBody);
    expect(getComputedStyle(fileLink).color).toBe(expectedAccent);
    expect(getComputedStyle(externalLink).color).toBe(expectedAccent);
    expect(getComputedStyle(plainLink).color).toBe(expectedAccent);
    expect(getComputedStyle(fileLink).color).not.toBe(expectedBody);

    await screen.unmount();
  },
);
