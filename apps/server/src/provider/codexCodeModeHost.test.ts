import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as OS from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  codexCodeModeHostFixCommand,
  codexCodeModeHostMissingMessage,
  codexCodeModeHostNeeded,
  inspectCodexCodeModeHost,
} from "./codexCodeModeHost.ts";

// Layouts mirror Codex 0.179.0's own lookup (install-context code_mode_host_program): the Homebrew cask package,
// a lone codex file, and a lone file with the user's sibling host link.
const MACH_O_MAGIC = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]);
const HOST = "codex-code-mode-host";

let root: string;

function writeNative(filePath: string) {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, MACH_O_MAGIC);
  chmodSync(filePath, 0o755);
}

function inspect(executable: string, pathEntries: ReadonlyArray<string>) {
  return Effect.runPromise(
    inspectCodexCodeModeHost({
      executable,
      env: { PATH: pathEntries.join(":") },
      platform: "darwin",
    }).pipe(Effect.provide(NodeServices.layer)),
  );
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(OS.tmpdir(), "synara-codex-host-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("inspectCodexCodeModeHost", () => {
  it("finds the host inside the package the linked codex file belongs to", async () => {
    const pkg = join(root, "Caskroom", "codex", "0.179.0");
    writeNative(join(pkg, "bin", "codex"));
    writeNative(join(pkg, "bin", HOST));
    writeFileSync(join(pkg, "codex-package.json"), "{}");
    mkdirSync(join(root, "homebrew-bin"));
    symlinkSync(join(pkg, "bin", "codex"), join(root, "homebrew-bin", "codex"));

    expect(await inspect("codex", [join(root, "homebrew-bin")])).toEqual({
      kind: "found",
      hostPath: join(pkg, "bin", HOST),
    });
  });

  it("prefers the package's codex-resources folder over its bin folder", async () => {
    const pkg = join(root, "pkg");
    writeNative(join(pkg, "bin", "codex"));
    writeNative(join(pkg, "bin", HOST));
    writeNative(join(pkg, "codex-resources", HOST));
    writeFileSync(join(pkg, "codex-package.json"), "{}");

    expect(await inspect("codex", [join(pkg, "bin")])).toEqual({
      kind: "found",
      hostPath: join(pkg, "codex-resources", HOST),
    });
  });

  it("reports a lone codex file as missing the host beside it", async () => {
    writeNative(join(root, "bin", "codex"));

    expect(await inspect("codex", [join(root, "bin")])).toEqual({
      kind: "missing",
      expectedPath: join(root, "bin", HOST),
      launchPath: join(root, "bin", "codex"),
      fixCommand: "npm install -g @openai/codex",
    });
  });

  it("accepts a lone codex file with a host linked beside it", async () => {
    const target = join(root, "daemon", "releases", "0.179.0", HOST);
    writeNative(target);
    writeNative(join(root, "bin", "codex"));
    symlinkSync(target, join(root, "bin", HOST));

    expect(await inspect("codex", [join(root, "bin")])).toEqual({
      kind: "found",
      hostPath: join(root, "bin", HOST),
    });
  });

  it("does not take a package folder without a codex-package.json as an install package", async () => {
    const pkg = join(root, "pkg");
    writeNative(join(pkg, "bin", "codex"));
    writeNative(join(pkg, "codex-resources", HOST));

    expect((await inspect("codex", [join(pkg, "bin")])).kind).toBe("missing");
  });

  it("leaves a script launcher alone, since the native binary it starts decides the lookup", async () => {
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "codex"), "#!/usr/bin/env node\n");
    chmodSync(join(root, "bin", "codex"), 0o755);

    expect(await inspect("codex", [join(root, "bin")])).toEqual({ kind: "unknown" });
  });

  it("returns unknown when codex is not on PATH", async () => {
    expect(await inspect("codex", [join(root, "empty")])).toEqual({ kind: "unknown" });
  });
});

describe("codexCodeModeHostFixCommand", () => {
  it.each([
    {
      name: "a Homebrew cask link",
      launchPath: "/opt/homebrew/bin/codex",
      realPath: "/opt/homebrew/Caskroom/codex/0.179.0/bin/codex",
      command: "brew reinstall --cask codex",
    },
    {
      name: "a stray file in the Homebrew prefix",
      launchPath: "/opt/homebrew/bin/codex",
      realPath: "/opt/homebrew/bin/codex",
      command: "rm /opt/homebrew/bin/codex && brew install --cask codex",
    },
    {
      name: "a path that needs quoting",
      launchPath: "/usr/local/bin/my tools/codex",
      realPath: "/usr/local/bin/my tools/codex",
      command: "rm '/usr/local/bin/my tools/codex' && brew install --cask codex",
    },
    {
      name: "an npm global install",
      launchPath: "/Users/dev/.nvm/versions/node/v24.0.0/bin/codex",
      realPath: "/Users/dev/.nvm/versions/node/v24.0.0/lib/node_modules/@openai/codex/bin/codex",
      command: "npm install -g @openai/codex",
    },
    {
      name: "a bun global install",
      launchPath: "/Users/dev/.bun/bin/codex",
      realPath: "/Users/dev/.bun/bin/codex",
      command: "bun add -g @openai/codex",
    },
    {
      name: "an unrecognized location",
      launchPath: "/srv/tools/codex",
      realPath: "/srv/tools/codex",
      command: "npm install -g @openai/codex",
    },
  ])("gives $command for $name", ({ launchPath, realPath, command }) => {
    expect(codexCodeModeHostFixCommand({ launchPath, realPath })).toBe(command);
  });
});

describe("codex host gating and message", () => {
  it("only needs the host from the release whose lookup was read", () => {
    expect(codexCodeModeHostNeeded("0.179.0")).toBe(true);
    expect(codexCodeModeHostNeeded("0.174.9")).toBe(false);
    expect(codexCodeModeHostNeeded(null)).toBe(false);
  });

  it("names the missing path and the fix command", () => {
    expect(
      codexCodeModeHostMissingMessage({
        kind: "missing",
        expectedPath: "/opt/homebrew/bin/codex-code-mode-host",
        launchPath: "/opt/homebrew/bin/codex",
        fixCommand: "brew reinstall --cask codex",
      }),
    ).toBe(
      "Codex cannot run commands: codex-code-mode-host was not found at /opt/homebrew/bin/codex-code-mode-host, so Code Mode is unavailable and current GPT-6 models get no tools. Run `brew reinstall --cask codex`, then restart.",
    );
  });
});
