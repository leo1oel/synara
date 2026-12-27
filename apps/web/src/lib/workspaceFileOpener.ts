// FILE: workspaceFileOpener.ts
// Purpose: Context + helpers that let file references rendered deep in the
//          chat tree (markdown links, mention chips, work-log rows) open in an
//          in-app workspace file viewer (right-dock file pane or editor pane)
//          instead of an external editor.
// Layer: Web UI helpers
// Exports: WorkspaceFileOpenerContext, useWorkspaceFileOpener,
//          resolveWorkspaceFileOpenTarget, resolveScratchPreviewFileOpenTarget,
//          resolveDockFileOpenTarget, resolveEmbeddedFileOpenTarget,
//          canOpenWorkspaceFileReference, openWorkspaceFileReference,
//          prefetchWorkspaceFile

import {
  isSupportedLocalImagePath,
  isSupportedLocalPreviewFilePath,
} from "@synara/shared/localPreviewFiles";
import {
  isLocalAbsolutePath,
  isWorkspaceRelativePathSafe,
  localPathsEqual,
  workspaceRelativePathOf,
} from "@synara/shared/path";
import { isScratchWorkspacePath } from "@synara/shared/threadWorkspace";
import type { QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";

import { openInPreferredEditor } from "../editorPreferences";
import { splitPathAndPosition } from "../terminal-links";
import { readNativeApi } from "../nativeApi";
import { projectReadFileQueryOptions } from "./projectReactQuery";

export interface WorkspaceFileOpener {
  openFile: (path: string, beforeOpen?: () => void) => boolean;
  /**
   * Optional gate for surfaces that cannot show every reference: false means the
   * reference has no destination there, so it renders without a click instead of
   * falling back to an external app. Absent means every reference is openable.
   */
  canOpenFile?: (path: string) => boolean;
  /** Narrower gate for tool rows, whose click otherwise shows the call's details. */
  canOpenReadFile?: (path: string) => boolean;
  /**
   * Async activation used by chat references. Surfaces that can stat the
   * reference first implement this so a directory never opens a file tab just
   * to be closed after its read fails.
   */
  openFileReference?: (
    path: string,
    beforeOpen?: () => void,
    position?: { x: number; y: number },
  ) => Promise<boolean>;
  prefetchFile?: (path: string) => void;
}

export const WorkspaceFileOpenerContext = createContext<WorkspaceFileOpener | null>(null);

export function useWorkspaceFileOpener(): WorkspaceFileOpener | null {
  return useContext(WorkspaceFileOpenerContext);
}

/** False when the surface's opener says a reference has nowhere to open there. */
export function canOpenWorkspaceFileReference(
  opener: WorkspaceFileOpener | null,
  path: string,
): boolean {
  return opener?.canOpenFile?.(path) ?? true;
}

// Trailing `:line` / `:line:col` suffix carried by resolved markdown file links.
// The in-app viewer previews whole files, so the position is dropped.
const FILE_POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;
const TRAILING_PATH_SEPARATOR_PATTERN = /[\\/]+$/;
const SYNARA_PUBLIC_ASSET_PATH_PREFIXES = [
  "/central-icons-reversed/",
  "/central-icons-fill/",
] as const;
const SYNARA_WEB_PUBLIC_WORKSPACE_DIR = "apps/web/public";

function resolveSynaraPublicAssetOpenTarget(path: string, workspaceRoot: string | null) {
  if (!workspaceRoot) {
    return null;
  }
  const normalizedPath = path.replace(/\\/g, "/");
  if (!SYNARA_PUBLIC_ASSET_PATH_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix))) {
    return null;
  }
  const relativePath = `${SYNARA_WEB_PUBLIC_WORKSPACE_DIR}${normalizedPath}`;
  return isWorkspaceRelativePathSafe(relativePath) ? relativePath : null;
}

export function resolveWorkspaceDirectoryOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  if (!workspaceRoot) {
    return null;
  }
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  // Keep ".." intact so the containment checks still reject traversal.
  const directoryPath = withoutPosition
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== ".")
    .join("/");
  if (localPathsEqual(directoryPath, workspaceRoot)) {
    return "";
  }
  if (!TRAILING_PATH_SEPARATOR_PATTERN.test(withoutPosition)) {
    return null;
  }
  const withoutTrailingSeparators = directoryPath.replace(TRAILING_PATH_SEPARATOR_PATTERN, "");
  if (isWorkspaceRelativePathSafe(withoutTrailingSeparators)) {
    return withoutTrailingSeparators.replaceAll("\\", "/");
  }
  return workspaceRelativePathOf(withoutTrailingSeparators, workspaceRoot);
}

export function resolveWorkspaceFileOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  if (isWorkspaceRelativePathSafe(withoutPosition)) {
    return withoutPosition;
  }
  if (!workspaceRoot) {
    return null;
  }
  const workspaceRelativePath = workspaceRelativePathOf(withoutPosition, workspaceRoot);
  if (workspaceRelativePath) {
    return workspaceRelativePath;
  }
  // CentralIcon assets are linked in chat as Vite root URLs but the file viewer needs the repo path.
  return resolveSynaraPublicAssetOpenTarget(withoutPosition, workspaceRoot);
}

export function resolveScratchPreviewFileOpenTarget(rawPath: string): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (!isScratchWorkspacePath(withoutPosition)) {
    return null;
  }
  return isSupportedLocalPreviewFilePath(withoutPosition) ? withoutPosition : null;
}

export function resolveDockFileOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  const workspaceTarget = workspaceRoot
    ? resolveWorkspaceFileOpenTarget(rawPath, workspaceRoot)
    : null;
  if (workspaceTarget) {
    return workspaceTarget;
  }
  if (isLocalAbsolutePath(withoutPosition)) {
    return withoutPosition;
  }
  return resolveScratchPreviewFileOpenTarget(rawPath);
}

export type EmbeddedFileOpenTarget =
  | {
      readonly kind: "host";
      /** Workspace-relative, or absolute for a file outside the workspace. */
      readonly path: string;
      readonly line?: number;
      readonly column?: number;
    }
  | { readonly kind: "image"; readonly path: string };

// Folds `.`, `..` and repeated separators, which the host refuses in a path.
function collapseDotSegments(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const root = /^(?:\/\/|\/|[A-Za-z]:\/)/.exec(normalized)?.[0] ?? "";
  const segments: string[] = [];
  for (const segment of normalized.slice(root.length).split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return `${root}${segments.join("/")}`;
}

/**
 * Where a file reference opens in Lattice's embedded chat, whose dock holds only
 * the simulator: an image outside the workspace (such as a figure render in a
 * temp build directory) opens in the chat's image viewer, and every other file
 * is the host's to open. The workspace itself has nowhere to open.
 */
export function resolveEmbeddedFileOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): EmbeddedFileOpenTarget | null {
  const { path, line, column } = splitPathAndPosition(rawPath.trim());
  if (!path || path.startsWith("~")) return null;
  const rooted = isLocalAbsolutePath(path);
  if (!rooted && !workspaceRoot) return null;
  const absolutePath = collapseDotSegments(rooted ? path : `${workspaceRoot}/${path}`);
  if (workspaceRoot && localPathsEqual(absolutePath, workspaceRoot)) return null;
  const relativePath = workspaceRoot
    ? resolveWorkspaceFileOpenTarget(absolutePath, workspaceRoot)
    : null;
  if (!relativePath && isSupportedLocalImagePath(absolutePath)) {
    return { kind: "image", path: absolutePath };
  }
  return {
    kind: "host",
    path: relativePath ?? absolutePath,
    ...(line ? { line: Number(line) } : {}),
    ...(column ? { column: Number(column) } : {}),
  };
}

/**
 * Shared activation path for clickable file references: try the surface's
 * in-app viewer first, fall back to the preferred external editor when the
 * reference isn't viewable in-app (path outside the workspace, no opener).
 * Pass a null opener to force the external editor (e.g. meta/ctrl-click).
 */
export async function openWorkspaceFileReference(
  opener: WorkspaceFileOpener | null,
  path: string,
  position?: { x: number; y: number },
): Promise<void> {
  if (opener?.openFileReference) {
    if (await opener.openFileReference(path, undefined, position)) {
      return;
    }
  } else if (opener?.openFile(path)) {
    return;
  }
  void openWorkspacePathExternally(path).catch(() => undefined);
}

export function openWorkspacePathExternally(path: string): Promise<void> {
  const api = readNativeApi();
  if (!api) {
    console.warn("Native API not found. Unable to open file in editor.");
    return Promise.resolve();
  }
  return openInPreferredEditor(api, path).then(() => undefined);
}

export function prefetchWorkspaceFile(
  queryClient: QueryClient,
  workspaceRoot: string,
  relativePath: string,
): void {
  if (isSupportedLocalPreviewFilePath(relativePath)) {
    return;
  }
  // Bare filenames make the read RPC fall back to a tracked-index lookup that can build the workspace index, so skip hover warm-up.
  if (!relativePath.includes("/")) {
    return;
  }
  void queryClient.prefetchQuery(projectReadFileQueryOptions({ cwd: workspaceRoot, relativePath }));
  void import("./syntaxHighlighting")
    .then((module) =>
      module.getSyntaxHighlighterPromise(module.getSyntaxLanguageForPath(relativePath)),
    )
    .catch(() => undefined);
}
