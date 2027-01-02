import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as nodePath from "node:path";

const read = (path: string) => readFile(path, "utf8").catch(() => undefined);

/**
 * Names the login a Claude process started now would use, from its files and environment only, never
 * the Keychain. Undefined when that cannot be told.
 */
export async function claudeAccountFingerprint(
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const configDir = env.CLAUDE_CONFIG_DIR;
  const home = env.HOME ?? env.USERPROFILE;
  if (!configDir && !home) return undefined;
  const profile =
    (await read(nodePath.join(configDir ?? nodePath.join(home!, ".claude"), ".config.json"))) ??
    (await read(nodePath.join(configDir ?? home!, ".claude.json")));
  const credentials = await read(
    nodePath.join(configDir ?? nodePath.join(home!, ".claude"), ".credentials.json"),
  );
  let account: unknown;
  try {
    const parsed = JSON.parse(profile ?? "{}") as {
      readonly oauthAccount?: { accountUuid?: unknown; organizationUuid?: unknown };
      readonly primaryApiKey?: unknown;
    };
    const uuid = parsed.oauthAccount?.accountUuid;
    account =
      uuid || parsed.primaryApiKey
        ? [uuid, parsed.oauthAccount?.organizationUuid, parsed.primaryApiKey]
        : undefined;
  } catch {
    return undefined;
  }
  const fromEnv = [env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN, env.CLAUDE_CODE_OAUTH_TOKEN];
  if (!account && !credentials && !fromEnv.some(Boolean)) return undefined;
  return createHash("sha256")
    .update(JSON.stringify([account, credentials, fromEnv]))
    .digest("hex");
}
