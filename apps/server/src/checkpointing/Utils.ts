import { createHash } from "node:crypto";
import { Encoding } from "effect";
import {
  CheckpointRef,
  MessageId,
  ProjectId,
  type ProjectKind,
  type ThreadId,
  TurnId,
} from "@synara/contracts";
import { resolveThreadWorkspaceCwd as resolveSharedThreadWorkspaceCwd } from "@synara/shared/threadEnvironment";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import { ACTIVE_AGENT_HOST_PROFILE } from "../agentGateway/hostProfile.ts";

export const CHECKPOINT_REFS_PREFIX = `refs/${ACTIVE_AGENT_HOST_PROFILE.id}/checkpoints`;

const MANAGED_CHECKPOINT_REF_PATTERN =
  /^refs\/([A-Za-z0-9._-]+)\/checkpoints\/([A-Za-z0-9_-]+)\/(turn|message-start|turn-start|turn-live|revert-rescue)\/([A-Za-z0-9_-]+)$/;

// Git for Windows fails on ref files past 260 characters, and two full base64url ids nearly fill that
// before the project path. UUID-sized ids keep their encoding so refs already saved still resolve.
function checkpointToken(id: string): string {
  return process.platform === "win32" && id.length > 36
    ? createHash("sha256").update(id).digest("base64url").slice(0, 22)
    : Encoding.encodeBase64Url(id);
}

// Refs saved by earlier builds carry the full encoding, whatever its length.
function isThreadToken(token: string | undefined, threadId: ThreadId): boolean {
  return token === checkpointToken(threadId) || token === Encoding.encodeBase64Url(threadId);
}

export function checkpointLiveRefPrefix(threadId: ThreadId): string {
  return `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/turn-live/`;
}

export interface ManagedCheckpointRefParts {
  readonly namespace: string;
  readonly threadToken: string;
  readonly kind: "turn" | "message-start" | "turn-start" | "turn-live" | "revert-rescue";
  readonly valueToken: string;
  readonly familyPrefix: string;
}

export function parseManagedCheckpointRef(value: string): ManagedCheckpointRefParts | null {
  const match = MANAGED_CHECKPOINT_REF_PATTERN.exec(value);
  if (!match) return null;
  const [, namespace, threadToken, kind, valueToken] = match;
  if (!namespace || !threadToken || !kind || !valueToken) return null;
  if (kind === "turn" && !/^\d+$/.test(valueToken)) return null;
  return {
    namespace,
    threadToken,
    kind: kind as ManagedCheckpointRefParts["kind"],
    valueToken,
    familyPrefix: `refs/${namespace}/checkpoints/${threadToken}`,
  };
}

export function isManagedCheckpointRefForThread(value: string, threadId: ThreadId): boolean {
  const parsed = parseManagedCheckpointRef(value);
  return isThreadToken(parsed?.threadToken, threadId);
}

export function checkpointRefForThreadTurn(threadId: ThreadId, turnCount: number): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/turn/${turnCount}`,
  );
}

export function checkpointRefForThreadTurnInManagedFamily(
  managedRef: string,
  threadId: ThreadId,
  turnCount: number,
): CheckpointRef | null {
  const parsed = parseManagedCheckpointRef(managedRef);
  if (!parsed || !isThreadToken(parsed.threadToken, threadId)) return null;
  return CheckpointRef.makeUnsafe(`${parsed.familyPrefix}/turn/${turnCount}`);
}

export function checkpointRefForThreadMessageStart(
  threadId: ThreadId,
  messageId: MessageId,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/message-start/${checkpointToken(messageId)}`,
  );
}

export function checkpointRefForThreadTurnStart(threadId: ThreadId, turnId: TurnId): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/turn-start/${checkpointToken(turnId)}`,
  );
}

export function checkpointRefForThreadTurnStartInManagedFamily(
  managedRef: string,
  threadId: ThreadId,
  turnId: TurnId,
): CheckpointRef | null {
  const parsed = parseManagedCheckpointRef(managedRef);
  if (!parsed || !isThreadToken(parsed.threadToken, threadId)) return null;
  return CheckpointRef.makeUnsafe(`${parsed.familyPrefix}/turn-start/${checkpointToken(turnId)}`);
}

// Paths the host (Lattice) wrote while this turn ran: a co-author's synced or
// realtime edit, or the user's own save. Those edits land inside the turn's
// diff, so file Undo refuses to reverse them. The ref points at a blob of
// newline-separated workspace-relative paths, not a commit, and sits outside
// the managed ref kinds so no checkpoint code mistakes it for a snapshot.
export function checkpointRefForThreadTurnHostWrites(
  threadId: ThreadId,
  turnId: TurnId,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/turn-host-writes/${checkpointToken(turnId)}`,
  );
}

// A tool-completion revision keeps each published live preview immutable. The
// latest ref remains until the next revision or terminal checkpoint is published.
export function checkpointRefForThreadTurnLive(
  threadId: ThreadId,
  turnId: TurnId,
  revision?: string,
): CheckpointRef {
  const suffix =
    revision === undefined
      ? ""
      : `_${createHash("sha256")
          .update(revision)
          .digest("hex")
          .slice(0, process.platform === "win32" ? 16 : 64)}`;
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/turn-live/${checkpointToken(turnId)}${suffix}`,
  );
}

export function checkpointRefForThreadRevertRescue(
  threadId: ThreadId,
  token: string,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${CHECKPOINT_REFS_PREFIX}/${checkpointToken(threadId)}/revert-rescue/${token}`,
  );
}

export function resolveProjectCwdForKind(input: {
  readonly kind: ProjectKind | string | null | undefined;
  readonly workspaceRoot: string | null;
  readonly worktreePath: string | null | undefined;
}): string | null {
  if (input.kind === "chat" && !input.worktreePath) {
    return null;
  }
  return input.workspaceRoot;
}

export function resolveThreadWorkspaceCwd(input: {
  readonly dedicatedChatWorkspaceParent?: string | undefined;
  readonly thread: {
    readonly projectId: ProjectId;
    readonly envMode?: "local" | "worktree" | undefined;
    readonly worktreePath: string | null;
    readonly workingDirectory?: string | null | undefined;
  };
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly kind?: ProjectKind | undefined;
    readonly workspaceRoot: string;
  }>;
}): string | undefined {
  const project = input.projects.find((entry) => entry.id === input.thread.projectId);
  const parent = input.dedicatedChatWorkspaceParent;
  const dedicatedChatWorkspace =
    project?.kind === "chat" &&
    parent !== undefined &&
    isWorkspaceRootWithin(project.workspaceRoot, parent) &&
    !workspaceRootsEqual(project.workspaceRoot, parent);
  const projectCwd = dedicatedChatWorkspace
    ? project.workspaceRoot
    : resolveProjectCwdForKind({
        kind: project?.kind,
        workspaceRoot: project?.workspaceRoot ?? null,
        worktreePath: input.thread.worktreePath,
      });
  return (
    resolveSharedThreadWorkspaceCwd({
      projectCwd,
      envMode: input.thread.envMode,
      worktreePath: input.thread.worktreePath,
      workingDirectory: input.thread.workingDirectory,
    }) ?? undefined
  );
}
