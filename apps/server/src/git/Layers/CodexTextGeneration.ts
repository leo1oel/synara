import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import nodePath from "node:path";

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Schema,
  Scope,
  ServiceMap,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import {
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_GIT_TEXT_GENERATION_REASONING_EFFORT,
} from "@synara/contracts";
import { sanitizeGeneratedThreadTitle } from "@synara/shared/chatThreads";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@synara/shared/git";
import { getModelSelectionStringOptionValue } from "@synara/shared/model";
import { resolveCodexServiceTier } from "../../codexServiceTier.ts";

import {
  hydrateCodexProviderCredentialEnvironment,
  prepareCodexAuthTracking,
  type CodexPreparedAuthSource,
  codexSystemProxyOverrides,
} from "../../codexProcessEnv.ts";
import { formatMissingCodexWorkingDirectoryError } from "../../codexWorkingDirectory.ts";
import {
  makeEffectProcessCommand,
  spawnProviderProcess,
} from "../../platform/effectProcessRuntime.ts";
import { teardownEffectProcessTree } from "../../platform/supervisedProcessTeardown.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { watchProviderChanges } from "../providerChange.ts";
import { compareCodexCliVersions, parseCodexCliVersion } from "../../provider/codexCliVersion.ts";
import { withoutProviderCredentialEnvironment } from "../../providerChildEnvironment.ts";
import { TextGenerationError } from "../Errors.ts";
import {
  CodexTextGeneration,
  type BranchNameGenerationInput,
  type BranchNameGenerationResult,
  type CommitMessageGenerationResult,
  type ComposerPredictionGenerationResult,
  type DiffSummaryGenerationResult,
  type PrContentGenerationResult,
  type ThreadTitleGenerationResult,
  type ThreadRecapGenerationResult,
  type TextGenerationOperation,
  type TextGenerationShape,
  TextGeneration,
} from "../Services/TextGeneration.ts";
import {
  buildBranchNamePrompt,
  buildAutomationIntentPrompt,
  buildAutomationCompletionEvaluationPrompt,
  buildMemoryNotesExtractionPrompt,
  buildCommitMessagePrompt,
  buildComposerPredictionPrompt,
  buildDiffSummaryPrompt,
  buildTextTaskPrompt,
  buildPlainTextTaskPrompt,
  buildPrContentPrompt,
  buildThreadRecapPrompt,
  buildProjectDigestPrompt,
  buildThreadTitlePrompt,
  sanitizeCommitSubject,
  sanitizeComposerPrediction,
  sanitizeDiffSummary,
  sanitizeThreadRecap,
  sanitizePrTitle,
  toJsonSchemaObject,
} from "../textGenerationShared.ts";
import {
  acquireSecureTempDirectory,
  acquireSecureTempFile,
  assertNoExternalCodexConfigLayers,
  buildCodexTextGenerationChildEnv,
  buildCodexTextGenerationCliConfigArgs,
  buildCodexTextGenerationConfig,
  buildCodexTextGenerationModelCatalog,
  buildCodexTextGenerationRuntimeConfig,
  CodexTextGenerationAuthError,
  type CodexTextGenerationConfig,
  type CodexTextGenerationRunOptions,
  CodexTextGenerationConfigError,
  CodexWorkspaceTextGenerationError,
  codexAuthSourceFingerprint,
  parseDroppableRejectedCodexConfigKey,
  prepareCodexTextGenerationAuthSnapshot,
  withCodexHttpsProvider,
  writePrivateFileString,
} from "./codexTextGenerationIsolation.ts";
import {
  CodexResidentUnavailableError,
  makeCodexAppServerTextClient,
  type CodexAppServerTextClient,
} from "../codexAppServerTextClient.ts";
import { CODEX_RESIDENT_IDLE_TIMEOUT, makeResidentProcessSlot } from "../codexResidentProcess.ts";

const CODEX_VERSION_PROBE_TIMEOUT_MS = 5_000;
/** Where this data home's isolated Codex homes live, apart from other app flavors'. */
export const codexTextHomesDirectory = (tempDirectory: string, stateDir: string) =>
  nodePath.join(
    tempDirectory,
    `synara-codex-text-homes-${createHash("sha256").update(stateDir).digest("hex").slice(0, 12)}`,
  );
/** A real directory only this user can reach; anything else in its place is refused. */
const ensurePrivateDirectory = async (directory: string) => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await lstat(directory);
  const ownedByUs = process.getuid === undefined || stats.uid === process.getuid();
  if (!stats.isDirectory() || !ownedByUs || (process.getuid && (stats.mode & 0o077) !== 0)) {
    throw new Error("The private Codex text directory is not private.");
  }
};
const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
};
const CODEX_LOGIN_CHANGED = "The Codex login changed while the request was starting. Try again.";
const CODEX_CHATGPT_REFRESH_WINDOW_MS = 300_000;
const CODEX_AUTH_EXPIRY_CLOCK_SAFETY_MS = 30_000;
const MINIMUM_CODEX_TEXT_GENERATION_CLI_VERSION = "0.105.0";

export type CodexTextGenerationTiming = {
  readonly requestTimeoutMs: number;
  readonly killGraceMs: number;
  readonly outputDrainMs: number;
  readonly finalOutputDrainMs: number;
};

const DEFAULT_CODEX_TEXT_GENERATION_TIMING: CodexTextGenerationTiming = {
  requestTimeoutMs: 180_000,
  killGraceMs: 1_500,
  outputDrainMs: 750,
  finalOutputDrainMs: 1_000,
};

function minimumCodexAuthValidityMs(timing: CodexTextGenerationTiming): number {
  const boundedPostExitMs = timing.outputDrainMs + timing.killGraceMs + timing.finalOutputDrainMs;
  return (
    CODEX_VERSION_PROBE_TIMEOUT_MS +
    timing.requestTimeoutMs +
    boundedPostExitMs * 2 +
    CODEX_CHATGPT_REFRESH_WINDOW_MS +
    CODEX_AUTH_EXPIRY_CLOCK_SAFETY_MS
  );
}

type CodexLaunchInput = {
  readonly operation: TextGenerationOperation;
  readonly cwd: string;
  readonly codexHomePath?: string | undefined;
  readonly model?: string | undefined;
  readonly modelSelection?: BranchNameGenerationInput["modelSelection"] | undefined;
  readonly providerOptions?: BranchNameGenerationInput["providerOptions"] | undefined;
  readonly reasoningEffort?: string | undefined;
};

type CodexLaunch = {
  readonly codexBinaryPath: string;
  readonly trustedProcessEnv: NodeJS.ProcessEnv;
  readonly hydratedLaunchEnv: NodeJS.ProcessEnv;
  readonly authSource: CodexPreparedAuthSource;
  readonly isolatedConfig: CodexTextGenerationConfig;
  readonly userConfig: string;
  readonly selectedModel: string;
  readonly serviceTier: ReturnType<typeof resolveCodexServiceTier>;
  readonly effectiveReasoningEffort: string;
};

type ResidentCodex = {
  readonly client: CodexAppServerTextClient;
  readonly authExpiresAtMs: number | undefined;
};

class CodexTextGenerationTimingConfig extends ServiceMap.Service<
  CodexTextGenerationTimingConfig,
  CodexTextGenerationTiming
>()("synara/git/CodexTextGenerationTimingConfig") {}

export function codexTextGenerationPlatformError(
  platform: NodeJS.Platform,
  operation: TextGenerationOperation,
): TextGenerationError | undefined {
  if (platform !== "win32") return undefined;
  return new TextGenerationError({
    operation,
    detail:
      "Auxiliary Codex text generation is unavailable on Windows because descendant process containment cannot be guaranteed; use the configured text-generation fallback.",
  });
}

function signalCodexProcessGroup(
  child: ChildProcessSpawner.ChildProcessHandle,
  signal: NodeJS.Signals | 0,
): boolean {
  try {
    process.kill(-Number(child.pid), signal);
    return true;
  } catch (cause) {
    const code =
      typeof cause === "object" && cause !== null && "code" in cause
        ? String((cause as { readonly code?: unknown }).code ?? "")
        : "";
    if (code === "ESRCH") return false;
    throw cause;
  }
}

function terminateCodexChild(
  child: ChildProcessSpawner.ChildProcessHandle,
  killGraceMs: number,
  operation: TextGenerationOperation,
) {
  const signalGroup = (signal: NodeJS.Signals | 0) =>
    Effect.try({
      try: () => signalCodexProcessGroup(child, signal),
      catch: (cause) =>
        new TextGenerationError({
          operation,
          detail: `Failed to signal the isolated Codex process group with ${String(signal)}.`,
          cause,
        }),
    });

  // ChildProcessHandle.kill waits for root exit, which would deadlock the TERM grace path if root traps TERM, so signal the group directly.
  return Effect.gen(function* () {
    const termSent = yield* signalGroup("SIGTERM");
    if (!termSent) return;
    const groupIsAlive = yield* signalGroup(0);
    if (!groupIsAlive) return;
    yield* Effect.sleep(killGraceMs);
    yield* signalGroup("SIGKILL");
  });
}

function normalizeCodexError(
  binaryPath: string,
  operation: string,
  error: unknown,
  fallback: string,
): TextGenerationError {
  if (Schema.is(TextGenerationError)(error)) {
    return error;
  }

  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (
      error.message.includes(`Command not found: ${binaryPath}`) ||
      lower.includes(`spawn ${binaryPath.toLowerCase()}`) ||
      lower.includes("notfound: childprocess.spawn") ||
      lower.includes("enoent")
    ) {
      return new TextGenerationError({
        operation,
        detail: `Codex CLI (${binaryPath}) is required but not available.`,
        cause: error,
      });
    }
    return new TextGenerationError({
      operation,
      detail: `${fallback}: ${error.message}`,
      cause: error,
    });
  }

  return new TextGenerationError({
    operation,
    detail: fallback,
    cause: error,
  });
}

function codexAuthenticationFailureDetail(output: string): string | undefined {
  const authenticationFailed = output
    .split(/\r?\n/)
    .some((line) => /^ERROR:/.test(line) && /\b401\b/.test(line) && /\bunauthorized\b/i.test(line));
  return authenticationFailed
    ? "Codex authentication failed (401 Unauthorized). Check the selected Codex account or provider credentials in Settings, then retry."
    : undefined;
}

const makeCodexTextGeneration = Effect.gen(function* () {
  const timingOption = yield* Effect.serviceOption(CodexTextGenerationTimingConfig);
  const timing = Option.getOrElse(timingOption, () => DEFAULT_CODEX_TEXT_GENERATION_TIMING);
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverConfig = yield* ServerConfig;

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
    onLine?: (line: string) => Effect.Effect<void>,
  ): Effect.Effect<string, TextGenerationError> =>
    Effect.gen(function* () {
      let text = "";
      yield* stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach((line) => {
          text += `${line}\n`;
          return onLine?.(line) ?? Effect.void;
        }),
        Effect.mapError((cause) =>
          normalizeCodexError("codex", operation, cause, "Failed to collect process output"),
        ),
      );
      return text;
    });

  const collectCodexChildResult = (input: {
    readonly binaryPath: string;
    readonly child: ChildProcessSpawner.ChildProcessHandle;
    readonly operation: TextGenerationOperation;
    readonly timeoutMs: number;
    readonly timeoutDetail: string;
  }) =>
    Effect.gen(function* () {
      const cleanupHandled = yield* Ref.make(false);
      const authenticationFailure = yield* Deferred.make<never, TextGenerationError>();
      yield* Effect.addFinalizer(() =>
        Ref.get(cleanupHandled).pipe(
          Effect.flatMap((handled) =>
            handled
              ? Effect.void
              : terminateCodexChild(input.child, timing.killGraceMs, input.operation),
          ),
          Effect.ignore,
        ),
      );

      const stdoutFiber = yield* readStreamAsString(input.operation, input.child.stdout).pipe(
        Effect.forkScoped,
      );
      const stderrFiber = yield* readStreamAsString(input.operation, input.child.stderr, (line) => {
        const detail = codexAuthenticationFailureDetail(line);
        return detail
          ? Deferred.fail(
              authenticationFailure,
              new TextGenerationError({ operation: input.operation, detail }),
            ).pipe(Effect.asVoid)
          : Effect.void;
      }).pipe(Effect.forkScoped);
      const exitCode = yield* input.child.exitCode.pipe(
        Effect.map((value) => Number(value)),
        Effect.mapError((cause) =>
          normalizeCodexError(
            input.binaryPath,
            input.operation,
            cause,
            "Failed to read Codex CLI exit code",
          ),
        ),
        Effect.raceFirst(Deferred.await(authenticationFailure)),
        Effect.timeoutOrElse({
          duration: input.timeoutMs,
          onTimeout: () =>
            terminateCodexChild(input.child, timing.killGraceMs, input.operation).pipe(
              Effect.andThen(Ref.set(cleanupHandled, true)),
              Effect.andThen(
                Effect.fail(
                  new TextGenerationError({
                    operation: input.operation,
                    detail: input.timeoutDetail,
                  }),
                ),
              ),
            ),
        }),
        Effect.catch((error) =>
          Ref.get(cleanupHandled).pipe(
            Effect.flatMap((handled) =>
              handled
                ? Effect.fail(error)
                : terminateCodexChild(input.child, timing.killGraceMs, input.operation).pipe(
                    Effect.andThen(Ref.set(cleanupHandled, true)),
                    Effect.andThen(Effect.fail(error)),
                  ),
            ),
          ),
        ),
      );

      const collectOutput = Effect.all(
        [Fiber.join(stdoutFiber).pipe(Effect.exit), Fiber.join(stderrFiber).pipe(Effect.exit)],
        { concurrency: "unbounded" },
      );
      const [stdoutExit, stderrExit] = yield* collectOutput.pipe(
        Effect.timeoutOrElse({
          duration: timing.outputDrainMs,
          onTimeout: () =>
            terminateCodexChild(input.child, timing.killGraceMs, input.operation).pipe(
              Effect.andThen(Ref.set(cleanupHandled, true)),
              Effect.andThen(
                collectOutput.pipe(
                  Effect.timeoutOrElse({
                    duration: timing.finalOutputDrainMs,
                    onTimeout: () =>
                      Effect.fail(
                        new TextGenerationError({
                          operation: input.operation,
                          detail:
                            "Codex CLI descendants kept output pipes open after process-group termination.",
                        }),
                      ),
                  }),
                ),
              ),
            ),
        }),
      );
      const alreadyTerminated = yield* Ref.get(cleanupHandled);
      if (!alreadyTerminated) {
        yield* terminateCodexChild(input.child, timing.killGraceMs, input.operation);
      }
      yield* Ref.set(cleanupHandled, true);

      if (stdoutExit._tag === "Failure") return yield* Effect.failCause(stdoutExit.cause);
      if (stderrExit._tag === "Failure") return yield* Effect.failCause(stderrExit.cause);
      return { exitCode, stdout: stdoutExit.value, stderr: stderrExit.value };
    });

  const tempDir = () => process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? "/tmp";

  const verifyCodexTextGenerationVersion = (
    operation: TextGenerationOperation,
    binaryPath: string,
    cwd: string,
    env: Record<string, string>,
  ) =>
    Effect.gen(function* () {
      const command = makeEffectProcessCommand(binaryPath, ["--version"], {
        cwd,
        detached: true,
        env,
        killSignal: "SIGKILL",
        stdin: "ignore",
      });
      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCodexError(binaryPath, operation, cause, "Failed to probe Codex CLI version"),
          ),
        );
      const result = yield* collectCodexChildResult({
        binaryPath,
        child,
        operation,
        timeoutMs: CODEX_VERSION_PROBE_TIMEOUT_MS,
        timeoutDetail: "Codex CLI version probe timed out.",
      });
      const version = parseCodexCliVersion(`${result.stdout}\n${result.stderr}`);
      if (
        result.exitCode !== 0 ||
        version === null ||
        compareCodexCliVersions(version, MINIMUM_CODEX_TEXT_GENERATION_CLI_VERSION) < 0
      ) {
        const versionLabel = version ? `v${version}` : "an unrecognized version";
        return yield* new TextGenerationError({
          operation,
          detail: `Auxiliary Codex text generation requires Codex CLI v${MINIMUM_CODEX_TEXT_GENERATION_CLI_VERSION} or newer; found ${versionLabel}.`,
        });
      }
      return version;
    });

  const rejectedCliConfigKeysByCli = new Map<string, ReadonlySet<string>>();

  const parsePreparedCodexConfig = (
    operation: TextGenerationOperation,
    sourceConfigSnapshot: string,
  ): Effect.Effect<CodexTextGenerationConfig, TextGenerationError> =>
    Effect.try({
      try: () => buildCodexTextGenerationConfig(sourceConfigSnapshot),
      catch: (cause) =>
        new TextGenerationError({
          operation,
          detail:
            cause instanceof CodexTextGenerationConfigError
              ? cause.message
              : "The prepared Codex config.toml snapshot could not be parsed safely.",
          cause,
        }),
    });

  const prepareIsolatedCodexHome = (
    operation: TextGenerationOperation,
    authSource: CodexPreparedAuthSource,
    selectedModel: string,
    runOptions: CodexTextGenerationRunOptions,
  ): Effect.Effect<
    {
      readonly homePath: string;
      readonly workDirectoryPath: string;
      readonly tempDirectoryPath: string;
      readonly modelCatalogPath: string;
      readonly authExpiresAtMs: number | undefined;
      readonly authFingerprint: string;
    },
    TextGenerationError,
    FileSystem.FileSystem | Scope.Scope
  > => {
    return Effect.gen(function* () {
      const homesDirectory = codexTextHomesDirectory(tempDir(), serverConfig.stateDir);
      const homePath = yield* Effect.tryPromise({
        try: () => ensurePrivateDirectory(homesDirectory),
        catch: (cause) => cause,
      })
        .pipe(
          Effect.andThen(
            acquireSecureTempDirectory({ directory: homesDirectory, prefix: `${process.pid}-` }),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Failed to create a private isolated Codex home.",
                cause,
              }),
          ),
        );

      const modelCatalogPath = path.join(homePath, "models.json");
      yield* writePrivateFileString(
        modelCatalogPath,
        buildCodexTextGenerationModelCatalog(selectedModel, runOptions),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to write the private text-only Codex model catalog.",
              cause,
            }),
        ),
      );

      const authSnapshot = yield* Effect.try({
        try: () =>
          prepareCodexTextGenerationAuthSnapshot(authSource, homePath, {
            minimumValidityMs: minimumCodexAuthValidityMs(timing),
          }),
        catch: (cause) =>
          new TextGenerationError({
            operation,
            detail:
              cause instanceof CodexTextGenerationAuthError
                ? cause.message
                : "Failed to prepare a private Codex auth snapshot for text generation.",
            ...(cause instanceof CodexWorkspaceTextGenerationError
              ? { reason: "codex-workspace-config-unverified" as const }
              : {}),
            cause,
          }),
      });
      const workDirectoryPath = yield* acquireSecureTempDirectory({
        directory: homePath,
        prefix: "work-",
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to create an empty isolated Codex working directory.",
              cause,
            }),
        ),
      );
      const tempDirectoryPath = yield* acquireSecureTempDirectory({
        directory: homePath,
        prefix: "tmp-",
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to create an isolated Codex temporary directory.",
              cause,
            }),
        ),
      );
      return {
        homePath,
        workDirectoryPath,
        tempDirectoryPath,
        modelCatalogPath,
        authExpiresAtMs: authSnapshot?.expiresAtMs,
        authFingerprint: authSnapshot?.fingerprint ?? "missing",
      };
    });
  };

  /** Everything a run needs from the account and its config, before anything is written or started. */
  const prepareCodexLaunch = ({
    operation,
    cwd,
    codexHomePath,
    model,
    modelSelection,
    providerOptions,
    reasoningEffort,
  }: CodexLaunchInput) =>
    Effect.gen(function* () {
      const workingDirectoryExists = yield* fileSystem.stat(cwd).pipe(
        Effect.map((cwdInfo) => cwdInfo.type === "Directory"),
        Effect.catch(() => Effect.succeed(false)),
      );
      if (!workingDirectoryExists) {
        return yield* new TextGenerationError({
          operation,
          detail: formatMissingCodexWorkingDirectoryError(cwd),
        });
      }
      const platformError = codexTextGenerationPlatformError(process.platform, operation);
      if (platformError) return yield* platformError;
      yield* Effect.try({
        try: assertNoExternalCodexConfigLayers,
        catch: (cause) =>
          new TextGenerationError({
            operation,
            detail:
              cause instanceof CodexTextGenerationConfigError
                ? cause.message
                : "External Codex configuration layers could not be checked safely.",
            cause,
          }),
      });
      const codexBinaryPath = resolveCodexBinaryPath(providerOptions);
      const resolvedCodexHomePath = resolveCodexHomePath(codexHomePath, providerOptions);
      const resolvedCodexAuthHomePath = resolveCodexAuthHomePath(providerOptions);
      const resolvedCodexAccountId = resolveCodexAccountId(providerOptions);
      const accountScoped =
        Boolean(resolvedCodexAccountId) ||
        (modelSelection?.provider === "codex" && modelSelection.instanceId !== "codex");
      const explicitProviderEnvironment = providerOptions?.codex?.environment;
      const trustedProcessEnv = accountScoped
        ? withoutProviderCredentialEnvironment(process.env)
        : { ...process.env };
      const instanceLaunchEnv = {
        ...trustedProcessEnv,
        ...explicitProviderEnvironment,
      };
      const authTracking = yield* Effect.try({
        try: () =>
          prepareCodexAuthTracking({
            env: instanceLaunchEnv,
            ...(explicitProviderEnvironment ? { explicitProviderEnvironment } : {}),
            ...(resolvedCodexHomePath ? { homePath: resolvedCodexHomePath } : {}),
            ...(resolvedCodexAuthHomePath ? { shadowHomePath: resolvedCodexAuthHomePath } : {}),
            ...(resolvedCodexAccountId ? { accountId: resolvedCodexAccountId } : {}),
          }),
        catch: (cause) =>
          new TextGenerationError({
            operation,
            detail:
              cause instanceof Error
                ? cause.message
                : "Codex authentication storage cannot be resolved safely.",
            cause,
          }),
      });
      const isolatedConfig = yield* parsePreparedCodexConfig(
        operation,
        authTracking.sourceConfigSnapshot,
      );
      if (accountScoped) {
        for (const credentialName of isolatedConfig.providerEnvKeys) {
          if (!Object.hasOwn(explicitProviderEnvironment ?? {}, credentialName)) {
            delete instanceLaunchEnv[credentialName];
          }
        }
      }
      const hydratedLaunchEnv = hydrateCodexProviderCredentialEnvironment({
        env: instanceLaunchEnv,
        credentialEnvNames: isolatedConfig.providerEnvKeys,
        trustedEnv: trustedProcessEnv,
        ...(accountScoped ? { readEnvironment: () => ({}) } : {}),
      });
      const selectedModel =
        resolveCodexModel(model, modelSelection) ?? DEFAULT_GIT_TEXT_GENERATION_MODEL;
      const serviceTier = resolveCodexServiceTier(modelSelection);
      const effectiveReasoningEffort = resolveCodexReasoningEffort(reasoningEffort);
      return {
        codexBinaryPath,
        trustedProcessEnv,
        hydratedLaunchEnv,
        authSource: authTracking.authSource,
        isolatedConfig,
        userConfig: authTracking.sourceConfigSnapshot,
        selectedModel,
        serviceTier,
        effectiveReasoningEffort,
      };
    });

  const buildChildEnv = (
    operation: TextGenerationOperation,
    launch: CodexLaunch,
    homePath: string,
    tempDirectoryPath: string,
  ) =>
    Effect.try({
      try: () =>
        buildCodexTextGenerationChildEnv({
          sourceEnv: launch.hydratedLaunchEnv,
          trustedPlatformEnv: launch.trustedProcessEnv,
          isolatedHomePath: homePath,
          isolatedTempPath: tempDirectoryPath,
          providerEnvKeys: launch.isolatedConfig.providerEnvKeys,
          usesAwsCredentials: launch.isolatedConfig.usesAwsCredentials,
          ...(launch.isolatedConfig.awsRegion
            ? { awsRegion: launch.isolatedConfig.awsRegion }
            : {}),
        }),
      catch: (cause) =>
        new TextGenerationError({
          operation,
          detail:
            cause instanceof CodexTextGenerationConfigError
              ? cause.message
              : "Failed to build the isolated Codex child environment.",
          cause,
        }),
    });

  const writeIsolatedCodexConfig = (
    operation: TextGenerationOperation,
    homePath: string,
    content: string,
    modelCatalogPath: string,
    codexVersion: string,
  ) =>
    writePrivateFileString(
      path.join(homePath, "config.toml"),
      buildCodexTextGenerationRuntimeConfig(content, modelCatalogPath, codexVersion),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail: "Failed to write private isolated Codex provider routing.",
            cause,
          }),
      ),
    );

  const residentScope = yield* Effect.scope;
  const resident = yield* makeResidentProcessSlot<ResidentCodex>({
    idleTimeout: CODEX_RESIDENT_IDLE_TIMEOUT,
    isUsable: (process) =>
      process.client.isAlive.pipe(
        Effect.map(
          (alive) =>
            alive &&
            (process.authExpiresAtMs === undefined ||
              process.authExpiresAtMs > Date.now() + minimumCodexAuthValidityMs(timing)),
        ),
      ),
  });

  // A killed server runs no cleanup, so the next one removes the login copies its predecessors left.
  yield* Effect.tryPromise(async () => {
    const homes = codexTextHomesDirectory(tempDir(), serverConfig.stateDir);
    await ensurePrivateDirectory(homes);
    for (const entry of await readdir(homes, { withFileTypes: true })) {
      const owner = /^(\d+)-/.exec(entry.name)?.[1];
      if (!owner || !entry.isDirectory() || isProcessAlive(Number(owner))) continue;
      await rm(nodePath.join(homes, entry.name), { recursive: true, force: true });
    }
  }).pipe(Effect.ignoreCause);

  yield* watchProviderChanges({
    provider: "codex",
    settings: Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService)),
    health: Option.getOrUndefined(yield* Effect.serviceOption(ProviderHealth)),
    onChange: resident.close,
  });

  const requireSameLogin = (
    operation: TextGenerationOperation,
    authSource: CodexPreparedAuthSource,
    expected: string,
  ) =>
    Effect.try({
      try: () => codexAuthSourceFingerprint(authSource),
      catch: (cause) =>
        new TextGenerationError({
          operation,
          detail: "Codex auth.json could not be checked safely.",
          cause,
        }),
    }).pipe(
      Effect.flatMap((current) =>
        current === expected
          ? Effect.void
          : Effect.fail(new TextGenerationError({ operation, detail: CODEX_LOGIN_CHANGED })),
      ),
    );

  /** An app-server with its own home, which lives until the surrounding scope closes. */
  const startResidentCodex = (
    operation: TextGenerationOperation,
    launch: CodexLaunch,
    runOptions: CodexTextGenerationRunOptions,
    authFingerprint: string,
  ) =>
    Effect.gen(function* () {
      const home = yield* prepareIsolatedCodexHome(
        operation,
        launch.authSource,
        launch.selectedModel,
        runOptions,
      );
      if (home.authFingerprint !== authFingerprint) {
        return yield* new TextGenerationError({ operation, detail: CODEX_LOGIN_CHANGED });
      }
      const env = yield* buildChildEnv(operation, launch, home.homePath, home.tempDirectoryPath);
      const codexVersion = yield* verifyCodexTextGenerationVersion(
        operation,
        launch.codexBinaryPath,
        home.workDirectoryPath,
        env,
      ).pipe(Effect.scoped);
      yield* writeIsolatedCodexConfig(
        operation,
        home.homePath,
        withCodexHttpsProvider(launch.isolatedConfig.content, env, codexVersion),
        home.modelCatalogPath,
        codexVersion,
      );
      const stdin = yield* Queue.unbounded<Uint8Array>();
      const child = yield* spawnProviderProcess(
        commandSpawner,
        launch.codexBinaryPath,
        [
          "app-server",
          ...buildCodexTextGenerationCliConfigArgs(
            home.modelCatalogPath,
            codexVersion,
            env,
            rejectedCliConfigKeysByCli.get(`${launch.codexBinaryPath}\u0000${codexVersion}`),
            process.platform,
            launch.userConfig,
          ),
          "--config",
          "thread_unload_delay_secs=0",
        ],
        {
          cwd: home.workDirectoryPath,
          detached: true,
          env,
          killSignal: "SIGKILL",
          stdin: { stream: Stream.fromQueue(stdin) },
        },
      );
      const unconfirmed = Effect.logWarning(
        "resident codex process exit could not be confirmed",
      ).pipe(Effect.as(false));
      // A root that exited first took with it the only proof of which processes were its own.
      const terminate = yield* Effect.cached(
        Effect.tryPromise(() => teardownEffectProcessTree(child)).pipe(
          Effect.flatMap((result) =>
            result.capturedBeforeRootExit === false ? unconfirmed : Effect.succeed(true),
          ),
          Effect.catchCause(() => unconfirmed),
        ),
      );
      yield* Effect.addFinalizer(() => terminate);
      const client = yield* makeCodexAppServerTextClient({
        child,
        stdin,
        cwd: home.workDirectoryPath,
        onUnusable: resident.prune.pipe(Effect.forkIn(residentScope), Effect.asVoid),
        terminate,
      });
      // Codex holds the login in memory from here on, so no copy stays on disk for a crash to leave.
      yield* fileSystem.remove(path.join(home.homePath, "auth.json"), { force: true });
      return { client, authExpiresAtMs: home.authExpiresAtMs };
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.mapError((error) =>
        Schema.is(CodexResidentUnavailableError)(error) ||
        (Schema.is(TextGenerationError)(error) && error.detail === CODEX_LOGIN_CHANGED)
          ? error
          : new CodexResidentUnavailableError({ detail: "The Codex app-server did not start." }),
      ),
    );

  /** A plain-text answer from the resident app-server; fails as unavailable when it cannot serve. */
  const runCodexResident = <E, R>(
    input: CodexLaunchInput & { readonly prompt: string },
    /** Runs the request another way, on the login whose fingerprint it is given. */
    oneShot: (authFingerprint: string) => Effect.Effect<string, E, R>,
  ) =>
    Effect.gen(function* () {
      const launch = yield* prepareCodexLaunch(input);
      const { serviceTier, effectiveReasoningEffort: effort, selectedModel: model } = launch;
      const fastTier =
        serviceTier === "fast" || serviceTier === "ultrafast" ? serviceTier : undefined;
      const env = yield* buildChildEnv(input.operation, launch, "", "");
      const auth = yield* Effect.try({
        try: () => codexAuthSourceFingerprint(launch.authSource),
        catch: (cause) =>
          new TextGenerationError({
            operation: input.operation,
            detail: "Codex auth.json could not be checked safely.",
            cause,
          }),
      });
      const key = JSON.stringify([
        launch.codexBinaryPath,
        model,
        effort,
        fastTier,
        launch.isolatedConfig.content,
        codexSystemProxyOverrides(env, launch.userConfig),
        Object.entries(env).toSorted(([a], [b]) => a.localeCompare(b)),
        auth,
      ]);
      // The time limit runs the request in a child, and a cancel drops how that child ended.
      let stopFailure: Cause.Cause<never> | undefined;
      return yield* resident
        .use(
          key,
          startResidentCodex(
            input.operation,
            launch,
            { reasoningEffort: effort, ...(fastTier ? { serviceTier: fastTier } : {}) },
            auth,
          ),
          (process) =>
            process.client.ask({
              prompt: input.prompt,
              model,
              effort,
              serviceTier: fastTier,
              beforeSend: requireSameLogin(input.operation, launch.authSource, auth),
            }),
        )
        .pipe(
          Effect.catchTag("CodexResidentTurnError", (error) =>
            Effect.fail(
              new TextGenerationError({
                operation: input.operation,
                detail:
                  codexAuthenticationFailureDetail(`ERROR: ${error.detail}`) ??
                  `Codex request failed: ${error.detail}`,
              }),
            ),
          ),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasDies(exit.cause)) {
                stopFailure = exit.cause as Cause.Cause<never>;
              }
            }),
          ),
          Effect.timeoutOrElse({
            duration: timing.requestTimeoutMs,
            onTimeout: () =>
              Effect.fail(
                new TextGenerationError({
                  operation: input.operation,
                  detail: "Codex CLI request timed out.",
                }),
              ),
          }),
          Effect.catchTag("CodexResidentUnavailableError", (error) =>
            Effect.logWarning("resident codex unavailable; running once", {
              detail: error.detail,
            }).pipe(Effect.andThen(oneShot(auth))),
          ),
          Effect.onInterrupt(() => (stopFailure ? Effect.failCause(stopFailure) : Effect.void)),
        );
    });

  const runCodexJson = <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    codexHomePath,
    model,
    modelSelection,
    providerOptions,
    reasoningEffort,
    authFingerprint,
  }: {
    authFingerprint?: string;
    operation: TextGenerationOperation;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    codexHomePath?: string;
    model?: string;
    modelSelection?: BranchNameGenerationInput["modelSelection"];
    providerOptions?: BranchNameGenerationInput["providerOptions"];
    reasoningEffort?: string | undefined;
  }): Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]> =>
    Effect.scoped(
      Effect.gen(function* () {
        const launch = yield* prepareCodexLaunch({
          operation,
          cwd,
          codexHomePath,
          model,
          modelSelection,
          providerOptions,
          reasoningEffort,
        });
        const {
          codexBinaryPath,
          isolatedConfig,
          selectedModel,
          serviceTier,
          effectiveReasoningEffort,
        } = launch;
        const schemaPath = yield* acquireSecureTempFile({
          directory: tempDir(),
          prefix: "synara-codex-schema-",
          content: JSON.stringify(toJsonSchemaObject(outputSchemaJson)),
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Failed to create a private Codex output-schema file.",
                cause,
              }),
          ),
        );
        const outputPath = yield* acquireSecureTempFile({
          directory: tempDir(),
          prefix: "synara-codex-output-",
          content: "",
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Failed to create a private Codex output file.",
                cause,
              }),
          ),
        );
        const isolatedCodexHome = yield* prepareIsolatedCodexHome(
          operation,
          launch.authSource,
          selectedModel,
          {
            reasoningEffort: effectiveReasoningEffort,
            ...(serviceTier === "fast" || serviceTier === "ultrafast" ? { serviceTier } : {}),
          },
        );

        if (
          authFingerprint !== undefined &&
          isolatedCodexHome.authFingerprint !== authFingerprint
        ) {
          return yield* new TextGenerationError({ operation, detail: CODEX_LOGIN_CHANGED });
        }

        const runCodexCommand = Effect.gen(function* () {
          const env = yield* buildChildEnv(
            operation,
            launch,
            isolatedCodexHome.homePath,
            isolatedCodexHome.tempDirectoryPath,
          );
          const codexVersion = yield* verifyCodexTextGenerationVersion(
            operation,
            codexBinaryPath,
            isolatedCodexHome.workDirectoryPath,
            env,
          );
          // Written after the version probe (which does not read it) because some settings are only valid from a given CLI version.
          yield* writeIsolatedCodexConfig(
            operation,
            isolatedCodexHome.homePath,
            isolatedConfig.content,
            isolatedCodexHome.modelCatalogPath,
            codexVersion,
          );
          const cliKey = `${codexBinaryPath}\u0000${codexVersion}`;
          const runAttempt = (rejectedKeys: ReadonlySet<string>) =>
            Effect.gen(function* () {
              const args = [
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "-s",
                "read-only",
                "--model",
                selectedModel,
                ...buildCodexTextGenerationCliConfigArgs(
                  isolatedCodexHome.modelCatalogPath,
                  codexVersion,
                  env,
                  rejectedKeys,
                  process.platform,
                  launch.userConfig,
                ),
                "--config",
                `model_reasoning_effort="${effectiveReasoningEffort}"`,
                // A task that asked for fast speed runs the turn on Codex's faster
                // service tier; without one the CLI keeps its own.
                ...(serviceTier === "fast" || serviceTier === "ultrafast"
                  ? ["--config", `service_tier="${serviceTier}"`]
                  : []),
                "--output-schema",
                schemaPath,
                "--output-last-message",
                outputPath,
                "-",
              ];
              // The snapshot was taken before the version probe and any refused attempt.
              if (authFingerprint !== undefined) {
                yield* requireSameLogin(operation, launch.authSource, authFingerprint);
              }
              const child = yield* spawnProviderProcess(commandSpawner, codexBinaryPath, args, {
                cwd: isolatedCodexHome.workDirectoryPath,
                detached: true,
                env,
                killSignal: "SIGKILL",
                stdin: {
                  stream: Stream.make(new TextEncoder().encode(prompt)),
                },
              }).pipe(
                Effect.mapError((cause) =>
                  normalizeCodexError(
                    codexBinaryPath,
                    operation,
                    cause,
                    "Failed to spawn Codex CLI process",
                  ),
                ),
              );
              return yield* collectCodexChildResult({
                binaryPath: codexBinaryPath,
                child,
                operation,
                timeoutMs: timing.requestTimeoutMs,
                timeoutDetail: "Codex CLI request timed out.",
              });
            }).pipe(Effect.scoped);

          let rejectedKeys = rejectedCliConfigKeysByCli.get(cliKey) ?? new Set<string>();
          let result = yield* runAttempt(rejectedKeys);
          while (result.exitCode !== 0) {
            const rejectedKey = parseDroppableRejectedCodexConfigKey(result.stderr);
            if (rejectedKey === undefined || rejectedKeys.has(rejectedKey)) break;
            rejectedKeys = new Set([...rejectedKeys, rejectedKey]);
            rejectedCliConfigKeysByCli.set(cliKey, rejectedKeys);
            yield* Effect.logWarning("codex text generation dropped a refused --config key", {
              operation,
              codexVersion,
              key: rejectedKey,
            });
            result = yield* runAttempt(rejectedKeys);
          }

          const { exitCode, stdout, stderr } = result;
          if (exitCode !== 0) {
            const stderrDetail = stderr.trim();
            const stdoutDetail = stdout.trim();
            const detail = stderrDetail.length > 0 ? stderrDetail : stdoutDetail;
            return yield* new TextGenerationError({
              operation,
              detail:
                codexAuthenticationFailureDetail(detail) ??
                (detail.length > 0
                  ? `Codex CLI command failed: ${detail}`
                  : `Codex CLI command failed with code ${exitCode}.`),
            });
          }
        });

        const request = Effect.gen(function* () {
          yield* runCodexCommand.pipe(Effect.scoped);

          return yield* fileSystem.readFileString(outputPath).pipe(
            Effect.mapError(
              (cause) =>
                new TextGenerationError({
                  operation,
                  detail: "Failed to read Codex output file.",
                  cause,
                }),
            ),
            Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson))),
            Effect.catchTag("SchemaError", (cause) =>
              Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: "Codex returned invalid structured output.",
                  cause,
                }),
              ),
            ),
          );
        });

        return yield* request;
      }),
    );

  const generateCommitMessage: TextGenerationShape["generateCommitMessage"] = (input) => {
    const wantsBranch = input.includeBranch === true;
    const { prompt, outputSchemaJson } = buildCommitMessagePrompt({
      writingPreferences: input.writingPreferences,
      branch: input.branch,
      stagedSummary: input.stagedSummary,
      stagedPatch: input.stagedPatch,
      includeBranch: wantsBranch,
    });

    return runCodexJson({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      reasoningEffort: settingsTaskReasoningEffort(input.modelSelection),
    }).pipe(
      Effect.map(
        (generated) =>
          ({
            subject: sanitizeCommitSubject(generated.subject),
            body: generated.body.trim(),
            ...("branch" in generated && typeof generated.branch === "string"
              ? { branch: sanitizeFeatureBranchName(generated.branch) }
              : {}),
          }) satisfies CommitMessageGenerationResult,
      ),
    );
  };

  const generatePrContent: TextGenerationShape["generatePrContent"] = (input) => {
    const { prompt, outputSchemaJson } = buildPrContentPrompt({
      writingPreferences: input.writingPreferences,
      baseBranch: input.baseBranch,
      headBranch: input.headBranch,
      commitSummary: input.commitSummary,
      diffSummary: input.diffSummary,
      diffPatch: input.diffPatch,
    });

    return runCodexJson({
      operation: "generatePrContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      reasoningEffort: settingsTaskReasoningEffort(input.modelSelection),
    }).pipe(
      Effect.map(
        (generated) =>
          ({
            title: sanitizePrTitle(generated.title),
            body: generated.body.trim(),
          }) satisfies PrContentGenerationResult,
      ),
    );
  };

  const generateDiffSummary: TextGenerationShape["generateDiffSummary"] = (input) => {
    const { prompt, outputSchemaJson } = buildDiffSummaryPrompt({
      patch: input.patch,
    });

    return runCodexJson({
      operation: "generateDiffSummary",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      reasoningEffort: settingsTaskReasoningEffort(input.modelSelection),
    }).pipe(
      Effect.map(
        (generated) =>
          ({
            summary: sanitizeDiffSummary(generated.summary),
          }) satisfies DiffSummaryGenerationResult,
      ),
    );
  };

  const generateBranchName: TextGenerationShape["generateBranchName"] = (input) => {
    return Effect.gen(function* () {
      const { prompt, outputSchemaJson } = buildBranchNamePrompt({
        message: input.message,
        ...(input.attachments ? { attachments: input.attachments } : {}),
      });

      const generated = yield* runCodexJson({
        operation: "generateBranchName",
        cwd: input.cwd,
        prompt,
        outputSchemaJson,
        ...(input.model ? { model: input.model } : {}),
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      });

      return {
        branch: sanitizeBranchFragment(generated.branch),
      } satisfies BranchNameGenerationResult;
    });
  };

  const generateThreadTitle: TextGenerationShape["generateThreadTitle"] = (input) => {
    return Effect.gen(function* () {
      const { prompt, outputSchemaJson } = buildThreadTitlePrompt({
        message: input.message,
        ...(input.attachments ? { attachments: input.attachments } : {}),
        ...(input.maxWords !== undefined ? { maxWords: input.maxWords } : {}),
      });

      const generated = yield* runCodexJson({
        operation: "generateThreadTitle",
        cwd: input.cwd,
        prompt,
        outputSchemaJson,
        ...(input.model ? { model: input.model } : {}),
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      });

      return {
        title: sanitizeGeneratedThreadTitle(generated.title, input.maxWords),
      } satisfies ThreadTitleGenerationResult;
    });
  };

  const generateThreadRecap: TextGenerationShape["generateThreadRecap"] = (input) => {
    const { prompt, outputSchemaJson } = buildThreadRecapPrompt({
      ...(input.previousRecap ? { previousRecap: input.previousRecap } : {}),
      newMaterial: input.newMaterial,
      ...(input.currentState ? { currentState: input.currentState } : {}),
    });

    return runCodexJson({
      operation: "generateThreadRecap",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    }).pipe(
      Effect.map(
        (generated) =>
          ({
            recap: sanitizeThreadRecap(generated.recap, input.previousRecap),
          }) satisfies ThreadRecapGenerationResult,
      ),
    );
  };

  const generateComposerPrediction: TextGenerationShape["generateComposerPrediction"] = (input) => {
    const { prompt, outputSchemaJson } = buildComposerPredictionPrompt({
      conversation: input.conversation,
    });

    return runCodexJson({
      operation: "generateComposerPrediction",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      reasoningEffort: getModelSelectionStringOptionValue(input.modelSelection, "reasoningEffort"),
    }).pipe(
      Effect.map(
        (generated) =>
          ({
            suggestion: sanitizeComposerPrediction(generated.suggestion),
          }) satisfies ComposerPredictionGenerationResult,
      ),
    );
  };

  const generateProjectDigest: TextGenerationShape["generateProjectDigest"] = (input) => {
    const { prompt, outputSchemaJson } = buildProjectDigestPrompt({
      ...(input.previousSummary ? { previousSummary: input.previousSummary } : {}),
      activity: input.activity,
      coverage: input.coverage,
      pinnedFocus: input.pinnedFocus,
    });
    return runCodexJson({
      operation: "generateProjectDigest",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  };

  const generateAutomationIntent: TextGenerationShape["generateAutomationIntent"] = (input) => {
    const { prompt, outputSchemaJson } = buildAutomationIntentPrompt({
      message: input.message,
      ...(input.defaultMode ? { defaultMode: input.defaultMode } : {}),
      nowIso: input.nowIso,
    });

    return runCodexJson({
      operation: "generateAutomationIntent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  };

  const evaluateAutomationCompletion: TextGenerationShape["evaluateAutomationCompletion"] = (
    input,
  ) => {
    const { prompt, outputSchemaJson } = buildAutomationCompletionEvaluationPrompt(input);

    return runCodexJson({
      operation: "evaluateAutomationCompletion",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  };

  const generateTextTask: TextGenerationShape["generateTextTask"] = (input) => {
    const routing = {
      operation: "generateTextTask" as const,
      cwd: input.cwd,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      reasoningEffort: settingsTaskReasoningEffort(input.modelSelection),
    };
    const { prompt, outputSchemaJson } = buildTextTaskPrompt({ prompt: input.prompt });
    const oneShot = (authFingerprint?: string) =>
      runCodexJson({
        ...routing,
        prompt,
        outputSchemaJson,
        ...(authFingerprint ? { authFingerprint } : {}),
      }).pipe(Effect.map((generated) => generated.text));
    return (
      input.purpose === "synonyms"
        ? runCodexResident(
            { ...routing, prompt: buildPlainTextTaskPrompt({ prompt: input.prompt }) },
            oneShot,
          )
        : oneShot()
    ).pipe(Effect.map((text) => ({ text: text.trim() })));
  };

  const extractMemoryNotes: TextGenerationShape["extractMemoryNotes"] = (input) => {
    const { prompt, outputSchemaJson } = buildMemoryNotesExtractionPrompt(input);
    return runCodexJson({
      operation: "extractMemoryNotes",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  };

  return {
    generateCommitMessage,
    generatePrContent,
    generateDiffSummary,
    generateBranchName,
    generateThreadTitle,
    generateThreadRecap,
    generateComposerPrediction,
    generateProjectDigest,
    generateAutomationIntent,
    evaluateAutomationCompletion,
    generateTextTask,
    extractMemoryNotes,
  } satisfies TextGenerationShape;
});

function resolveCodexBinaryPath(
  providerOptions: BranchNameGenerationInput["providerOptions"] | undefined,
): string {
  return providerOptions?.codex?.binaryPath?.trim() || "codex";
}

function resolveCodexHomePath(
  codexHomePath: string | undefined,
  providerOptions: BranchNameGenerationInput["providerOptions"] | undefined,
): string | undefined {
  // The routed instance home wins: the legacy top-level codexHomePath is the global default and must not override a selected account's home.
  const resolved = providerOptions?.codex?.homePath?.trim() || codexHomePath?.trim();
  return resolved && resolved.length > 0 ? resolved : undefined;
}

function resolveCodexAuthHomePath(
  providerOptions: BranchNameGenerationInput["providerOptions"] | undefined,
): string | undefined {
  const resolved = providerOptions?.codex?.shadowHomePath?.trim();
  return resolved && resolved.length > 0 ? resolved : undefined;
}

function resolveCodexAccountId(
  providerOptions: BranchNameGenerationInput["providerOptions"] | undefined,
): string | undefined {
  const resolved = providerOptions?.codex?.accountId?.trim();
  return resolved && resolved.length > 0 ? resolved : undefined;
}

const CODEX_REASONING_EFFORT_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/iu;

/**
 * The effort a Settings task (Git writing, proofreading) chose in its model
 * selection. Chat-owned operations (titles, recaps, branch names) run on the
 * chat's own selection and keep the Git-writing default instead.
 */
function settingsTaskReasoningEffort(
  modelSelection: BranchNameGenerationInput["modelSelection"] | undefined,
): string | undefined {
  return modelSelection?.provider === "codex"
    ? getModelSelectionStringOptionValue(modelSelection, "reasoningEffort")
    : undefined;
}

// The value is interpolated into a TOML string passed on the command line, so
// anything but a plain effort identifier falls back to the Git-writing default.
function resolveCodexReasoningEffort(reasoningEffort: string | undefined): string {
  const trimmed = reasoningEffort?.trim();
  return trimmed && CODEX_REASONING_EFFORT_PATTERN.test(trimmed)
    ? trimmed
    : DEFAULT_GIT_TEXT_GENERATION_REASONING_EFFORT;
}

function resolveCodexModel(
  model: string | undefined,
  modelSelection: BranchNameGenerationInput["modelSelection"] | undefined,
): string | undefined {
  return modelSelection?.provider === "codex" ? modelSelection.model : model;
}

export const CodexTextGenerationServiceLive = Layer.effect(
  CodexTextGeneration,
  makeCodexTextGeneration,
);

export const CodexTextGenerationLive = Layer.effect(TextGeneration, makeCodexTextGeneration);

export function makeCodexTextGenerationLive(timing: CodexTextGenerationTiming) {
  return Layer.effect(
    TextGeneration,
    makeCodexTextGeneration.pipe(Effect.provideService(CodexTextGenerationTimingConfig, timing)),
  );
}
