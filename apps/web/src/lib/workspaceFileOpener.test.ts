import { extractAbsoluteFilesystemPaths, resolveChatFileChipTarget } from "../markdown-links";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import {
  markdownFilePathHref,
  resolveMarkdownFileLinkTarget,
  rewriteMarkdownFileUriHref,
} from "../markdown-links";

import {
  canOpenWorkspaceFileReference,
  resolveDockFileOpenTarget,
  resolveEmbeddedFileOpenTarget,
  resolveScratchPreviewFileOpenTarget,
  resolveWorkspaceDirectoryOpenTarget,
  resolveWorkspaceFileOpenTarget,
} from "./workspaceFileOpener";

describe("resolveWorkspaceDirectoryOpenTarget", () => {
  it.each([
    ["./docs/./guide/", "/Users/dev/project", "docs/guide"],
    ["docs/#L12C3", "/Users/dev/project", "docs"],
    ["C:\\Users\\Dev\\Projects", "c:/users/dev/projects/", ""],
    ["C:/", "c:\\", ""],
    ["//server/share/project/", "\\\\SERVER\\SHARE\\Project", ""],
    ["file://server/share/project/docs/", "\\\\SERVER\\SHARE\\Project", "docs"],
  ])("routes Markdown directory %s to its Explorer target", (href, cwd, expected) => {
    const target = resolveMarkdownFileLinkTarget(rewriteMarkdownFileUriHref(href) ?? href, cwd);
    expect(target).not.toBeNull();
    expect(resolveWorkspaceDirectoryOpenTarget(target!, cwd)).toBe(expected);
  });

  it("preserves encoded filename characters through file-URI directory links", () => {
    const cwd = "\\\\SERVER\\share\\project";
    const href = markdownFilePathHref("//server/share/project/space %20 #hash?/guide/");
    const target = resolveMarkdownFileLinkTarget(rewriteMarkdownFileUriHref(href)!, cwd);
    expect(resolveWorkspaceDirectoryOpenTarget(target!, cwd)).toBe("space %20 #hash?/guide");
  });

  it.each(["../outside/", "docs/../../outside/", "./docs/../outside/"])(
    "does not turn traversal in %s into a directory reveal",
    (href) => {
      const cwd = "/Users/dev/project";
      const target = resolveMarkdownFileLinkTarget(href, cwd);
      expect(target === null || resolveWorkspaceDirectoryOpenTarget(target, cwd) === null).toBe(
        true,
      );
    },
  );

  it("preserves POSIX case-sensitive containment and protocol-relative web links", () => {
    expect(
      resolveWorkspaceDirectoryOpenTarget("/Users/dev/Project/", "/Users/dev/project"),
    ).toBeNull();
    expect(
      resolveMarkdownFileLinkTarget("//example.com/docs/", "\\\\server\\share\\project"),
    ).toBeNull();
  });

  it("recognizes the POSIX workspace root", () => {
    expect(resolveWorkspaceDirectoryOpenTarget("/Users/dev/project/", "/Users/dev/project")).toBe(
      "",
    );
  });

  it("maps explicit in-workspace directory references to Explorer paths", () => {
    expect(resolveWorkspaceDirectoryOpenTarget("docs/", "/repo/app")).toBe("docs");
    expect(resolveWorkspaceDirectoryOpenTarget("C:\\Repo\\App\\Src\\", "c:/repo/app")).toBe("Src");
  });

  it("leaves file-shaped and out-of-workspace references to file opening", () => {
    expect(resolveWorkspaceDirectoryOpenTarget("README.md", "/repo/app")).toBeNull();
    expect(resolveWorkspaceDirectoryOpenTarget("/repo/app/src/page.tsx", "/repo/app")).toBeNull();
    expect(resolveWorkspaceDirectoryOpenTarget("/repo/other/", "/repo/app")).toBeNull();
  });
});

describe("resolveWorkspaceFileOpenTarget", () => {
  it("passes workspace-relative paths through unchanged", () => {
    expect(resolveWorkspaceFileOpenTarget("src/page.tsx", "/repo/app")).toBe("src/page.tsx");
    expect(resolveWorkspaceFileOpenTarget("README.md", null)).toBe("README.md");
  });

  it("strips :line and :line:col position suffixes", () => {
    expect(resolveWorkspaceFileOpenTarget("src/page.tsx:42", "/repo/app")).toBe("src/page.tsx");
    expect(resolveWorkspaceFileOpenTarget("src/page.tsx:42:7", "/repo/app")).toBe("src/page.tsx");
    expect(resolveWorkspaceFileOpenTarget("/repo/app/src/page.tsx:10:2", "/repo/app")).toBe(
      "src/page.tsx",
    );
  });

  it("maps Synara public asset URLs to their workspace files", () => {
    expect(
      resolveWorkspaceFileOpenTarget("/central-icons-reversed/magnifying-glass.svg", "/repo/app"),
    ).toBe("apps/web/public/central-icons-reversed/magnifying-glass.svg");
    expect(resolveWorkspaceFileOpenTarget("/central-icons-fill/search.svg:12", "/repo/app")).toBe(
      "apps/web/public/central-icons-fill/search.svg",
    );
  });

  it("returns null for paths outside the workspace", () => {
    expect(resolveWorkspaceFileOpenTarget("/elsewhere/file.ts", "/repo/app")).toBeNull();
    expect(resolveWorkspaceFileOpenTarget("/repo/app/file.ts", null)).toBeNull();
    expect(resolveWorkspaceFileOpenTarget("../outside.ts", "/repo/app")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(resolveWorkspaceFileOpenTarget("", "/repo/app")).toBeNull();
    expect(resolveWorkspaceFileOpenTarget("   ", "/repo/app")).toBeNull();
  });
});

describe("resolveScratchPreviewFileOpenTarget", () => {
  const scratchPdf = "/private/tmp/synara-codex-workspaces/thread-1/report.pdf";

  it("returns absolute scratch-workspace preview paths unchanged", () => {
    expect(resolveScratchPreviewFileOpenTarget(scratchPdf)).toBe(scratchPdf);
    expect(
      resolveScratchPreviewFileOpenTarget("/tmp/synara-codex-workspaces/thread-1/shot.png"),
    ).toBe("/tmp/synara-codex-workspaces/thread-1/shot.png");
  });

  it("returns null for scratch-workspace files without an in-app binary preview", () => {
    expect(
      resolveScratchPreviewFileOpenTarget("/tmp/synara-codex-workspaces/thread-1/notes.ts"),
    ).toBeNull();
  });

  it("returns null for absolute preview paths outside a scratch workspace", () => {
    expect(resolveScratchPreviewFileOpenTarget("/Users/dev/Documents/report.pdf")).toBeNull();
  });

  it("returns null for relative paths", () => {
    expect(resolveScratchPreviewFileOpenTarget("docs/report.pdf")).toBeNull();
    expect(
      resolveScratchPreviewFileOpenTarget("synara-codex-workspaces/thread-1/a.pdf"),
    ).toBeNull();
  });
});

describe("resolveDockFileOpenTarget", () => {
  const scratchPdf = "/private/tmp/synara-codex-workspaces/thread-1/report.pdf";

  it("opens scratch preview files even when no workspace is attached", () => {
    expect(resolveDockFileOpenTarget(scratchPdf, null)).toBe(scratchPdf);
  });

  it("does not treat workspace-relative paths as previewable without a workspace", () => {
    expect(resolveDockFileOpenTarget("docs/report.pdf", null)).toBeNull();
    expect(resolveDockFileOpenTarget("src/page.tsx", null)).toBeNull();
  });

  it("keeps workspace files relative when a workspace is attached", () => {
    expect(resolveDockFileOpenTarget("/repo/app/src/page.tsx:10", "/repo/app")).toBe(
      "src/page.tsx",
    );
    expect(resolveDockFileOpenTarget("src/page.tsx", "/repo/app")).toBe("src/page.tsx");
  });

  it("opens absolute local paths directly instead of falling back to the editor", () => {
    expect(resolveDockFileOpenTarget("/Users/dev/Downloads/report.txt:4", "/repo/app")).toBe(
      "/Users/dev/Downloads/report.txt",
    );
  });
});

describe("resolveEmbeddedFileOpenTarget", () => {
  it("hands workspace files to the host by their relative path", () => {
    expect(resolveEmbeddedFileOpenTarget("/repo/paper/main.tex:12", "/repo/paper")).toEqual({
      kind: "host",
      path: "main.tex",
      line: 12,
    });
    expect(resolveEmbeddedFileOpenTarget("figures/loss.png", "/repo/paper")).toEqual({
      kind: "host",
      path: "figures/loss.png",
    });
  });

  it("previews an image outside the workspace in the image viewer", () => {
    expect(
      resolveEmbeddedFileOpenTarget("/var/folders/x/T/tmp.abc/p-1.png", "/repo/paper"),
    ).toEqual({ kind: "image", path: "/var/folders/x/T/tmp.abc/p-1.png" });
    expect(resolveEmbeddedFileOpenTarget("/tmp/render/q-2.png", null)).toEqual({
      kind: "image",
      path: "/tmp/render/q-2.png",
    });
  });

  // Intent: every file link in an embedded reply opens, outside the project included.
  it("hands other files outside the workspace to the host by their absolute path", () => {
    expect(
      resolveEmbeddedFileOpenTarget("/var/folders/x/T/tmp.abc/main.pdf", "/repo/paper"),
    ).toEqual({ kind: "host", path: "/var/folders/x/T/tmp.abc/main.pdf" });
  });

  it("offers no destination for the workspace itself or a relative path without one", () => {
    expect(resolveEmbeddedFileOpenTarget("/repo/paper/", "/repo/paper")).toBeNull();
    expect(resolveEmbeddedFileOpenTarget("main.tex", null)).toBeNull();
  });
});

// Intent: the links of an embedded reply that did nothing or opened the wrong file
// (Chinese or spaced names, "./", line numbers, outside files, poisoned neighbours).
describe("a reply's link in Lattice", () => {
  const root = "/Users/ada/thesis";
  const open = (href: string, message = "") => {
    const target = resolveChatFileChipTarget(
      href,
      root,
      extractAbsoluteFilesystemPaths(message, { embedded: true }),
      { embedded: true },
    );
    return target === null ? null : resolveEmbeddedFileOpenTarget(target, root);
  };
  const host = (path: string, line?: number, column?: number) => ({
    kind: "host",
    path,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  });

  it.each([
    ["report.docx", host("report.docx")],
    ["./report.docx", host("report.docx")],
    ["中期考核登记表-v4.docx", host("中期考核登记表-v4.docx")],
    ["./%E4%B8%AD%E6%9C%9F.docx", host("中期.docx")],
    ["my%20report.docx", host("my report.docx")],
    ["my report.docx", host("my report.docx")],
    ["sub%20dir/notes%20%E4%B8%AD%E6%96%87.tex", host("sub dir/notes 中文.tex")],
    ["/Users/ada/thesis/%E4%B8%AD%E6%9C%9F.docx", host("中期.docx")],
    ["file:///Users/ada/thesis/%E4%B8%AD%E6%9C%9F.docx", host("中期.docx")],
    ["/Users/ada/outside/outside.docx", host("/Users/ada/outside/outside.docx")],
    ["../outside/outside.docx", host("/Users/ada/outside/outside.docx")],
    ["/Users/ada/outside/a%20b.pdf", host("/Users/ada/outside/a b.pdf")],
    ["file:///Users/ada/outside/outside.pdf", host("/Users/ada/outside/outside.pdf")],
    ["/Users/ada/outside/fig.png", { kind: "image", path: "/Users/ada/outside/fig.png" }],
    ["main.tex:24", host("main.tex", 24)],
    ["main.tex:24:3", host("main.tex", 24, 3)],
    ["main.tex:24-30", host("main.tex", 24)],
    ["main.tex#L24", host("main.tex", 24)],
    ["main.tex#L24C3-L30", host("main.tex", 24, 3)],
    ["/Users/ada/thesis/main.tex:24", host("main.tex", 24)],
    ["/Users/ada/outside/outside.tex:7", host("/Users/ada/outside/outside.tex", 7)],
    ["chapters/", host("chapters")],
  ])("opens %s", (href, expected) => {
    expect(open(href)).toEqual(expected);
  });

  it.each([
    "#section",
    "mailto:ada@example.com",
    "tel:12345",
    "vscode://file/a",
    "//example.com/a",
  ])("does not take %s for a file", (href) => {
    expect(open(href)).toBeNull();
  });

  it.each([
    "[表](/Users/ada/thesis/%E4%B8%AD%E6%9C%9F%E8%80%83%E6%A0%B8.docx)",
    "[表](/Users/ada/thesis/my%20report.docx)",
    "已保存到 /Users/ada/thesis/中期考核.docx。其余内容不变",
    "已保存到 /Users/ada/thesis/中期考核.docx，其余内容不变",
  ])("keeps a neighbouring link in place beside %s", (message) => {
    expect(open("chapters/intro.tex", message)).toEqual(host("chapters/intro.tex"));
    expect(open("paper.pdf", message)).toEqual(host("paper.pdf"));
  });
});

// Intent: a folder written in prose takes the reply's relative links only when its
// whole name was read; a name with a space is cut there and must take none.
describe("a relative link beside a bare absolute path in Lattice", () => {
  const root = "/Users/ada/thesis";
  const open = (message: string) =>
    resolveChatFileChipTarget(
      "intro.tex",
      root,
      extractAbsoluteFilesystemPaths(message, { embedded: true }),
      { embedded: true },
    );

  it.each([
    "稿子在 /Users/ada/My Papers/thesis/main.tex，见下",
    "缓存在 /Users/ada/Library/Application Support/Lattice 目录下",
    "旧稿归在 /Users/ada/My Drafts。",
    "Saved under /Users/ada/My Drafts",
    "附件是 /Users/ada/中期 报告.docx",
    "放在 /Users/ada/项目 资料 里",
    "(/Users/ada/My Papers/main.tex)",
  ])("stays in the project beside %s", (message) => {
    expect(open(message)).toBe(`${root}/intro.tex`);
  });

  it.each([
    "/Users/ada/other",
    "目录是 /Users/ada/other。",
    "目录是 /Users/ada/other，入口如下",
    "目录是 /Users/ada/other 里的这个",
    "In /Users/ada/other, open this",
    "| /Users/ada/other | 入口 |",
  ])("follows the folder named by %s", (message) => {
    expect(open(message)).toBe("/Users/ada/other/intro.tex");
  });
});

// Intent: Lattice refuses ".", ".." and empty path segments, and jumps to the link's line.
describe("every path an embedded link can name", () => {
  const root = "/Users/ada/thesis";
  const names = ["a", "中 文", ".", "..", ""];
  const tails = [[""]];
  for (let length = 1; length <= 4; length++) {
    tails.push(
      ...tails
        .filter((tail) => tail.length === length)
        .flatMap((tail) => names.map((name) => [...tail, name])),
    );
  }

  it("reaches the host clean, relative only inside the workspace, with its position", () => {
    const wrong: string[] = [];
    for (const [, ...segments] of tails) {
      for (const prefix of ["", `${root}/`, "/Users/ada/other/"]) {
        const path = `${prefix}${segments.join("/")}`;
        // A leading "//" names a network share, which posix.resolve cannot model.
        if (!path || path.startsWith("//")) continue;
        for (const [suffix, position] of [
          ["", {}],
          [":24", { line: 24 }],
          [":24:3", { line: 24, column: 3 }],
        ] as const) {
          const file = posix.resolve(root, path);
          const expected =
            file === root
              ? null
              : {
                  kind: "host",
                  path: file.startsWith(`${root}/`) ? posix.relative(root, file) : file,
                  ...position,
                };
          const actual = resolveEmbeddedFileOpenTarget(`${path}${suffix}`, root);
          if (JSON.stringify(actual) !== JSON.stringify(expected)) wrong.push(`${path}${suffix}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("canOpenWorkspaceFileReference", () => {
  it("treats an opener without a gate as able to open every reference", () => {
    expect(canOpenWorkspaceFileReference({ openFile: () => true }, "/tmp/a.log")).toBe(true);
    expect(canOpenWorkspaceFileReference(null, "/tmp/a.log")).toBe(true);
  });

  it("follows the opener's gate when it has one", () => {
    const opener = { openFile: () => true, canOpenFile: (path: string) => path.endsWith(".png") };
    expect(canOpenWorkspaceFileReference(opener, "/tmp/a.png")).toBe(true);
    expect(canOpenWorkspaceFileReference(opener, "/tmp/a.log")).toBe(false);
  });
});
