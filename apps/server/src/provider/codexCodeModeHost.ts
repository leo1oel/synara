import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as nodePath from "node:path";

import { resolveExecutable } from "../executableLookup.ts";
import { compareCodexCliVersions } from "./codexCliVersion.ts";
import { detectPackageManagerInstallSource, normalizeCommandPath } from "./providerMaintenance.ts";

export const CODEX_CODE_MODE_HOST_BINARY = "codex-code-mode-host";
const CODEX_PACKAGE_MANIFEST = "codex-package.json";
const CODEX_NPM_PACKAGE = "@openai/codex";

// 0.175.0 is the oldest release whose host lookup was read; 0.169.0 made the GPT-6 models code-mode only, so earlier releases never needed a host.
export const MINIMUM_CODEX_CODE_MODE_HOST_CLI_VERSION = "0.175.0";

export type CodexCodeModeHostInspection =
  | { readonly kind: "found"; readonly hostPath: string }
  | {
      readonly kind: "missing";
      /** Where Codex's last-resort lookup (beside the launch path) points, and so the path its warning names. */
      readonly expectedPath: string;
      readonly launchPath: string;
      readonly fixCommand: string;
    }
  // The launch path is not a native Codex file we can reason about (not on PATH, or a Node/batch shim).
  | { readonly kind: "unknown" };

const SHIM_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".cmd", ".bat", ".ps1"]);

const isFile = (fileSystem: FileSystem.FileSystem, filePath: string) =>
  fileSystem.stat(filePath).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

// Reads two bytes: a native Codex binary is large, so it must not be read whole.
const startsWithShebang = (fileSystem: FileSystem.FileSystem, filePath: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem.open(filePath, { flag: "r" });
      const head = new Uint8Array(2);
      const read = yield* file.read(head);
      return Number(read) === 2 && head[0] === 0x23 && head[1] === 0x21;
    }),
  ).pipe(Effect.orElseSucceed(() => false));

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function codexCodeModeHostFixCommand(input: {
  readonly launchPath: string;
  readonly realPath: string;
}): string {
  for (const commandPath of [input.realPath, input.launchPath]) {
    const source = detectPackageManagerInstallSource(commandPath);
    if (source === "homebrew") {
      // A real cask install links into the Caskroom and a reinstall restores its package. A codex file merely sitting
      // under the Homebrew prefix is not a cask install, so the cask cannot replace it until it is removed.
      return normalizeCommandPath(input.realPath).includes("/caskroom/")
        ? "brew reinstall --cask codex"
        : `rm ${shellQuote(input.launchPath)} && brew install --cask codex`;
    }
    if (source === "bun") return `bun add -g ${CODEX_NPM_PACKAGE}`;
    if (source === "pnpm") return `pnpm add -g ${CODEX_NPM_PACKAGE}`;
  }
  return `npm install -g ${CODEX_NPM_PACKAGE}`;
}

/**
 * Applies Codex's own host lookup: the package that owns the real `codex` file
 * (a `bin/` folder beside `codex-package.json`, host in `codex-resources/` or `bin/`),
 * then the folder of the path Codex was launched by. Codex shuts all tools off when neither has the host.
 */
export const inspectCodexCodeModeHost = Effect.fn("inspectCodexCodeModeHost")(function* (input: {
  readonly executable: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = input.platform ?? process.platform;
  const resolved = resolveExecutable(input.executable, {
    env: input.env,
    platform,
    allowExtensionlessOnWindows: true,
  });
  if (resolved === null) return { kind: "unknown" } as const satisfies CodexCodeModeHostInspection;

  const launchPath = nodePath.resolve(resolved);
  // An unreadable link target leaves nothing to inspect beyond the launch path itself.
  const realPath = yield* fileSystem
    .realPath(launchPath)
    .pipe(Effect.orElseSucceed(() => launchPath));
  // The npm and Windows launchers are scripts that start the native binary elsewhere; its own location decides the lookup.
  if (
    SHIM_EXTENSIONS.has(nodePath.extname(realPath).toLowerCase()) ||
    (yield* startsWithShebang(fileSystem, realPath))
  ) {
    return { kind: "unknown" } as const satisfies CodexCodeModeHostInspection;
  }

  const hostName = CODEX_CODE_MODE_HOST_BINARY + (platform === "win32" ? ".exe" : "");
  const candidates: string[] = [];
  const realDirectory = nodePath.dirname(realPath);
  const packageRoot = nodePath.dirname(realDirectory);
  if (
    nodePath.basename(realDirectory) === "bin" &&
    (yield* isFile(fileSystem, nodePath.join(packageRoot, CODEX_PACKAGE_MANIFEST)))
  ) {
    candidates.push(
      nodePath.join(packageRoot, "codex-resources", hostName),
      nodePath.join(packageRoot, "bin", hostName),
    );
  }
  const expectedPath = nodePath.join(nodePath.dirname(launchPath), hostName);
  candidates.push(expectedPath);

  for (const candidate of candidates) {
    if (yield* isFile(fileSystem, candidate)) {
      return { kind: "found", hostPath: candidate } as const satisfies CodexCodeModeHostInspection;
    }
  }
  return {
    kind: "missing",
    expectedPath,
    launchPath,
    fixCommand: codexCodeModeHostFixCommand({ launchPath, realPath }),
  } as const satisfies CodexCodeModeHostInspection;
});

export function codexCodeModeHostNeeded(version: string | null | undefined): boolean {
  return (
    typeof version === "string" &&
    compareCodexCliVersions(version, MINIMUM_CODEX_CODE_MODE_HOST_CLI_VERSION) >= 0
  );
}

export function codexCodeModeHostMissingMessage(
  inspection: Extract<CodexCodeModeHostInspection, { kind: "missing" }>,
): string {
  return `Codex cannot run commands: ${CODEX_CODE_MODE_HOST_BINARY} was not found at ${inspection.expectedPath}, so Code Mode is unavailable and current GPT-6 models get no tools. Run \`${inspection.fixCommand}\`, then restart.`;
}
