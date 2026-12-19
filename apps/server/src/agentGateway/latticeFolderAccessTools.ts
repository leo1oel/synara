import { Effect } from "effect";

import {
  LatticePresentationBroker,
  LatticePresentationBrokerError,
} from "./Services/LatticePresentationBroker.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import { READ_ONLY_TOOL_ANNOTATIONS, type ToolContext, type ToolEntry } from "./toolRuntime.ts";

// Reading outside the project is a question for the user, and Lattice asks it
// in its own window: Allow once, Always allow for this project, or Don't
// allow. The request rides the presentation channel, which already answers
// within a request's deadline. Lattice keeps the question open past that
// deadline and answers "pending" before a provider's own tool timeout
// (Codex's is 60 seconds), so asking again later returns the user's answer.
const MAX_PATH_LENGTH = 4_096;
const MAX_REASON_LENGTH = 500;
const DECISIONS = ["once", "always", "denied", "pending"] as const;

class FolderAccessInputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

export function parseFolderAccessArgs(value: unknown): { path: string; reason: string } {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "path" && key !== "reason")) {
    throw new FolderAccessInputError("Arguments may contain only path and reason.");
  }
  const { path, reason } = value;
  if (
    typeof path !== "string" ||
    !path.trim() ||
    path.length > MAX_PATH_LENGTH ||
    path.includes("\0") ||
    !isAbsolutePath(path)
  ) {
    throw new FolderAccessInputError("path must be an absolute path to a file or folder.");
  }
  if (typeof reason !== "string" || !reason.trim() || reason.length > MAX_REASON_LENGTH) {
    throw new FolderAccessInputError(
      `reason must say in at most ${MAX_REASON_LENGTH} characters why you need to read it.`,
    );
  }
  return { path, reason: reason.trim() };
}

function decisionResult(value: unknown) {
  if (
    !isRecord(value) ||
    !(DECISIONS as ReadonlyArray<unknown>).includes(value.decision) ||
    typeof value.folder !== "string"
  ) {
    throw new LatticePresentationBrokerError(
      "folder_access_invalid_result",
      "The Lattice host returned an invalid folder access answer.",
    );
  }
  return mcpToolResultJson(value);
}

function errorResult(error: unknown) {
  const normalized =
    error instanceof LatticePresentationBrokerError
      ? error
      : error instanceof FolderAccessInputError
        ? new LatticePresentationBrokerError("folder_access_invalid_input", error.message)
        : new LatticePresentationBrokerError(
            "folder_access_failed",
            error instanceof Error ? error.message : "The folder access request failed.",
          );
  return mcpToolResultError(
    JSON.stringify({ error: { code: normalized.code, message: normalized.message } }),
  );
}

export const makeLatticeFolderAccessTools = (options: {
  readonly resolveWorkspaceRoot: (context: ToolContext) => Effect.Effect<string | null>;
}) =>
  Effect.gen(function* () {
    const broker = yield* LatticePresentationBroker;
    const requestFolderAccess: ToolEntry = {
      requiredCapability: "thread:read",
      definition: {
        name: "request_folder_access",
        description:
          "Ask the user to let you read a folder outside the active Lattice project. Call it before you read a file or folder outside the project that the user did not name, did not attach, and that is not under a folder in readableFolders of <lattice_active_context>. For a file, Lattice asks about the folder that holds it. The user chooses: once (read it for this request only), always (Lattice adds the folder to readableFolders for this project), or denied (do not read it, and do not try another way). pending means the user has not answered yet: tell them Lattice is asking, stop, and call this again with the same path on the user's next message, not before. A grant is for reading only and never allows writing there.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              minLength: 1,
              maxLength: MAX_PATH_LENGTH,
              description: "Absolute path of the file or folder you need to read.",
            },
            reason: {
              type: "string",
              minLength: 1,
              maxLength: MAX_REASON_LENGTH,
              description: "One sentence, shown to the user, on why you need to read it.",
            },
          },
          required: ["path", "reason"],
          additionalProperties: false,
        },
        annotations: { title: "Request folder access", ...READ_ONLY_TOOL_ANNOTATIONS },
      },
      handler: (args, context) =>
        Effect.gen(function* () {
          const parsed = yield* Effect.try({
            try: () => parseFolderAccessArgs(args),
            catch: (error) =>
              error instanceof FolderAccessInputError
                ? error
                : new FolderAccessInputError("Folder access arguments are invalid."),
          });
          const workspaceRoot = yield* options.resolveWorkspaceRoot(context);
          if (!workspaceRoot) {
            return yield* Effect.fail(
              new LatticePresentationBrokerError(
                "folder_access_workspace_unavailable",
                "The caller task has no Lattice workspace.",
              ),
            );
          }
          const value = yield* broker.invoke(workspaceRoot, "request_folder_access", parsed);
          return yield* Effect.try({
            try: () => decisionResult(value),
            catch: (error) => error,
          });
        }).pipe(Effect.catch((error) => Effect.succeed(errorResult(error)))),
    };
    return [requestFolderAccess] satisfies ReadonlyArray<ToolEntry>;
  });
