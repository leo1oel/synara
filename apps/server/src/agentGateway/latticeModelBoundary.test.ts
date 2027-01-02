import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Lattice model boundary", () => {
  it.each([true, false])(
    "keeps LaTeX build ownership with the host (gateway: %s)",
    async (gatewayControlAvailable) => {
      vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
      const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
      const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable });
      expect(policy).toContain("Do not run latexmk");
      expect(policy).toContain("isolated temporary output directory");
      expect(policy).toContain("manual build mode");
    },
  );

  // Only the native app has app_change; elsewhere the user still presses Build.
  it("has the native app's model compile by itself and the classic app's ask the user", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
    const classic = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    expect(classic).toContain("press Build");
    expect(classic).not.toContain("app_change");
    vi.stubEnv("LATTICE_INTERFACE_TOOLS_ENABLED", "true");
    const native = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    expect(native).toContain('app_change {"build": "start"}');
    expect(native).not.toContain("press Build");
  });

  it.each([true, false])(
    "lets the model read what the user names outside the project, and nothing else (gateway: %s)",
    async (gatewayControlAvailable) => {
      vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
      const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
      const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable });
      expect(policy).not.toContain("project boundary");
      expect(policy).toContain("the user names in this conversation");
      expect(policy).toContain("files attached to their messages");
      expect(policy).toContain("Do not browse, search, or read anything else outside the project");
      expect(policy).toContain("files the project's sources reference by path");
      expect(policy).toContain("never refuse it as outside the project");
      expect(policy).toContain("a fresh directory under the system temporary directory");
      expect(policy).toContain("so the user can approve it");
      expect(policy).toContain("Never create, edit, move, or delete anything outside the project");
    },
  );

  it.each([true, false])(
    "leaves out the Mermaid hint that standalone Synara gives (gateway: %s)",
    async (gatewayControlAvailable) => {
      vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
      const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
      const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable });
      expect(policy).toContain("Lattice owns the manuscript's preview build");
      expect(policy).not.toMatch(/mermaid/i);
    },
  );

  it("sends reads beyond what the user named through request_folder_access when the session has it", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
    const scoped = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    expect(scoped).toContain("readableFolders of <lattice_active_context>");
    expect(scoped).toContain(
      "read anything else outside the project unless request_folder_access grants it",
    );
    expect(scoped).toContain("first call request_folder_access");
    expect(scoped).toContain("A grant is for reading only.");
    const unscoped = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });
    expect(unscoped).toContain("readableFolders of <lattice_active_context>");
    expect(unscoped).not.toContain("request_folder_access");
  });

  it("removes upstream branding from provider prompts and MCP identity", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    const [
      harness,
      protocol,
      injection,
      codex,
      claude,
      planMode,
      debugMode,
      goalMode,
      checkpoints,
      hostProfile,
    ] = await Promise.all([
      import("./harnessPolicy.ts"),
      import("./protocol.ts"),
      import("./mcpInjection.ts"),
      import("../codexAppServerManager.ts"),
      import("../provider/Layers/ClaudeAdapter.ts"),
      import("../provider/planMode.ts"),
      import("../provider/debugMode.ts"),
      import("../provider/goalMode.ts"),
      import("../checkpointing/Utils.ts"),
      import("./hostProfile.ts"),
    ]);

    const modelVisible = JSON.stringify({
      harness: harness.renderSynaraHarnessPolicy({ gatewayControlAvailable: true }),
      sessionHarness: harness.takeSynaraHarnessPolicyForSession(
        {},
        { gatewayControlAvailable: true },
      ),
      mcp: protocol.buildMcpInitializeResult({
        requestedProtocolVersion: "2025-06-18",
        serverVersion: "test",
        instructions: "Lattice tools",
      }),
      mcpConfig: injection.buildCodexMcpConfigToml("http://127.0.0.1/mcp"),
      codexPlan: codex.CODEX_PLAN_MODE_DEVELOPER_INSTRUCTIONS,
      codexDefault: codex.CODEX_DEFAULT_MODE_DEVELOPER_INSTRUCTIONS,
      codexClient: codex.buildCodexInitializeParams(),
      claude: claude.buildEmbeddedClaudeSystemPromptAppend(true),
      genericPlan: planMode.PROVIDER_PLAN_MODE_PROMPT_PREFIX,
      genericDebug: debugMode.PROVIDER_DEBUG_MODE_PROMPT_PREFIX,
      goal: goalMode.withProviderGoalPrompt({ text: "continue", goal: "Finish the paper" }),
      goalContinuation: goalMode.buildGoalContinuationInput(),
      checkpointRefPrefix: checkpoints.CHECKPOINT_REFS_PREFIX,
    });

    expect(modelVisible).not.toMatch(/synara/i);
    expect(modelVisible).toContain("Lattice");
    expect(modelVisible).toContain("mcp_servers.lattice");
    expect(modelVisible).toContain("lattice_host_context");
    expect(modelVisible).toContain("lattice_debug_mode");
    expect(modelVisible).toContain("lattice_goal");
    expect(modelVisible).toContain("set_task_goal");
    expect(modelVisible).toContain("refs/lattice/checkpoints");
    expect(hostProfile.isThreadControlWithinActiveHostBoundary("project-a", "project-a")).toBe(
      true,
    );
    expect(hostProfile.isThreadControlWithinActiveHostBoundary("project-a", "project-b")).toBe(
      false,
    );
  });
});
