// FILE: latticeThreadTitles.ts
// Purpose: Every chat of one project with its current title, which the embedded
// panel posts to Lattice (`synara:thread-titles`) for its History drawer.
// Layer: Web embed integration logic

import type { ProjectId } from "@synara/contracts";

import type { LatticeThreadTitle } from "../embedMode";
import type { AppState } from "../storeState";

const NO_TITLES: readonly LatticeThreadTitle[] = [];

/**
 * The project's chats in thread order. Every streamed delta writes a new shell (its
 * `updatedAt` moves), so the list keeps its identity until a chat of the project is added,
 * removed or renamed, and the panel posts it again only then.
 */
export function createLatticeThreadTitlesSelector(
  projectId: ProjectId | null,
): (state: AppState) => readonly LatticeThreadTitle[] {
  let previousThreadIds: AppState["threadIds"];
  let previousShells: AppState["threadShellById"];
  let previous = NO_TITLES;

  return (state) => {
    if (!projectId) return NO_TITLES;
    if (state.threadIds === previousThreadIds && state.threadShellById === previousShells) {
      return previous;
    }
    previousThreadIds = state.threadIds;
    previousShells = state.threadShellById;
    const next: LatticeThreadTitle[] = [];
    for (const threadId of state.threadIds ?? []) {
      const shell = state.threadShellById?.[threadId];
      if (shell?.projectId === projectId) next.push({ threadId, title: shell.title });
    }
    const unchanged =
      next.length === previous.length &&
      next.every(
        (entry, index) =>
          entry.threadId === previous[index]?.threadId && entry.title === previous[index]?.title,
      );
    if (!unchanged) previous = next;
    return previous;
  };
}
