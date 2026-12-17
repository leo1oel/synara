import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type { CheckpointStoreError } from "../Errors.ts";
import { CheckpointRef, type ThreadId } from "@synara/contracts";

export interface CaptureCheckpointInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
  readonly skipIfExists?: boolean;
}

export interface CopyCheckpointRefInput {
  readonly cwd: string;
  readonly fromCheckpointRef: CheckpointRef;
  readonly toCheckpointRef: CheckpointRef;
}

export interface RestoreCheckpointInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
  readonly fallbackToHead?: boolean;
}

export interface DiffCheckpointsInput {
  readonly cwd: string;
  readonly fromCheckpointRef: CheckpointRef;
  readonly toCheckpointRef: CheckpointRef;
  readonly fallbackFromToHead?: boolean;
  readonly ignoreWhitespace: boolean;
  readonly providerPatch?: string;
  readonly maxOutputBytes?: number;
}

export interface ReverseCheckpointDiffInput {
  readonly cwd: string;
  readonly fromCheckpointRef: CheckpointRef;
  readonly toCheckpointRef: CheckpointRef;
  readonly maxOutputBytes?: number;
}

/**
 * A reverse patch that ran. `conflictedPaths` lists the files where the
 * workspace had changed the very lines the patch reverses: each keeps the rest
 * of the undo and carries diff3 conflict markers (ours = the current text,
 * base = the checkpoint's text, theirs = the text before the checkpoint) for
 * just those spots, for the user to resolve.
 */
export interface ReverseCheckpointDiffResult {
  readonly conflictedPaths: ReadonlyArray<string>;
}

export interface HostWritesInput {
  readonly cwd: string;
  /** From `checkpointRefForThreadTurnHostWrites`. */
  readonly ref: CheckpointRef;
}

export interface DeleteCheckpointRefsInput {
  readonly cwd: string;
  readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
  readonly liveThreadId?: ThreadId;
}

export interface CheckpointStoreShape {
  readonly isGitRepository: (cwd: string) => Effect.Effect<boolean, CheckpointStoreError>;

  readonly captureCheckpoint: (
    input: CaptureCheckpointInput,
  ) => Effect.Effect<void, CheckpointStoreError>;

  readonly copyCheckpointRef: (
    input: CopyCheckpointRefInput,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  readonly hasCheckpointRef: (
    input: Omit<RestoreCheckpointInput, "fallbackToHead">,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  readonly restoreCheckpoint: (
    input: RestoreCheckpointInput,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  readonly diffCheckpoints: (
    input: DiffCheckpointsInput,
  ) => Effect.Effect<string, CheckpointStoreError>;

  /**
   * Reverse only the changes between two checkpoints onto the current workspace.
   *
   * Edits made since the checkpoint are kept: a hunk they overlap becomes a
   * conflict in that file (see `ReverseCheckpointDiffResult`) rather than
   * refusing the whole undo. Resolves `false` when a checkpoint ref is missing.
   * Uses the same history filtering as `diffCheckpoints`, so Undo never reverts
   * a merged or checked-out branch it did not show.
   */
  readonly reverseCheckpointDiff: (
    input: ReverseCheckpointDiffInput,
  ) => Effect.Effect<ReverseCheckpointDiffResult | false, CheckpointStoreError>;

  /**
   * Add workspace-relative paths to the set the host wrote during a turn.
   */
  readonly recordHostWrites: (
    input: HostWritesInput & { readonly paths: ReadonlyArray<string> },
  ) => Effect.Effect<void, CheckpointStoreError>;

  /**
   * Paths the host wrote during a turn; empty when none were recorded.
   */
  readonly readHostWrites: (
    input: HostWritesInput,
  ) => Effect.Effect<ReadonlyArray<string>, CheckpointStoreError>;

  readonly deleteCheckpointRefs: (
    input: DeleteCheckpointRefsInput,
  ) => Effect.Effect<void, CheckpointStoreError>;
}

export class CheckpointStore extends ServiceMap.Service<CheckpointStore, CheckpointStoreShape>()(
  "synara/checkpointing/Services/CheckpointStore",
) {}
