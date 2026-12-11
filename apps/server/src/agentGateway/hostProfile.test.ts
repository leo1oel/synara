import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("agent host profile", () => {
  it("keeps the upstream profile as the default", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "");
    const { resolveAgentHostProfile } = await import("./hostProfile.ts");
    expect(resolveAgentHostProfile()).toMatchObject({
      id: "synara",
      mcpServerName: "synara",
    });
  });

  it("presents the Lattice research and document tools without upstream branding", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    const { adaptToolsForActiveHost, resolveAgentHostProfile } = await import("./hostProfile.ts");
    const tools = adaptToolsForActiveHost([
      {
        requiredCapability: "thread:read",
        definition: {
          name: "synara_context",
          description: "Inspect the current Synara harness.",
          inputSchema: { type: "object" },
          annotations: { title: "Synara context" },
        },
        handler: () =>
          Effect.succeed({
            content: [
              {
                type: "text" as const,
                text: '{"harness":"Synara","legacyEnv":"SYNARA_INTERNAL"}',
              },
            ],
          }),
      },
      {
        requiredCapability: "thread:write",
        definition: {
          name: "synara_create_thread",
          description: "Create a Synara thread.",
          inputSchema: {
            type: "object",
            properties: {
              model: {
                type: "string",
                description: "Use an exact value from synara_capabilities.",
              },
            },
          },
        },
        handler: () =>
          Effect.succeed({
            content: [
              {
                type: "text" as const,
                text: '{"nextTool":"synara_wait_for_threads"}',
              },
            ],
          }),
      },
      {
        requiredCapability: "literature:write",
        definition: {
          name: "cite",
          description: "Add a citation.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:read",
        definition: {
          name: "spreadsheet_read",
          description: "Read an A1 range.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:write",
        definition: {
          name: "spreadsheet_batch_update",
          description: "Update A1 ranges.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:write",
        definition: {
          name: "create_project_document",
          description: "Create a native board or spreadsheet.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:read",
        definition: {
          name: "preview_latex_figure",
          description: "Typeset a LaTeX figure and return its image.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:write",
        definition: {
          name: "synara_set_thread_goal",
          description: "Mark a Synara goal achieved.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:read",
        definition: {
          name: "synara_show_visual",
          description: "Show a Synara visual.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "literature:write",
        definition: {
          name: "fetch_web_reference",
          description: "Capture a webpage.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "literature:write",
        definition: {
          name: "remove_reference",
          description: "Remove a bibliography entry.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "thread:read",
        definition: {
          name: "synara_list_threads",
          description: "List Synara threads.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "automation:write",
        definition: {
          name: "synara_create_automation",
          description: "Create a Synara automation.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "automation:write",
        definition: {
          name: "synara_update_automation_memory",
          description: "Update Synara automation memory.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "device:control",
        definition: {
          name: "device_list",
          description: "List devices Synara can drive.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
      {
        requiredCapability: "browser:control",
        definition: {
          name: "browser_open",
          description: "Open the Synara browser.",
          inputSchema: { type: "object" },
        },
        handler: () => Effect.succeed({ content: [] }),
      },
    ]);

    expect(resolveAgentHostProfile()).toMatchObject({
      id: "lattice",
      displayName: "Lattice",
      mcpServerName: "lattice",
    });
    expect(tools.map((tool) => tool.definition.name)).toEqual([
      "context",
      "cite",
      "spreadsheet_read",
      "spreadsheet_batch_update",
      "create_project_document",
      "preview_latex_figure",
      "set_task_goal",
      "show_visual",
      "device_list",
    ]);
    expect(JSON.stringify(tools.map((tool) => tool.definition))).not.toMatch(/synara/i);

    const contextResult = await Effect.runPromise(
      tools[0]!.handler(
        {},
        {
          principal: {
            kind: "provider-session",
            sessionKey: "session",
            threadId: "thread",
            provider: "codex",
            turnId: "turn",
          },
          callerThreadId: "thread",
          callerThreadLabel: "thread",
          callerSessionKey: "session",
          callerProvider: "codex",
          callerCapabilities: new Set(["thread:read"]),
          callerTurnId: "turn",
          assertCallerTurnActive: () => Effect.void,
          jsonRpcRequestId: "request",
        },
      ),
    );
    expect(JSON.stringify(contextResult)).not.toMatch(/synara/i);
    expect(JSON.stringify(contextResult)).toContain("Lattice");
  });

  // LATT-173: only the sections whose removal made the model err stay, plus the slide hint.
  it("keeps the tested Lattice policy sections and drops the removed ones", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    vi.stubEnv("LATTICE_DEVICE_CONTROL_ENABLED", "false");
    const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });

    // S2 outside reads, S3 outside writes, S4 build, S12 TikZ preview, S14 goal, S19 .bib.
    expect(policy).toContain("request_folder_access");
    expect(policy).toContain("Never create, edit, move, or delete anything outside the project");
    expect(policy).toContain("Do not run latexmk");
    expect(policy).toContain("preview_latex_figure");
    expect(policy).toContain("set_task_goal");
    expect(policy).toContain("Never modify a .bib file directly");
    expect(policy).toContain("Use cite or upgrade_bibliography");

    // Removed with the task and automation tools (LATT-179) and the ablation's no-effect sections.
    for (const removed of [
      "create_tasks",
      "wait_for_tasks",
      "Provider-native subagents",
      "agent_capabilities",
      "list_tasks",
      "automation",
      "fetch_web_reference",
      "remove_reference",
      "create_project_document",
      "create_canvas_shapes",
      "Overleaf",
      "Editor comments",
      "local paper library",
      "Do not claim that a Lattice tool action succeeded",
      "Simulator control is unavailable",
      "[Lattice host policy",
    ]) {
      expect(policy).not.toContain(removed);
    }
    expect(policy).not.toContain("device_");
    expect(policy).not.toMatch(/synara/i);
  });

  it("replaces the slide skills with the Open Slide authoring hint and the preview sentence", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    vi.stubEnv("LATTICE_DEVICE_CONTROL_ENABLED", "false");
    const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
    const { LATTICE_SLIDE_AUTHORING_HINT } = await import("./latticeSlideHint.ts");
    const withTools = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    const withoutTools = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });

    expect(LATTICE_SLIDE_AUTHORING_HINT.split(/\s+/)).toHaveLength(216);
    expect(withTools).toContain(LATTICE_SLIDE_AUTHORING_HINT);
    expect(withTools).toContain("Use preview_presentation_page");
    expect(withTools).toContain("katex.renderToString");
    expect(withTools).toContain("themes/<id>.demo.tsx");
    // The hint is plain authoring knowledge; the preview sentence needs the tool.
    expect(withoutTools).toContain(LATTICE_SLIDE_AUTHORING_HINT);
    expect(withoutTools).not.toContain("preview_presentation_page");
    expect(withoutTools).not.toContain("request_folder_access");
  });

  it("advertises device tools only when the Lattice host grants that entitlement", async () => {
    vi.stubEnv("AGENT_HOST_PROFILE", "lattice");
    vi.stubEnv("LATTICE_DEVICE_CONTROL_ENABLED", "true");
    const { renderSynaraHarnessPolicy } = await import("./harnessPolicy.ts");
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });

    expect(policy).toContain("device_list first");
    expect(policy).not.toContain("Simulator control is unavailable");
  });
});
