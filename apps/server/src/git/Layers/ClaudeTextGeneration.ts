import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Schema,
  Scope,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import type { ServerProviderStatus, ServerSettings } from "@synara/contracts";
import { sanitizeGeneratedThreadTitle } from "@synara/shared/chatThreads";
import { supportsPosixPermissions } from "@synara/shared/filesystemPlatform";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@synara/shared/git";
import { getModelSelectionStringOptionValue, resolveApiModelId } from "@synara/shared/model";

import { TextGenerationError } from "../Errors.ts";
import {
  ClaudeTextGeneration,
  type CommitMessageGenerationResult,
  type DiffSummaryGenerationResult,
  type PrContentGenerationResult,
  type TextGenerationOperation,
  type TextGenerationShape,
  type ThreadRecapGenerationResult,
} from "../Services/TextGeneration.ts";
import {
  buildAutomationCompletionEvaluationPrompt,
  buildMemoryNotesExtractionPrompt,
  buildAutomationIntentPrompt,
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildComposerPredictionPrompt,
  buildDiffSummaryPrompt,
  buildPrContentPrompt,
  buildProjectDigestPrompt,
  buildPlainTextTaskPrompt,
  buildTextTaskPrompt,
  buildThreadRecapPrompt,
  buildThreadTitlePrompt,
  sanitizeCommitSubject,
  sanitizeComposerPrediction,
  sanitizeDiffSummary,
  sanitizePrTitle,
  sanitizeThreadRecap,
  toJsonSchemaObject,
} from "../textGenerationShared.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { CLAUDE_SPARE_IDLE_TIMEOUT, makeSpareProcessSlot } from "../claudeSpareProcess.ts";
import { spawnProviderProcess } from "../../platform/effectProcessRuntime.ts";
import { forceTeardownEffectProcessTree } from "../../platform/supervisedProcessTeardown.ts";
import {
  checkClaudeChatIdentity,
  isDefaultClaudeIdentityRoute,
  SYNARA_CLAUDE_CHAT_ENV,
} from "../../provider/claudeChatIdentity.ts";
import { buildClaudeInstanceProcessEnv } from "../../provider/claudeEnvironment.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";

const CLAUDE_TIMEOUT_MS = 180_000;
const CLAUDE_SAFE_MODE_ENV_KEY = "CLAUDE_CODE_SAFE_MODE";
const CLAUDE_AUXILIARY_SYSTEM_PROMPT =
  "You are a concise structured-output generator. Follow the user prompt and return only valid JSON matching the requested schema.";

const CLAUDE_PLAIN_TEXT_SYSTEM_PROMPT =
  "You are a concise text assistant. Follow the user prompt and return only the answer.";

// How long a process that already answered may take to exit on its own.
const CLAUDE_EXIT_GRACE = "10 seconds";

const CLAUDE_AUXILIARY_SESSION_NAME = "Synara text generation";

const ClaudeOutputEnvelope = Schema.Struct({
  structured_output: Schema.Unknown,
});

interface ClaudeResult {
  readonly type: "result";
  readonly subtype?: string;
  readonly is_error?: boolean;
  readonly result?: string;
}

function findClaudeResult(output: string): ClaudeResult | undefined {
  for (const line of output.split("\n")) {
    if (!line.includes('"result"')) continue;
    try {
      const value = JSON.parse(line) as ClaudeResult | null;
      if (value?.type === "result") return value;
    } catch {
      // A line still being written.
    }
  }
  return undefined;
}

const isClaudeSuccess = (result: ClaudeResult) =>
  result.subtype === "success" && result.is_error !== true;

interface ClaudeLaunch {
  readonly binaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly model: string;
  readonly effort: string | undefined;
  readonly instanceId: string | undefined;
  readonly providerOptions: Parameters<
    TextGenerationShape["generateThreadTitle"]
  >[0]["providerOptions"];
  /** Undefined asks for a plain-text reply, sent to stdin once the process is wanted. */
  readonly jsonSchema: string | undefined;
}

function normalizeClaudeError(
  binaryPath: string,
  operation: TextGenerationOperation,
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
      lower.includes("enoent")
    ) {
      return new TextGenerationError({
        operation,
        detail: `Claude CLI (${binaryPath}) is required but not available.`,
        cause: error,
      });
    }
    return new TextGenerationError({
      operation,
      detail: `${fallback}: ${error.message}`,
      cause: error,
    });
  }
  return new TextGenerationError({ operation, detail: fallback, cause: error });
}

function collectClaudeChildWithInterruptKill<A, E>(
  effect: Effect.Effect<A, E>,
  child: ChildProcessSpawner.ChildProcessHandle,
): Effect.Effect<A, E> {
  return Effect.acquireUseRelease(Effect.forkDetach(effect), Fiber.join, (fiber, exit) =>
    Effect.gen(function* () {
      if (exit._tag === "Failure") {
        // The detached collector is not interrupted with its caller; kill the tree first so pipe-holding descendants cannot block reader teardown.
        yield* Effect.tryPromise(() => forceTeardownEffectProcessTree(child)).pipe(Effect.ignore);
      }
      yield* Fiber.interrupt(fiber).pipe(Effect.timeoutOption("2 seconds"), Effect.ignore);
    }).pipe(Effect.ignore),
  );
}

function resolveClaudeBinaryPath(input: {
  readonly providerOptions?: Parameters<
    TextGenerationShape["generateThreadTitle"]
  >[0]["providerOptions"];
}): string {
  return input.providerOptions?.claudeAgent?.binaryPath?.trim() || "claude";
}

function resolveClaudeEnvironment(input: {
  readonly providerOptions?: Parameters<
    TextGenerationShape["generateThreadTitle"]
  >[0]["providerOptions"];
  readonly homeDir: string;
  readonly isolationRootDir: string;
  readonly providerInstanceId?: string;
}): NodeJS.ProcessEnv {
  const claudeOptions = input.providerOptions?.claudeAgent;
  return buildClaudeInstanceProcessEnv(claudeOptions?.homePath, claudeOptions?.environment, {
    homeDir: input.homeDir,
    isolationRootDir: input.isolationRootDir,
    ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
  });
}

function resolveClaudeEffort(
  modelSelection: Parameters<TextGenerationShape["generateThreadTitle"]>[0]["modelSelection"],
): string | undefined {
  const effort = getModelSelectionStringOptionValue(modelSelection, "effort")?.trim();
  if (!effort || effort === "ultrathink") {
    return undefined;
  }
  return effort === "ultracode" ? "xhigh" : effort;
}

const makeClaudeTextGeneration = Effect.gen(function* () {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig;
  const providerHealth = Option.getOrUndefined(yield* Effect.serviceOption(ProviderHealth));

  const readStreamAsString = <E>(
    operation: TextGenerationOperation,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail: "Failed to collect Claude CLI process output.",
            cause,
          }),
      ),
    );

  const serviceScope = yield* Effect.scope;
  const spare = yield* makeSpareProcessSlot<ChildProcessSpawner.ChildProcessHandle>({
    idleTimeout: CLAUDE_SPARE_IDLE_TIMEOUT,
    isAlive: (child) => child.isRunning.pipe(Effect.orElseSucceed(() => false)),
  });

  const claudeAccounts = (statuses: ReadonlyArray<ServerProviderStatus>) =>
    JSON.stringify(
      statuses
        .filter((status) => status.provider === "claudeAgent")
        .map((status) => [
          status.instanceId,
          status.accountEmail,
          status.authType,
          status.authStatus,
        ]),
    );
  const spareSettings = (settings: ServerSettings) =>
    JSON.stringify([
      settings.providers,
      settings.providerInstances,
      settings.synonymsModelSelection,
      settings.proofreadModelSelection,
      settings.textGenerationModelSelection,
    ]);
  const settingsService = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  let spareStartedFor: { settings: string | undefined; accounts: string | undefined } | undefined;
  if (settingsService) {
    const changes = yield* settingsService.subscribeChanges;
    yield* changes.pipe(
      Stream.runForEach((settings) =>
        spareStartedFor && spareStartedFor.settings !== spareSettings(settings)
          ? spare.close
          : Effect.void,
      ),
      Effect.forkIn(serviceScope),
    );
  }
  if (providerHealth?.streamChanges) {
    yield* providerHealth.streamChanges.pipe(
      Stream.runForEach((statuses) =>
        spareStartedFor && spareStartedFor.accounts !== claudeAccounts(statuses)
          ? spare.close
          : Effect.void,
      ),
      Effect.forkIn(serviceScope),
    );
  }

  /** Starts a Claude process that lives until the surrounding scope closes. */
  const startClaudeProcess = (
    operation: TextGenerationOperation,
    launch: ClaudeLaunch,
    prompt: string | undefined,
  ) =>
    Effect.gen(function* () {
      const env = { ...launch.env };
      const isolatedCwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "synara-claude-text-" })
        .pipe(
          Effect.tap((directory) =>
            supportsPosixPermissions() ? fileSystem.chmod(directory, 0o700) : Effect.void,
          ),
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Failed to create the isolated Claude CLI workspace.",
                cause,
              }),
          ),
        );
      env.PWD = isolatedCwd;
      const synaraIdentity = isDefaultClaudeIdentityRoute({
        instanceId: launch.instanceId,
        options: launch.providerOptions?.claudeAgent,
      })
        ? yield* checkClaudeChatIdentity(env, isolatedCwd, {}, providerHealth)
        : false;
      if (synaraIdentity) Object.assign(env, SYNARA_CLAUDE_CHAT_ENV);
      const plainText = launch.jsonSchema === undefined;
      const settings = {
        // A plain-text reply is wanted at typing speed.
        ...(plainText ? { alwaysThinkingEnabled: false } : {}),
        ...(synaraIdentity ? { autoDreamEnabled: false } : {}),
      };
      const args = [
        "-p",
        "--safe-mode",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        // Stream-json input is what lets the CLI start and wait for its prompt.
        ...(launch.jsonSchema === undefined
          ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
          : ["--output-format", "json", "--json-schema", launch.jsonSchema]),
        "--model",
        launch.model,
        ...(launch.effort ? ["--effort", launch.effort] : []),
        // Replace the default coding-agent system prompt so side calls (titles, branches, predictions) skip thousands of unused tokens.
        "--system-prompt",
        plainText ? CLAUDE_PLAIN_TEXT_SYSTEM_PROMPT : CLAUDE_AUXILIARY_SYSTEM_PROMPT,
        // No tools: untrusted diff or thread content must not prompt-inject workspace reads or edits.
        "--tools",
        "",
        // Outside SDK entrypoints Claude Code makes an extra naming request and may consolidate memory; a fixed name and setting prevent it.
        ...(synaraIdentity ? ["--name", CLAUDE_AUXILIARY_SESSION_NAME] : []),
        ...(Object.keys(settings).length > 0 ? ["--settings", JSON.stringify(settings)] : []),
      ];
      return yield* spawnProviderProcess(commandSpawner, launch.binaryPath, args, {
        cwd: isolatedCwd,
        env,
        // SIGKILL avoids waiting forever when a CLI or descendant ignores SIGTERM; generation has no state to preserve.
        killSignal: "SIGKILL",
        ...(prompt === undefined
          ? {}
          : { stdin: { stream: Stream.make(new TextEncoder().encode(prompt)) } }),
      }).pipe(
        Effect.mapError((cause) =>
          normalizeClaudeError(
            launch.binaryPath,
            operation,
            cause,
            "Failed to spawn Claude CLI process",
          ),
        ),
      );
    });

  /**
   * Returns the CLI's output as soon as it holds a successful result; the
   * process takes about another second to exit and is reaped behind the caller.
   */
  const readClaudeOutput = (
    operation: TextGenerationOperation,
    binaryPath: string,
    child: ChildProcessSpawner.ChildProcessHandle,
    processScope: Scope.Scope,
    input: string | undefined,
  ) =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<string>();
      let seen = "";
      const stdout = child.stdout.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => {
          seen += chunk;
          const result = findClaudeResult(seen);
          return result && isClaudeSuccess(result) ? Deferred.succeed(answered, seen) : Effect.void;
        }),
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to collect Claude CLI process output.",
              cause,
            }),
        ),
        Effect.map(() => seen),
      );
      const finished = yield* Effect.all(
        [
          stdout,
          readStreamAsString(operation, child.stderr),
          child.exitCode.pipe(
            Effect.map((value) => Number(value)),
            Effect.mapError((cause) =>
              normalizeClaudeError(
                binaryPath,
                operation,
                cause,
                "Failed to read Claude CLI exit code",
              ),
            ),
          ),
          // A write to a process that already died is reported by its exit.
          input === undefined
            ? Effect.void
            : Stream.make(new TextEncoder().encode(input)).pipe(
                Stream.run(child.stdin),
                Effect.ignore,
              ),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.forkIn(processScope));
      return yield* Effect.raceFirst(
        Deferred.await(answered).pipe(
          Effect.map((output) => ({ stdout: output, stderr: "", exitCode: 0 })),
        ),
        Fiber.join(finished).pipe(
          Effect.map(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode })),
        ),
      );
    });

  const reapClaudeProcess = (
    child: ChildProcessSpawner.ChildProcessHandle,
    scope: Scope.Closeable,
  ) =>
    child.isRunning.pipe(
      Effect.orElseSucceed(() => true),
      Effect.flatMap((running) =>
        running
          ? child.exitCode.pipe(
              Effect.timeoutOption(CLAUDE_EXIT_GRACE),
              Effect.flatMap((exited) =>
                Option.isSome(exited)
                  ? Effect.void
                  : Effect.tryPromise(() => forceTeardownEffectProcessTree(child)),
              ),
              Effect.ignore,
              Effect.ensuring(Scope.close(scope, Exit.void)),
              Effect.forkIn(serviceScope),
            )
          : Scope.close(scope, Exit.void),
      ),
    );

  /** One prompt, one process: a fresh one, or the spare that has read nothing yet. */
  const runClaude = (
    operation: TextGenerationOperation,
    launch: ClaudeLaunch,
    prompt: string,
    spareKey?: string,
  ) => {
    const plainText = launch.jsonSchema === undefined;
    return Effect.acquireUseRelease(
      Effect.gen(function* () {
        const waiting = spareKey === undefined ? null : yield* spare.take(spareKey);
        if (waiting) return waiting;
        const scope = yield* Scope.fork(serviceScope);
        const process = yield* startClaudeProcess(
          operation,
          launch,
          plainText ? undefined : prompt,
        ).pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        );
        return { process, scope };
      }),
      ({ process: child, scope }) =>
        collectClaudeChildWithInterruptKill(
          readClaudeOutput(
            operation,
            launch.binaryPath,
            child,
            scope,
            plainText
              ? `${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`
              : undefined,
          ),
          child,
        ),
      ({ process: child, scope }, exit) =>
        Exit.isSuccess(exit) && exit.value.exitCode === 0
          ? reapClaudeProcess(child, scope)
          : Scope.close(scope, Exit.void),
    ).pipe(
      Effect.flatMap(({ stdout, stderr, exitCode }) => {
        const result = findClaudeResult(stdout);
        if (exitCode === 0 && (!plainText || (result && isClaudeSuccess(result)))) {
          return Effect.succeed(stdout);
        }
        const detail = stderr.trim() || (plainText ? result?.result?.trim() : stdout.trim()) || "";
        return Effect.fail(
          new TextGenerationError({
            operation,
            detail:
              detail.length > 0
                ? `Claude CLI command failed: ${detail}`
                : `Claude CLI command failed with code ${exitCode}.`,
          }),
        );
      }),
    );
  };

  const prepareClaudeLaunch = (input: {
    readonly modelSelection: NonNullable<
      Parameters<TextGenerationShape["generateThreadTitle"]>[0]["modelSelection"]
    >;
    readonly providerOptions?: ClaudeLaunch["providerOptions"];
    readonly jsonSchema: string | undefined;
  }): ClaudeLaunch => {
    const { modelSelection, providerOptions } = input;
    const env = resolveClaudeEnvironment({
      providerOptions,
      homeDir: serverConfig.homeDir,
      isolationRootDir: serverConfig.stateDir,
      ...(modelSelection.instanceId ? { providerInstanceId: modelSelection.instanceId } : {}),
    });
    // The env switch is defense in depth alongside --safe-mode; binaries predating it must reject rather than run with customizations.
    env[CLAUDE_SAFE_MODE_ENV_KEY] = "1";
    return {
      binaryPath: resolveClaudeBinaryPath({ providerOptions }),
      env,
      model: resolveApiModelId(modelSelection),
      effort: resolveClaudeEffort(modelSelection),
      instanceId: modelSelection.instanceId,
      providerOptions,
      jsonSchema: input.jsonSchema,
    };
  };

  const withClaudeTimeout = <A, E, R>(
    operation: TextGenerationOperation,
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      Effect.timeoutOption(CLAUDE_TIMEOUT_MS),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({ operation, detail: "Claude CLI request timed out." }),
            ),
          onSome: (value) => Effect.succeed(value),
        }),
      ),
    );

  const runClaudeJson = <S extends Schema.Top>({
    operation,
    prompt,
    outputSchemaJson,
    modelSelection,
    providerOptions,
  }: {
    operation: TextGenerationOperation;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: NonNullable<
      Parameters<TextGenerationShape["generateThreadTitle"]>[0]["modelSelection"]
    >;
    providerOptions?: ClaudeLaunch["providerOptions"];
  }): Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]> =>
    Effect.gen(function* () {
      const launch = prepareClaudeLaunch({
        modelSelection,
        providerOptions,
        jsonSchema: JSON.stringify(toJsonSchemaObject(outputSchemaJson)),
      });
      const stdout = yield* runClaude(operation, launch, prompt);
      // Either the single JSON object of a finished run, or the line holding it.
      const result = findClaudeResult(stdout);
      const envelope = yield* Schema.decodeEffect(Schema.fromJsonString(ClaudeOutputEnvelope))(
        result ? JSON.stringify(result) : stdout,
      ).pipe(
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Claude CLI returned unexpected output format.",
              cause,
            }),
          ),
        ),
      );
      return yield* Schema.decodeEffect(outputSchemaJson)(envelope.structured_output).pipe(
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Claude returned invalid structured output.",
              cause,
            }),
          ),
        ),
      );
    }).pipe((effect) => withClaudeTimeout(operation, effect));

  /** A plain-text answer, from the spare process when one matches this account and model. */
  const runClaudePlainText = (input: {
    readonly prompt: string;
    readonly modelSelection: Parameters<typeof prepareClaudeLaunch>[0]["modelSelection"];
    readonly providerOptions?: ClaudeLaunch["providerOptions"];
  }) =>
    Effect.gen(function* () {
      const operation = "generateTextTask";
      const launch = prepareClaudeLaunch({
        modelSelection: input.modelSelection,
        providerOptions: input.providerOptions,
        jsonSchema: undefined,
      });
      const accounts = providerHealth
        ? claudeAccounts(yield* providerHealth.getStatuses)
        : undefined;
      const settings = settingsService
        ? yield* settingsService.getSettings.pipe(
            Effect.map(spareSettings),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
      const key = JSON.stringify([
        launch.binaryPath,
        launch.model,
        launch.effort,
        launch.instanceId,
        Object.entries(launch.env).toSorted(([a], [b]) => a.localeCompare(b)),
        accounts,
      ]);
      const since = yield* spare.generation;
      const stdout = yield* runClaude(operation, launch, input.prompt, key);
      spareStartedFor = { settings, accounts };
      yield* spare
        .refill(key, since, startClaudeProcess(operation, launch, undefined))
        .pipe(Effect.ignore, Effect.forkIn(serviceScope));
      return findClaudeResult(stdout)?.result ?? "";
    }).pipe((effect) => withClaudeTimeout("generateTextTask", effect));

  const requireClaudeModelSelection = (
    operation: TextGenerationOperation,
    modelSelection: Parameters<TextGenerationShape["generateThreadTitle"]>[0]["modelSelection"],
  ) =>
    modelSelection?.provider === "claudeAgent"
      ? Effect.succeed(modelSelection)
      : Effect.fail(
          new TextGenerationError({
            operation,
            detail: "Invalid Claude model selection.",
          }),
        );

  const generateCommitMessage: TextGenerationShape["generateCommitMessage"] = Effect.fn(
    "ClaudeTextGeneration.generateCommitMessage",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateCommitMessage",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildCommitMessagePrompt({
      writingPreferences: input.writingPreferences,
      branch: input.branch,
      stagedSummary: input.stagedSummary,
      stagedPatch: input.stagedPatch,
      includeBranch: input.includeBranch === true,
    });
    const generated = yield* runClaudeJson({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    } satisfies CommitMessageGenerationResult;
  });

  const generatePrContent: TextGenerationShape["generatePrContent"] = Effect.fn(
    "ClaudeTextGeneration.generatePrContent",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generatePrContent",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildPrContentPrompt({
      writingPreferences: input.writingPreferences,
      baseBranch: input.baseBranch,
      headBranch: input.headBranch,
      commitSummary: input.commitSummary,
      diffSummary: input.diffSummary,
      diffPatch: input.diffPatch,
    });
    const generated = yield* runClaudeJson({
      operation: "generatePrContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return {
      title: sanitizePrTitle(generated.title),
      body: generated.body.trim(),
    } satisfies PrContentGenerationResult;
  });

  const generateDiffSummary: TextGenerationShape["generateDiffSummary"] = Effect.fn(
    "ClaudeTextGeneration.generateDiffSummary",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateDiffSummary",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildDiffSummaryPrompt({ patch: input.patch });
    const generated = yield* runClaudeJson({
      operation: "generateDiffSummary",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return {
      summary: sanitizeDiffSummary(generated.summary),
    } satisfies DiffSummaryGenerationResult;
  });

  const generateBranchName: TextGenerationShape["generateBranchName"] = Effect.fn(
    "ClaudeTextGeneration.generateBranchName",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateBranchName",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildBranchNamePrompt({
      message: input.message,
      ...(input.attachments ? { attachments: input.attachments } : {}),
    });
    const generated = yield* runClaudeJson({
      operation: "generateBranchName",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return { branch: sanitizeBranchFragment(generated.branch) };
  });

  const generateThreadTitle: TextGenerationShape["generateThreadTitle"] = Effect.fn(
    "ClaudeTextGeneration.generateThreadTitle",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateThreadTitle",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildThreadTitlePrompt({
      message: input.message,
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.maxWords !== undefined ? { maxWords: input.maxWords } : {}),
    });
    const generated = yield* runClaudeJson({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return { title: sanitizeGeneratedThreadTitle(generated.title, input.maxWords) };
  });

  const generateThreadRecap: TextGenerationShape["generateThreadRecap"] = Effect.fn(
    "ClaudeTextGeneration.generateThreadRecap",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateThreadRecap",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildThreadRecapPrompt({
      ...(input.previousRecap ? { previousRecap: input.previousRecap } : {}),
      newMaterial: input.newMaterial,
      ...(input.currentState ? { currentState: input.currentState } : {}),
    });
    const generated = yield* runClaudeJson({
      operation: "generateThreadRecap",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return {
      recap: sanitizeThreadRecap(generated.recap, input.previousRecap),
    } satisfies ThreadRecapGenerationResult;
  });

  const generateComposerPrediction: TextGenerationShape["generateComposerPrediction"] = Effect.fn(
    "ClaudeTextGeneration.generateComposerPrediction",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateComposerPrediction",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildComposerPredictionPrompt({
      conversation: input.conversation,
    });
    const generated = yield* runClaudeJson({
      operation: "generateComposerPrediction",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return { suggestion: sanitizeComposerPrediction(generated.suggestion) };
  });

  const generateProjectDigest: TextGenerationShape["generateProjectDigest"] = Effect.fn(
    "ClaudeTextGeneration.generateProjectDigest",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateProjectDigest",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildProjectDigestPrompt({
      ...(input.previousSummary ? { previousSummary: input.previousSummary } : {}),
      activity: input.activity,
      coverage: input.coverage,
      pinnedFocus: input.pinnedFocus,
    });
    return yield* runClaudeJson({
      operation: "generateProjectDigest",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  });

  const generateAutomationIntent: TextGenerationShape["generateAutomationIntent"] = Effect.fn(
    "ClaudeTextGeneration.generateAutomationIntent",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateAutomationIntent",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildAutomationIntentPrompt({
      message: input.message,
      ...(input.defaultMode ? { defaultMode: input.defaultMode } : {}),
      nowIso: input.nowIso,
    });
    return yield* runClaudeJson({
      operation: "generateAutomationIntent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  });

  const evaluateAutomationCompletion: TextGenerationShape["evaluateAutomationCompletion"] =
    Effect.fn("ClaudeTextGeneration.evaluateAutomationCompletion")(function* (input) {
      const modelSelection = yield* requireClaudeModelSelection(
        "evaluateAutomationCompletion",
        input.modelSelection,
      );
      const { prompt, outputSchemaJson } = buildAutomationCompletionEvaluationPrompt(input);
      return yield* runClaudeJson({
        operation: "evaluateAutomationCompletion",
        cwd: input.cwd,
        prompt,
        outputSchemaJson,
        modelSelection,
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      });
    });

  const generateTextTask: TextGenerationShape["generateTextTask"] = Effect.fn(
    "ClaudeTextGeneration.generateTextTask",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "generateTextTask",
      input.modelSelection,
    );
    if (input.purpose === "synonyms") {
      const text = yield* runClaudePlainText({
        prompt: buildPlainTextTaskPrompt({ prompt: input.prompt }),
        modelSelection,
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      });
      return { text: text.trim() };
    }
    const { prompt, outputSchemaJson } = buildTextTaskPrompt({ prompt: input.prompt });
    const generated = yield* runClaudeJson({
      operation: "generateTextTask",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
    return { text: generated.text.trim() };
  });

  const extractMemoryNotes: TextGenerationShape["extractMemoryNotes"] = Effect.fn(
    "ClaudeTextGeneration.extractMemoryNotes",
  )(function* (input) {
    const modelSelection = yield* requireClaudeModelSelection(
      "extractMemoryNotes",
      input.modelSelection,
    );
    const { prompt, outputSchemaJson } = buildMemoryNotesExtractionPrompt(input);
    return yield* runClaudeJson({
      operation: "extractMemoryNotes",
      cwd: input.cwd,
      prompt,
      outputSchemaJson,
      modelSelection,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
    });
  });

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

export const ClaudeTextGenerationServiceLive = Layer.effect(
  ClaudeTextGeneration,
  makeClaudeTextGeneration,
);
