import { Schema } from "effect";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  SpaceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas";
import { ProviderInstanceId } from "./providerInstance";

export const ProjectImportProvider = Schema.Literals(["codex", "claudeAgent"]);
export type ProjectImportProvider = typeof ProjectImportProvider.Type;

export const PROJECT_IMPORT_THREAD_PREVIEW_LIMIT = 20;
export const PROJECT_IMPORT_THREAD_PAGE_MAX = 500;
export const PROJECT_IMPORT_SOURCE_SESSION_LIMIT = 2000;
export const PROJECT_IMPORT_FIND_LIMIT_MAX = 50;

export const ProjectImportSessionRef = Schema.Struct({
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  externalId: TrimmedNonEmptyString,
});
export type ProjectImportSessionRef = typeof ProjectImportSessionRef.Type;

export const ProjectImportThread = Schema.Struct({
  key: TrimmedNonEmptyString,
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  accountLabel: Schema.optional(Schema.String),
  externalId: TrimmedNonEmptyString,
  title: Schema.String,
  cwd: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archived: Schema.Boolean,
  alreadyImported: Schema.Boolean,
  importedThreadId: Schema.optional(ThreadId),
});
export type ProjectImportThread = typeof ProjectImportThread.Type;

export const ProjectImportAccountPending = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  active: NonNegativeInt,
  archived: NonNegativeInt,
});
export type ProjectImportAccountPending = typeof ProjectImportAccountPending.Type;

const ProjectImportCatalogThread = Schema.Struct({
  ...ProjectImportThread.fields,
  externalId: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectImportCatalogThread = typeof ProjectImportCatalogThread.Type;

export const ProjectImportProject = Schema.Struct({
  key: TrimmedNonEmptyString,
  title: Schema.String,
  workspaceRoot: Schema.String,
  directoryExists: Schema.Boolean,
  existingProjectId: Schema.NullOr(ProjectId),
  providers: Schema.Array(ProjectImportProvider),
  threads: Schema.Array(ProjectImportCatalogThread),
  lastActiveAt: Schema.NullOr(IsoDateTime),
  threadCount: NonNegativeInt,
  archivedCount: NonNegativeInt,
  importedCount: NonNegativeInt,
  pendingByAccount: Schema.Array(ProjectImportAccountPending),
  worktreeCount: NonNegativeInt,
  recommended: Schema.Boolean,
  suggestedWorkspaceRoot: Schema.NullOr(Schema.String),
});
export type ProjectImportProject = typeof ProjectImportProject.Type;

export const ProjectImportDestination = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  accountLabel: Schema.optional(Schema.String),
});
export type ProjectImportDestination = typeof ProjectImportDestination.Type;

export const ListProjectImportsInput = Schema.Struct({
  providers: Schema.Array(ProjectImportProvider),
  threadLimit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: PROJECT_IMPORT_THREAD_PAGE_MAX })),
  ),
});
export type ListProjectImportsInput = typeof ListProjectImportsInput.Type;

export const ProjectImportSourceSummary = Schema.Struct({
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  accountLabel: Schema.optional(Schema.String),
  sourceHome: Schema.String,
  enabled: Schema.Boolean,
  sessionCount: NonNegativeInt,
  projectCount: NonNegativeInt,
  sharedWith: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  destinations: Schema.Array(ProjectImportDestination),
});
export type ProjectImportSourceSummary = typeof ProjectImportSourceSummary.Type;

export const ListProjectImportsResult = Schema.Struct({
  projects: Schema.Array(ProjectImportProject),
  sources: Schema.Array(ProjectImportSourceSummary),
});
export type ListProjectImportsResult = typeof ListProjectImportsResult.Type;

const LegacyProjectImportThread = Schema.Struct({
  key: ProjectImportThread.fields.key,
  provider: ProjectImportThread.fields.provider,
  providerInstanceId: Schema.optional(ProviderInstanceId),
  accountLabel: ProjectImportThread.fields.accountLabel,
  title: ProjectImportThread.fields.title,
  cwd: ProjectImportThread.fields.cwd,
  createdAt: ProjectImportThread.fields.createdAt,
  updatedAt: ProjectImportThread.fields.updatedAt,
  archived: ProjectImportThread.fields.archived,
  alreadyImported: ProjectImportThread.fields.alreadyImported,
  externalId: Schema.optional(Schema.Never),
});
const LegacyListProjectImportsResult = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({
      key: ProjectImportProject.fields.key,
      title: ProjectImportProject.fields.title,
      workspaceRoot: ProjectImportProject.fields.workspaceRoot,
      directoryExists: ProjectImportProject.fields.directoryExists,
      existingProjectId: ProjectImportProject.fields.existingProjectId,
      providers: ProjectImportProject.fields.providers,
      threads: Schema.Array(LegacyProjectImportThread),
      threadCount: Schema.optional(Schema.Never),
    }),
  ),
  sources: Schema.Array(
    Schema.Struct({
      provider: ProjectImportProvider,
      providerInstanceId: Schema.optional(ProviderInstanceId),
      accountLabel: Schema.optional(Schema.String),
      error: Schema.NullOr(Schema.String),
      enabled: Schema.optional(Schema.Never),
    }),
  ),
});
export const ListProjectImportsWireResult = Schema.Union([
  ListProjectImportsResult,
  LegacyListProjectImportsResult,
]);
export type ListProjectImportsWireResult = typeof ListProjectImportsWireResult.Type;

export const ProjectImportArchivedFilter = Schema.Literals(["include", "exclude", "only"]);
export type ProjectImportArchivedFilter = typeof ProjectImportArchivedFilter.Type;

export const ListProjectImportThreadsInput = Schema.Struct({
  projectKey: TrimmedNonEmptyString,
  cursor: Schema.optional(TrimmedNonEmptyString),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: PROJECT_IMPORT_THREAD_PAGE_MAX })),
  ),
  archived: Schema.optional(ProjectImportArchivedFilter),
});
export type ListProjectImportThreadsInput = typeof ListProjectImportThreadsInput.Type;

export const ListProjectImportThreadsResult = Schema.Struct({
  threads: Schema.Array(ProjectImportThread),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
export type ListProjectImportThreadsResult = typeof ListProjectImportThreadsResult.Type;

export const FindProjectImportSessionsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(4096)),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: PROJECT_IMPORT_FIND_LIMIT_MAX })),
  ),
});
export type FindProjectImportSessionsInput = typeof FindProjectImportSessionsInput.Type;

export const ProjectImportQueryKind = Schema.Literals(["recent", "id", "path", "title"]);
export type ProjectImportQueryKind = typeof ProjectImportQueryKind.Type;

export const ProjectImportSessionHit = Schema.Struct({
  thread: ProjectImportThread,
  sourceHome: Schema.String,
  project: Schema.Struct({
    key: TrimmedNonEmptyString,
    title: Schema.String,
    workspaceRoot: Schema.String,
    directoryExists: Schema.Boolean,
    existingProjectId: Schema.NullOr(ProjectId),
  }),
  location: Schema.Literals(["root", "subfolder", "worktree", "elsewhere"]),
  destinations: Schema.Array(ProjectImportDestination),
});
export type ProjectImportSessionHit = typeof ProjectImportSessionHit.Type;

export const FindProjectImportSessionsResult = Schema.Struct({
  kind: ProjectImportQueryKind,
  hits: Schema.Array(ProjectImportSessionHit),
  failedSources: Schema.Array(
    Schema.Struct({
      provider: ProjectImportProvider,
      providerInstanceId: ProviderInstanceId,
      accountLabel: Schema.optional(Schema.String),
      error: Schema.String,
    }),
  ),
});
export type FindProjectImportSessionsResult = typeof FindProjectImportSessionsResult.Type;

export const ImportProjectInput = Schema.Struct({
  projectKey: TrimmedNonEmptyString,
  threadKey: Schema.NullOr(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  session: Schema.optional(ProjectImportSessionRef),
  projectId: Schema.optional(ProjectId),
  destinationProviderInstanceId: Schema.optional(ProviderInstanceId),
});
export type ImportProjectInput = typeof ImportProjectInput.Type;

export const ImportProjectResult = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.NullOr(ThreadId),
  status: Schema.Literals(["imported", "already-present", "project-linked"]),
});
export type ImportProjectResult = typeof ImportProjectResult.Type;

export const LoadProjectImportHistoryInput = Schema.Struct({
  threadId: ThreadId,
  cursor: Schema.optional(TrimmedNonEmptyString),
});
export type LoadProjectImportHistoryInput = typeof LoadProjectImportHistoryInput.Type;

export const LoadProjectImportHistoryResult = Schema.Struct({
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  messages: Schema.Array(
    Schema.Struct({
      messageId: MessageId,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      createdAt: IsoDateTime,
      updatedAt: IsoDateTime,
    }),
  ),
});
export type LoadProjectImportHistoryResult = typeof LoadProjectImportHistoryResult.Type;

// Lattice: an open folder's existing Claude Code and Codex sessions from other
// editors (VS Code, a terminal), listed beside its chats so one can be continued.
export const ListFolderSessionsInput = Schema.Struct({
  projectId: ProjectId,
});
export type ListFolderSessionsInput = typeof ListFolderSessionsInput.Type;

export const FolderSession = Schema.Struct({
  provider: ProjectImportProvider,
  /** Account whose session store holds it; the continuation runs in that account. */
  providerInstanceId: ProviderInstanceId,
  externalId: TrimmedNonEmptyString,
  title: Schema.String,
  updatedAt: IsoDateTime,
});
export type FolderSession = typeof FolderSession.Type;

export const ListFolderSessionsResult = Schema.Struct({
  sessions: Schema.Array(FolderSession),
});
export type ListFolderSessionsResult = typeof ListFolderSessionsResult.Type;

export const OpenFolderSessionInput = Schema.Struct({
  projectId: ProjectId,
  provider: ProjectImportProvider,
  providerInstanceId: ProviderInstanceId,
  externalId: TrimmedNonEmptyString,
});
export type OpenFolderSessionInput = typeof OpenFolderSessionInput.Type;

export const OpenFolderSessionResult = Schema.Struct({
  threadId: ThreadId,
});
export type OpenFolderSessionResult = typeof OpenFolderSessionResult.Type;

// Lattice: "Continue in terminal" — the shell command that continues a chat's native
// Codex thread (`codex resume`) or Claude Code session (`claude --resume`) outside Synara.
export const GetNativeSessionHandoffInput = Schema.Struct({
  threadId: ThreadId,
});
export type GetNativeSessionHandoffInput = typeof GetNativeSessionHandoffInput.Type;

export const NativeSessionHandoffUnavailableReason = Schema.Literals([
  /** The chat runs on an agent with no resumable terminal session of its own. */
  "unsupportedProvider",
  /** A Codex or Claude chat whose native session has not started yet. */
  "noNativeSession",
]);
export type NativeSessionHandoffUnavailableReason =
  typeof NativeSessionHandoffUnavailableReason.Type;

export const NativeSessionHandoff = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("available"),
    provider: ProjectImportProvider,
    nativeId: TrimmedNonEmptyString,
    /** The folder the session runs in; the command changes into it first. */
    cwd: TrimmedNonEmptyString,
    /** Ready to paste into the platform's default shell. */
    command: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    reason: NativeSessionHandoffUnavailableReason,
  }),
]);
export type NativeSessionHandoff = typeof NativeSessionHandoff.Type;
