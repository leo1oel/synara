// FILE: mcpTransport.lattice.test.ts
// Purpose: Rule under the Lattice host profile: for every provider, the tool list the model is
//          shown is exactly Lattice's allowlist (plus the four interface tools and the three panel
//          tools where the host offers them), and the find/call fallback (#2386) is neither
//          advertised nor callable.
//          The allowlist is typed here as it stood in a99d83223. The catalog is a sample (the
//          allowlist under its upstream names plus a few other upstream tools), so the test fails
//          when an allowlist entry is dropped or renamed or the fallback is advertised, but not
//          when a new name is added to the aliases without a sample entry.
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";
import { afterAll, vi } from "vitest";

// The host profile is read once at import time, so it is set before any import below runs.
const previousHostProfile = vi.hoisted(() => {
  const previous = process.env.AGENT_HOST_PROFILE;
  process.env.AGENT_HOST_PROFILE = "lattice";
  return previous;
});

import { adaptToolsForActiveHost } from "./hostProfile.ts";
import { makeLatticeInterfaceTools } from "./latticeInterfaceTools.ts";
import { makeThread, makeTransport, post } from "./mcpTransportTestHarness.ts";
import { LatticeInterfaceBroker } from "./Services/LatticeInterfaceBroker.ts";
import { CALL_TOOL_TOOL_NAME, FIND_TOOLS_TOOL_NAME } from "./toolFallback.ts";
import type { ToolEntry } from "./toolRuntime.ts";

// The catalog the fork served before the LATT-175 trim; the upstream names of
// these tools are still registered, so the allowlist must hide the removed ones.
const LATTICE_CATALOG_FROM_A99D83223 = [
  "context",
  "agent_capabilities",
  "list_projects",
  "list_tasks",
  "read_task",
  "read_task_activity",
  "read_task_events",
  "read_task_runtime_events",
  "diagnose_task",
  "wait_for_tasks",
  "create_tasks",
  "create_task",
  "send_message_to_task",
  "interrupt_task",
  "set_task_title",
  "set_task_archived",
  "set_task_goal",
  "create_automation",
  "list_automations",
  "view_automation",
  "update_automation_memory",
  "update_automation",
  "cancel_automation",
  "report_automation_result",
  "show_visual",
  "search_literature",
  "list_papers",
  "search_library",
  "fetch_paper",
  "cite",
  "fetch_web_reference",
  "upgrade_bibliography",
  "remove_reference",
  "list_canvas_shapes",
  "create_canvas_shapes",
  "update_canvas_shapes",
  "delete_canvas_shapes",
  "spreadsheet_read",
  "spreadsheet_batch_update",
  "create_project_document",
  "read_editor_comments",
  "preview_presentation_page",
  "preview_latex_figure",
  "request_folder_access",
  "device_list",
  "device_boot",
  "device_configure",
  "device_install",
  "device_launch",
  "device_open_url",
  "device_tap",
  "device_swipe",
  "device_type",
  "device_press_button",
  "device_screenshot",
  "device_describe_ui",
  "device_scroll_to_element",
  "device_wait",
  "device_logs",
] as const;

// LATT-175: task coordination, automations, fetch_web_reference and remove_reference are
// gone from the model's catalog; the research and document tools plus the device pane stay.
const REMOVED_LATTICE_TOOLS: ReadonlySet<string> = new Set([
  "agent_capabilities",
  "list_projects",
  "list_tasks",
  "read_task",
  "read_task_activity",
  "read_task_events",
  "read_task_runtime_events",
  "diagnose_task",
  "wait_for_tasks",
  "create_tasks",
  "create_task",
  "send_message_to_task",
  "interrupt_task",
  "set_task_title",
  "set_task_archived",
  "create_automation",
  "list_automations",
  "view_automation",
  "update_automation_memory",
  "update_automation",
  "cancel_automation",
  "report_automation_result",
  "fetch_web_reference",
  "remove_reference",
]);
const LATTICE_ALLOWLIST = LATTICE_CATALOG_FROM_A99D83223.filter(
  (name) => !REMOVED_LATTICE_TOOLS.has(name),
);

// What the upstream catalog calls the tools Lattice renames, then names Lattice never exposes.
const UPSTREAM_NAME_OF_RENAMED: Record<string, string> = {
  context: "synara_context",
  agent_capabilities: "synara_capabilities",
  list_projects: "synara_list_projects",
  list_tasks: "synara_list_threads",
  read_task: "synara_read_thread",
  read_task_activity: "synara_read_thread_activity",
  read_task_events: "synara_read_thread_events",
  read_task_runtime_events: "synara_read_thread_runtime_events",
  diagnose_task: "synara_diagnose_thread",
  wait_for_tasks: "synara_wait_for_threads",
  create_tasks: "synara_create_threads",
  create_task: "synara_create_thread",
  send_message_to_task: "synara_send_message",
  interrupt_task: "synara_interrupt_thread",
  set_task_title: "synara_set_thread_title",
  set_task_archived: "synara_set_thread_archived",
  set_task_goal: "synara_set_thread_goal",
  create_automation: "synara_create_automation",
  list_automations: "synara_list_automations",
  view_automation: "synara_view_automation",
  update_automation_memory: "synara_update_automation_memory",
  update_automation: "synara_update_automation",
  cancel_automation: "synara_cancel_automation",
  report_automation_result: "synara_report_automation_result",
  show_visual: "synara_show_visual",
};
const NEVER_EXPOSED = [
  "synara_request_secret",
  "browser_navigate",
  "synara_list_mates",
  "design_create_artifact",
  // Exa trains on queries, so Lattice does not offer it (approved 2.7.1 merge plan).
  "synara_web_search",
];

const tool = (name: string): ToolEntry => ({
  definition: { name, description: `Tool ${name}.`, inputSchema: { type: "object" } },
  requiredCapability: "thread:read",
  handler: () => Effect.succeed({ content: [{ type: "text" as const, text: "ok" }] }),
});

const upstreamCatalog = adaptToolsForActiveHost([
  ...LATTICE_CATALOG_FROM_A99D83223.map((name) => tool(UPSTREAM_NAME_OF_RENAMED[name] ?? name)),
  ...NEVER_EXPOSED.map(tool),
]);

// The tools Lattice's native app answers, under the names its MCP host gives them
// (gpui/crates/lattice-gpui/src/mcp/tools/interface.rs and panel.rs in Lattice).
const LATTICE_INTERFACE_TOOLS = [
  "interface_map",
  "interface_change",
  "interface_undo",
  "interface_reset",
  "panel_create",
  "panel_update",
  "panel_remove",
] as const;

// The real declarations, so a dropped or renamed one fails the check below.
const interfaceTools = (offered: boolean) =>
  Effect.runSync(
    makeLatticeInterfaceTools({
      resolveWorkspaceRoot: () => Effect.succeed("/workspace"),
      offered,
    }).pipe(
      Effect.provideService(LatticeInterfaceBroker, {
        invoke: () => Effect.die("listing never calls a tool"),
        complete: () => Effect.succeed(false),
      }),
    ),
  );

const listBody = { jsonrpc: "2.0", id: "list", method: "tools/list" };
const namesOf = (body: unknown): string[] =>
  (body as { result: { tools: Array<{ name: string }> } }).result.tools.map((entry) => entry.name);

describe("Lattice host profile tool boundary", () => {
  afterAll(() => {
    if (previousHostProfile === undefined) delete process.env.AGENT_HOST_PROFILE;
    else process.env.AGENT_HOST_PROFILE = previousHostProfile;
  });

  it.effect.each(PROVIDER_DESCRIPTORS.map((descriptor) => descriptor.kind))(
    "shows %s exactly the Lattice allowlist, with no find/call fallback",
    (provider) =>
      Effect.gen(function* () {
        const transport = makeTransport({
          threads: [makeThread(`thread-${provider}`, provider)],
          tools: upstreamCatalog,
          provider,
        });
        const names = namesOf((yield* post(transport, "token-1", listBody)).body);
        assert.deepEqual(names.toSorted(), LATTICE_ALLOWLIST.toSorted());
      }),
  );

  it("keeps the trimmed Agent Panel tools (library and canvas not yet merged), besides device and folder access", () => {
    assert.deepEqual(
      LATTICE_ALLOWLIST.filter(
        (name) => !name.startsWith("device_") && name !== "request_folder_access",
      ).toSorted(),
      [
        "cite",
        "context",
        "create_canvas_shapes",
        "create_project_document",
        "delete_canvas_shapes",
        "fetch_paper",
        "list_canvas_shapes",
        "list_papers",
        "preview_latex_figure",
        "preview_presentation_page",
        "read_editor_comments",
        "search_library",
        "search_literature",
        "set_task_goal",
        "show_visual",
        "spreadsheet_batch_update",
        "spreadsheet_read",
        "update_canvas_shapes",
        "upgrade_bibliography",
      ],
    );
  });

  it.effect("refuses the fallback tools by name for the provider that would advertise them", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-agy", "antigravity")],
        tools: upstreamCatalog,
        provider: "antigravity",
      });
      for (const name of [FIND_TOOLS_TOOL_NAME, CALL_TOOL_TOOL_NAME]) {
        const response = yield* post(transport, "token-1", {
          jsonrpc: "2.0",
          id: `call-${name}`,
          method: "tools/call",
          params: { name, arguments: {} },
        });
        assert.propertyVal(
          (response.body as { error?: { message: string } }).error,
          "message",
          `Unknown tool "${name}".`,
        );
      }
    }),
  );

  // A pre-warmed Claude lists its tools before the draft chat has a thread, through its own path.
  it.effect.each(PROVIDER_DESCRIPTORS.map((descriptor) => descriptor.kind))(
    "holds a %s draft chat to the same allowlist before its thread exists",
    (provider) =>
      Effect.gen(function* () {
        const transport = makeTransport({
          threads: [],
          draftThreads: ["thread-draft"],
          tools: upstreamCatalog,
          provider,
        });
        const names = namesOf((yield* post(transport, "token-draft-1", listBody)).body);
        assert.deepEqual(names.toSorted(), LATTICE_ALLOWLIST.toSorted());
        for (const name of [FIND_TOOLS_TOOL_NAME, CALL_TOOL_TOOL_NAME]) {
          const response = yield* post(transport, "token-draft-1", {
            jsonrpc: "2.0",
            id: `call-${name}`,
            method: "tools/call",
            params: { name, arguments: {} },
          });
          // Every call on a draft is refused before the tool is looked up.
          assert.include(JSON.stringify(response.body), "caller_thread_pending");
        }
      }),
  );

  // Bounded check over every case: each provider, with the host offering its interface or
  // not, in a running task or a pre-warmed draft chat.
  it.effect(
    "shows the interface and panel tools beside the allowlist only where the host offers them",
    () =>
      Effect.gen(function* () {
        const cases = PROVIDER_DESCRIPTORS.flatMap(({ kind: provider }) =>
          [true, false].flatMap((offered) =>
            (["task", "draft"] as const).map((chat) => ({ provider, offered, chat })),
          ),
        );
        for (const { provider, offered, chat } of cases) {
          const transport = makeTransport({
            threads: chat === "task" ? [makeThread(`thread-${provider}`, provider)] : [],
            draftThreads: chat === "draft" ? ["thread-draft"] : [],
            tools: [...upstreamCatalog, ...adaptToolsForActiveHost(interfaceTools(offered))],
            provider,
          });
          const token = chat === "task" ? "token-1" : "token-draft-1";
          const names = namesOf((yield* post(transport, token, listBody)).body);
          const expected = offered
            ? [...LATTICE_ALLOWLIST, ...LATTICE_INTERFACE_TOOLS]
            : [...LATTICE_ALLOWLIST];
          assert.deepEqual(
            names.toSorted(),
            expected.toSorted(),
            JSON.stringify({ provider, offered, chat }),
          );
        }
      }),
  );
});
