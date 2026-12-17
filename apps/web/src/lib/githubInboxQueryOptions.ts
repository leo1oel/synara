import type {
  GitHubInboxListResult,
  GitHubInboxListInput,
  GitHubInboxState,
  GitHubInboxSort,
  GitHubIssueCommentInput,
  GitHubIssueDetailInput,
} from "@synara/contracts";
import { mutationOptions, queryOptions, type QueryClient } from "@tanstack/react-query";

import { isPullRequestsUnavailableError } from "./pullRequestErrors";

export type GitHubInboxListScope = Pick<GitHubInboxListInput, "projectId" | "involvement">;

export function shouldRetryGitHubInboxQuery(count: number, error: unknown): boolean {
  return !isPullRequestsUnavailableError(error) && count < 3;
}

import { ensureNativeApi } from "~/nativeApi";

export const GITHUB_INBOX_STATES: readonly GitHubInboxState[] = ["open", "closed"];

export const githubInboxQueryKeys = {
  all: ["github-inbox"] as const,
  lists: (state: GitHubInboxState) => ["github-inbox", "list", state] as const,
  list: (
    state: GitHubInboxState,
    sort: GitHubInboxSort = "created",
    scope?: GitHubInboxListScope,
  ) =>
    scope?.projectId
      ? ([
          "github-inbox",
          "list",
          state,
          sort,
          scope.projectId,
          scope.involvement ?? "all",
        ] as const)
      : (["github-inbox", "list", state, sort] as const),
  issueDetail: (
    input: Pick<GitHubIssueDetailInput, "projectId" | "repository" | "number"> | null,
  ) =>
    [
      "github-inbox",
      "issue-detail",
      input?.projectId ?? null,
      input?.repository ?? null,
      input?.number ?? null,
    ] as const,
};

export const GITHUB_INBOX_POLL_INTERVAL_MS = 5 * 60_000;
export const GITHUB_INBOX_BADGE_POLL_INTERVAL_MS = 15 * 60_000;
export const GITHUB_ITEM_DETAIL_POLL_INTERVAL_MS = 2 * 60_000;
export const GITHUB_ITEM_DETAIL_STALE_TIME_MS = 60_000;

function fetchGitHubInboxList(
  state: GitHubInboxState,
  sort: GitHubInboxSort,
  scope?: GitHubInboxListScope,
) {
  return ensureNativeApi().githubInbox.list({ state, sort, ...scope });
}

export function githubInboxListQueryOptions(
  state: GitHubInboxState,
  sort: GitHubInboxSort = "created",
  scope?: GitHubInboxListScope,
) {
  return queryOptions({
    retry: shouldRetryGitHubInboxQuery,
    queryKey: githubInboxQueryKeys.list(state, sort, scope),
    queryFn: () => fetchGitHubInboxList(state, sort, scope),
    staleTime: 60_000,
    gcTime: 30 * 60_000,
    refetchInterval: GITHUB_INBOX_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: "always",
  });
}

export type GitHubReviewRequestBadgeCount = {
  readonly count: number;
  readonly incomplete: boolean;
};

export function selectGitHubReviewRequestBadgeCount(
  result: GitHubInboxListResult,
): GitHubReviewRequestBadgeCount {
  return { count: result.reviewRequestedCount, incomplete: result.reviewRequestedCountIncomplete };
}

export function githubInboxReviewBadgeQueryOptions(sort: GitHubInboxSort = "created") {
  return queryOptions({
    retry: shouldRetryGitHubInboxQuery,
    queryKey: githubInboxQueryKeys.list("open", sort),
    queryFn: () => fetchGitHubInboxList("open", sort),
    staleTime: GITHUB_INBOX_BADGE_POLL_INTERVAL_MS,
    gcTime: 30 * 60_000,
    refetchInterval: GITHUB_INBOX_BADGE_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: "always",
    select: selectGitHubReviewRequestBadgeCount,
  });
}

export function githubIssueDetailQueryOptions(
  input: GitHubIssueDetailInput | null,
  behavior: { pollingEnabled?: boolean } = {},
) {
  const pollingEnabled = behavior.pollingEnabled ?? true;
  return queryOptions({
    retry: shouldRetryGitHubInboxQuery,
    queryKey: githubInboxQueryKeys.issueDetail(input),
    queryFn: () => {
      if (!input) throw new Error("Issue detail is unavailable.");
      return ensureNativeApi().githubInbox.issueDetail(input);
    },
    enabled: input !== null,
    staleTime: GITHUB_ITEM_DETAIL_STALE_TIME_MS,
    refetchInterval: pollingEnabled ? GITHUB_ITEM_DETAIL_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: pollingEnabled,
    refetchOnReconnect: pollingEnabled,
  });
}

export const githubInboxMutationKeys = {
  issueComment: ["github-inbox", "issue-comment"] as const,
};

export function githubIssueCommentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: githubInboxMutationKeys.issueComment,
    networkMode: "always",
    mutationFn: (input: GitHubIssueCommentInput) =>
      ensureNativeApi().githubInbox.issueComment(input),
    onSettled: (_result, _error, input) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: githubInboxQueryKeys.issueDetail(input),
          exact: true,
        }),
        ...GITHUB_INBOX_STATES.map((state) =>
          queryClient.invalidateQueries({
            queryKey: githubInboxQueryKeys.lists(state),
          }),
        ),
      ]),
  });
}
