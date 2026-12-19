// FILE: useLatticeThreadTitles.ts
// Purpose: Tells Lattice the title of every chat in the embedded panel's project
// (`synara:thread-titles`), so its History drawer renames the checkpoint rows of a
// chat renamed while another one is open.
// Layer: Chat embed integration

import type { ProjectId } from "@synara/contracts";
import { useEffect, useMemo } from "react";

import { embedWorkspaceMatches, postThreadTitlesToLattice, readEmbedMode } from "../../embedMode";
import { createLatticeThreadTitlesSelector } from "../../lib/latticeThreadTitles";
import { useStore } from "../../store";

export interface LatticeThreadTitlesOptions {
  /** Only the panel's focused chat reports; side and inactive panes stay quiet. */
  enabled: boolean;
  projectId: ProjectId | null;
  projectCwd: string | null;
}

export function useLatticeThreadTitles(options: LatticeThreadTitlesOptions): void {
  const { enabled, projectId, projectCwd } = options;
  const selectTitles = useMemo(
    () => createLatticeThreadTitlesSelector(enabled ? projectId : null),
    [enabled, projectId],
  );
  const titles = useStore(selectTitles);

  // Also sent on mount, so a host that just reloaded this frame has the current titles.
  useEffect(() => {
    if (!enabled || !projectId) return;
    const config = readEmbedMode();
    if (!config?.hostOrigin || !embedWorkspaceMatches(config, projectCwd)) return;
    postThreadTitlesToLattice(config, titles);
  }, [enabled, projectCwd, projectId, titles]);
}
