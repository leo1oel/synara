import {
  GitActionProgressEvent,
  GitBlameLineInput,
  GitBlameLineResult,
  GitConnectGitHubRemoteInput,
  GitConnectGitHubRemoteResult,
  GitCreateGitHubRepositoryInput,
  GitCreateGitHubRepositoryResult,
  GitReadFileAtRevInput,
  GitReadFileAtRevResult,
  GitHandoffThreadInput,
  GitHandoffThreadResult,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullRequestRefInput,
  GitPullRequestSnapshotInput,
  GitPullRequestSnapshotResult,
  GitResolvedPullRequest,
  GitReadWorkingTreeDiffInput,
  GitReadWorkingTreeDiffResult,
  GitWorkingTreeDiffStatsResult,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitRunStackedActionResult,
  GitStatusInput,
  GitStatusResult,
  GitSummarizeDiffInput,
  GitSummarizeDiffResult,
  GitGenerateCommitMessageInput,
  GitGenerateCommitMessageResult,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";
import type { GitManagerServiceError } from "../Errors.ts";

export interface GitActionProgressReporter {
  readonly publish: (event: GitActionProgressEvent) => Effect.Effect<void, never>;
}

export interface GitRunStackedActionOptions {
  readonly actionId?: string;
  readonly progressReporter?: GitActionProgressReporter;
}

export interface GitManagerShape {
  /**
   * Attach an existing GitHub repository as the local repository's origin.
   */
  readonly connectGitHubRemote: (
    input: GitConnectGitHubRemoteInput,
  ) => Effect.Effect<GitConnectGitHubRemoteResult, GitManagerServiceError>;

  /**
   * Create a GitHub repository for the current local repository without pushing files.
   */
  readonly createGitHubRepository: (
    input: GitCreateGitHubRepositoryInput,
  ) => Effect.Effect<GitCreateGitHubRepositoryResult, GitManagerServiceError>;

  /**
   * Read current repository Git status. Local only: the branch's pull request is
   * resolved separately so status never waits on GitHub.
   */
  readonly status: (
    input: GitStatusInput,
  ) => Effect.Effect<GitStatusResult, GitManagerServiceError>;

  readonly pullRequestForBranch: (input: {
    readonly cwd: string;
    readonly branch: string;
    readonly upstreamRef: string | null;
  }) => Effect.Effect<GitResolvedPullRequest | null, GitManagerServiceError>;

  readonly readWorkingTreeDiff: (
    input: GitReadWorkingTreeDiffInput,
  ) => Effect.Effect<GitReadWorkingTreeDiffResult, GitManagerServiceError>;

  readonly blameLine: (
    input: GitBlameLineInput,
  ) => Effect.Effect<GitBlameLineResult, GitManagerServiceError>;

  readonly readFileAtRev: (
    input: GitReadFileAtRevInput,
  ) => Effect.Effect<GitReadFileAtRevResult, GitManagerServiceError>;

  readonly readWorkingTreeDiffStats: (
    input: GitReadWorkingTreeDiffInput,
  ) => Effect.Effect<GitWorkingTreeDiffStatsResult, GitManagerServiceError>;

  readonly summarizeDiff: (
    input: GitSummarizeDiffInput,
  ) => Effect.Effect<GitSummarizeDiffResult, GitManagerServiceError>;

  /**
   * Draft the commit message Commit would generate for these files, without committing.
   */
  readonly generateCommitMessage: (
    input: GitGenerateCommitMessageInput,
  ) => Effect.Effect<GitGenerateCommitMessageResult, GitManagerServiceError>;

  /**
   * Resolve a pull request by URL/number against the current repository.
   */
  readonly resolvePullRequest: (
    input: GitPullRequestRefInput,
    options?: { readonly background?: boolean },
  ) => Effect.Effect<GitResolvePullRequestResult, GitManagerServiceError>;

  readonly pullRequestSnapshot: (
    input: GitPullRequestSnapshotInput,
  ) => Effect.Effect<GitPullRequestSnapshotResult, GitManagerServiceError>;

  readonly preparePullRequestThread: (
    input: GitPreparePullRequestThreadInput,
  ) => Effect.Effect<GitPreparePullRequestThreadResult, GitManagerServiceError>;

  readonly handoffThread: (
    input: Omit<GitHandoffThreadInput, "commandId" | "threadId">,
  ) => Effect.Effect<GitHandoffThreadResult, GitManagerServiceError>;

  readonly runStackedAction: (
    input: GitRunStackedActionInput,
    options?: GitRunStackedActionOptions,
  ) => Effect.Effect<GitRunStackedActionResult, GitManagerServiceError>;
}

export class GitManager extends ServiceMap.Service<GitManager, GitManagerShape>()(
  "synara/git/Services/GitManager",
) {}
