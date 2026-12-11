import { afterEach, describe, expect, it, vi } from "vitest";

import { getClaudeArtifactCommandNotice } from "./claudeArtifactCommands";

const embed = vi.hoisted(() => ({ on: false }));
vi.mock("~/embedMode", () => ({ isSynaraEmbedMode: () => embed.on }));

describe("getClaudeArtifactCommandNotice", () => {
  const base = { provider: "claudeAgent" as const, command: "design" };
  afterEach(() => {
    embed.on = false;
  });

  // The Lattice panel has no Synara Design: its switch still covers /design.
  it("names the switch that covers /design in the Lattice panel", () => {
    embed.on = true;
    const notice = getClaudeArtifactCommandNotice({ ...base, artifacts: "disabled" });
    expect(notice?.detail).toContain('Turn on "Artifacts, /design and /slides"');
  });

  it("stays silent when artifacts are live or discovery has not reported yet", () => {
    expect(getClaudeArtifactCommandNotice({ ...base, artifacts: "available" })).toBeNull();
    expect(getClaudeArtifactCommandNotice({ ...base, artifacts: undefined })).toBeNull();
  });

  it("points at the setting while artifacts are off", () => {
    const notice = getClaudeArtifactCommandNotice({ ...base, artifacts: "disabled" });
    expect(notice?.summary).toContain("Settings → Providers → Claude");
    expect(notice?.detail).toContain("/design needs Claude Artifacts");
  });

  it("ignores other commands and providers", () => {
    expect(
      getClaudeArtifactCommandNotice({ ...base, artifacts: "disabled", command: "compact" }),
    ).toBeNull();
    expect(
      getClaudeArtifactCommandNotice({ ...base, artifacts: "disabled", provider: "codex" }),
    ).toBeNull();
  });
});
