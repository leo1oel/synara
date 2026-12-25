import { parseGitHubRepositoryNameWithOwnerFromRemoteUrl } from "@synara/shared/githubRepository";
import { Effect } from "effect";

// `get-url` applies url.insteadOf, which may expand an alias into GitHub or hide GitHub behind a mirror, where only the configured URL names the repository.
export const resolveGitHubRepositoryOfRemote = Effect.fnUntraced(function* <E, R>(
  rewrittenUrl: string,
  readConfiguredUrls: Effect.Effect<string, E, R>,
) {
  return (
    parseGitHubRepositoryNameWithOwnerFromRemoteUrl(rewrittenUrl.trim()) ??
    parseGitHubRepositoryNameWithOwnerFromRemoteUrl(
      (yield* readConfiguredUrls).split("\n")[0]?.trim(),
    )
  );
});
