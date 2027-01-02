import { ServiceMap } from "effect";
import type { Effect } from "effect";
import type {
  AutomationMode,
  ChatAttachment,
  ModelSelection,
  ProviderStartOptions,
  ServerGenerateAutomationIntentResult,
  SourceControlWritingStyle,
} from "@synara/contracts";

import type { TextGenerationError } from "../Errors.ts";

export interface SourceControlWritingPreferences {
  readonly style: SourceControlWritingStyle;
  readonly customInstructions: string;
  readonly recentCommitSubjects: readonly string[];
  readonly recentPrTitles: readonly string[];
}

export interface CommitMessageGenerationInput {
  writingPreferences?: SourceControlWritingPreferences;
  cwd: string;
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  codexHomePath?: string;
  includeBranch?: boolean;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface CommitMessageGenerationResult {
  subject: string;
  body: string;
  branch?: string | undefined;
}

export interface PrContentGenerationInput {
  writingPreferences?: SourceControlWritingPreferences;
  cwd: string;
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  prTemplate?: string | undefined;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface PrContentGenerationResult {
  title: string;
  body: string;
}

export interface DiffSummaryGenerationInput {
  cwd: string;
  patch: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface DiffSummaryGenerationResult {
  summary: string;
}

export interface BranchNameGenerationInput {
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface ThreadTitleGenerationInput {
  cwd: string;
  message: string;
  context?: "conversation";
  maxWords?: number;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface ThreadTitleGenerationResult {
  title: string;
}

export interface ThreadRecapGenerationInput {
  cwd: string;
  previousRecap?: string | undefined;
  newMaterial: string;
  currentState?: string | undefined;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface ThreadRecapGenerationResult {
  recap: string;
}

export interface ComposerPredictionGenerationInput {
  cwd: string;
  conversation: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface ComposerPredictionGenerationResult {
  suggestion: string | null;
}

export interface AutomationIntentGenerationInput {
  cwd: string;
  message: string;
  defaultMode?: AutomationMode;
  nowIso: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export type AutomationIntentGenerationResult = ServerGenerateAutomationIntentResult;

/** A host-owned request answered in one tool-less turn (Lattice proofreading). */
export interface TextTaskGenerationInput {
  cwd: string;
  /** The complete request; the host owns its instructions and reply contract. */
  prompt: string;
  /** A synonym list is read as plain text and wanted as fast as the provider can give it. */
  purpose?: "synonyms";
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface TextTaskGenerationResult {
  /** The model's complete answer, unmodified apart from surrounding whitespace. */
  text: string;
}

export interface AutomationCompletionEvaluationInput {
  cwd: string;
  automationName: string;
  automationPrompt: string;
  stopWhen: string;
  runUserMessage: string;
  runAssistantText: string;
  threadContext?: string | undefined;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface AutomationCompletionEvaluationResult {
  stopMatched: boolean;
  confidence: number;
  reason: string;
}

export interface ProjectDigestGenerationInput {
  cwd: string;
  previousSummary?: string | undefined;
  activity: string;
  coverage: string;
  pinnedFocus: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface ProjectDigestGenerationResult {
  summary: string;
  focusItems: ReadonlyArray<{
    title: string;
    kind: "task" | "message" | "artifact" | "blocker";
    source: string;
  }>;
}

export interface MemoryNotesExtractionInput {
  cwd: string;
  messages: ReadonlyArray<string>;
  memoryIndex: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface MemoryNotesExtractionResult {
  notes: ReadonlyArray<{ title: string; note: string; quote: string }>;
}

export type TextGenerationOperation =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateDiffSummary"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateThreadRecap"
  | "generateComposerPrediction"
  | "generateProjectDigest"
  | "generateAutomationIntent"
  | "evaluateAutomationCompletion"
  | "generateTextTask"
  | "extractMemoryNotes";

export interface TextGenerationShape {
  readonly generateCommitMessage: (
    input: CommitMessageGenerationInput,
  ) => Effect.Effect<CommitMessageGenerationResult, TextGenerationError>;

  readonly generatePrContent: (
    input: PrContentGenerationInput,
  ) => Effect.Effect<PrContentGenerationResult, TextGenerationError>;

  readonly generateDiffSummary: (
    input: DiffSummaryGenerationInput,
  ) => Effect.Effect<DiffSummaryGenerationResult, TextGenerationError>;

  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;

  readonly generateThreadRecap: (
    input: ThreadRecapGenerationInput,
  ) => Effect.Effect<ThreadRecapGenerationResult, TextGenerationError>;

  readonly generateComposerPrediction: (
    input: ComposerPredictionGenerationInput,
  ) => Effect.Effect<ComposerPredictionGenerationResult, TextGenerationError>;
  readonly generateProjectDigest: (
    input: ProjectDigestGenerationInput,
  ) => Effect.Effect<ProjectDigestGenerationResult, TextGenerationError>;

  readonly generateAutomationIntent: (
    input: AutomationIntentGenerationInput,
  ) => Effect.Effect<AutomationIntentGenerationResult, TextGenerationError>;

  readonly evaluateAutomationCompletion: (
    input: AutomationCompletionEvaluationInput,
  ) => Effect.Effect<AutomationCompletionEvaluationResult, TextGenerationError>;

  /**
   * Answer a host-owned request as plain text, with no tools and no workspace
   * access, so the request cannot read or edit files whatever it asks.
   */
  readonly generateTextTask: (
    input: TextTaskGenerationInput,
  ) => Effect.Effect<TextTaskGenerationResult, TextGenerationError>;

  /**
   * Pick the conventions, preferences and facts worth remembering from a user's messages.
   */
  readonly extractMemoryNotes: (
    input: MemoryNotesExtractionInput,
  ) => Effect.Effect<MemoryNotesExtractionResult, TextGenerationError>;
}

export class CodexTextGeneration extends ServiceMap.Service<
  CodexTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/CodexTextGeneration") {}

export class ClaudeTextGeneration extends ServiceMap.Service<
  ClaudeTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/ClaudeTextGeneration") {}

export class OpenCodeTextGeneration extends ServiceMap.Service<
  OpenCodeTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/OpenCodeTextGeneration") {}

export class CursorTextGeneration extends ServiceMap.Service<
  CursorTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/CursorTextGeneration") {}

export class DroidTextGeneration extends ServiceMap.Service<
  DroidTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/DroidTextGeneration") {}

/**
 * AntigravityTextGeneration - Provider-specific Antigravity ACP implementation for git text generation.
 */
export class AntigravityTextGeneration extends ServiceMap.Service<
  AntigravityTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/AntigravityTextGeneration") {}

/**
 * PiTextGeneration - Provider-specific Pi SDK implementation for git text generation.
 */
export class PiTextGeneration extends ServiceMap.Service<PiTextGeneration, TextGenerationShape>()(
  "synara/git/Services/TextGeneration/PiTextGeneration",
) {}

/**
 * TextGeneration - Service tag for commit and PR text generation.
 */
export class TextGeneration extends ServiceMap.Service<TextGeneration, TextGenerationShape>()(
  "synara/git/Services/TextGeneration",
) {}
