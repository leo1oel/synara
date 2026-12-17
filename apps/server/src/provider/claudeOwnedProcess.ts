import type {
  SpawnOptions as ClaudeSpawnOptions,
  SpawnedProcess as ClaudeSpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import { spawnProcess } from "@synara/shared/processRuntime";

import type { ProcessExitHandle } from "../platform/supervisedProcessTeardown.ts";

export type ClaudeOwnedProcess = ClaudeSpawnedProcess & ProcessExitHandle;

// "pipe" is for callers that capture stderr themselves (bindClaudeProcessOwner forwards it
// to our stderr and keeps the tail for the failure card).
export function spawnOwnedClaudeCodeProcess(
  options: ClaudeSpawnOptions,
  behavior: {
    readonly lowerPriority?: boolean;
    readonly stderr?: "inherit" | "ignore" | "pipe";
  } = {},
): ClaudeOwnedProcess {
  return spawnProcess(options.command, options.args, {
    lowerPriority: behavior.lowerPriority ?? false,
    requireExecutable: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", behavior.stderr ?? "inherit"],
  }) as unknown as ClaudeOwnedProcess;
}
