import { Effect } from "effect";

import type { McpToolCallResult } from "./protocol.ts";
import type { ToolEntry } from "./toolRuntime.ts";

export type AgentHostProfileId = "synara" | "lattice";

export interface AgentHostProfile {
  readonly id: AgentHostProfileId;
  readonly displayName: string;
  readonly contextTag: string;
  readonly mcpServerName: string;
  readonly mcpServerTitle: string;
  readonly browserToolsEnabled: boolean;
}

const SYNARA_HOST_PROFILE: AgentHostProfile = {
  id: "synara",
  displayName: "Synara",
  contextTag: "synara_host_context",
  mcpServerName: "synara",
  mcpServerTitle: "Synara App Control",
  browserToolsEnabled: true,
};

const LATTICE_HOST_PROFILE: AgentHostProfile = {
  id: "lattice",
  displayName: "Lattice",
  contextTag: "lattice_host_context",
  mcpServerName: "lattice",
  mcpServerTitle: "Lattice Tools",
  browserToolsEnabled: false,
};

export function resolveAgentHostProfile(
  value = process.env.AGENT_HOST_PROFILE ?? process.env.SYNARA_HOST_PROFILE,
): AgentHostProfile {
  return value?.trim().toLowerCase() === "lattice" ? LATTICE_HOST_PROFILE : SYNARA_HOST_PROFILE;
}

export const ACTIVE_AGENT_HOST_PROFILE = resolveAgentHostProfile();

export function isThreadControlWithinActiveHostBoundary(
  callerProjectId: string | undefined,
  targetProjectId: string,
): boolean {
  return ACTIVE_AGENT_HOST_PROFILE.id !== "lattice" || callerProjectId === targetProjectId;
}

const LATTICE_TOOL_ALIASES = new Map<string, string>([
  ["synara_context", "context"],
  ["synara_set_thread_goal", "set_task_goal"],
  ["synara_show_visual", "show_visual"],
]);

const LATTICE_NATIVE_TOOL_NAMES = new Set([
  "search_literature",
  "list_papers",
  "search_library",
  "fetch_paper",
  "cite",
  "upgrade_bibliography",
  "list_canvas_shapes",
  "create_canvas_shapes",
  "update_canvas_shapes",
  "delete_canvas_shapes",
  "spreadsheet_read",
  "spreadsheet_batch_update",
  "create_project_document",
  "read_editor_comments",
  "interface_map",
  "interface_change",
  "interface_undo",
  "interface_reset",
  "panel_create",
  "panel_update",
  "panel_remove",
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
]);

export function replaceModelVisibleHostBranding(value: string): string {
  if (ACTIVE_AGENT_HOST_PROFILE.id !== "lattice") return value;
  return value.replace(/synara/gi, (match) => {
    if (match === match.toUpperCase()) return "LATTICE";
    return match.startsWith("S") ? "Lattice" : "lattice";
  });
}

function replaceModelVisibleToolAliases(value: string): string {
  if (ACTIVE_AGENT_HOST_PROFILE.id !== "lattice") return value;
  let next = value;
  for (const [upstreamName, latticeName] of LATTICE_TOOL_ALIASES) {
    next = next.replaceAll(upstreamName, latticeName);
  }
  return replaceModelVisibleHostBranding(next);
}

function replaceStructuredBranding(value: unknown): unknown {
  if (typeof value === "string") return replaceModelVisibleToolAliases(value);
  if (Array.isArray(value)) return value.map(replaceStructuredBranding);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      replaceModelVisibleToolAliases(key),
      replaceStructuredBranding(nested),
    ]),
  );
}

function adaptToolResult(result: McpToolCallResult): McpToolCallResult {
  if (ACTIVE_AGENT_HOST_PROFILE.id !== "lattice") return result;
  return {
    ...result,
    content: result.content.map((part) =>
      part.type === "text" ? { ...part, text: replaceModelVisibleToolAliases(part.text) } : part,
    ),
    ...(result.structuredContent === undefined
      ? {}
      : {
          structuredContent: replaceStructuredBranding(result.structuredContent) as Record<
            string,
            unknown
          >,
        }),
  };
}

/**
 * Keep upstream tool implementations intact and adapt only their model-facing
 * catalog. Lattice exposes context, the goal switch, inline visuals, its research and
 * document tools, and the device pane;
 * browser control remains unavailable because the embedded runtime has no
 * Electron browser surface to drive.
 */
export function adaptToolsForActiveHost(tools: ReadonlyArray<ToolEntry>): ReadonlyArray<ToolEntry> {
  if (ACTIVE_AGENT_HOST_PROFILE.id !== "lattice") return tools;
  return tools.flatMap((tool) => {
    const alias = LATTICE_TOOL_ALIASES.get(tool.definition.name);
    if (!alias && !LATTICE_NATIVE_TOOL_NAMES.has(tool.definition.name)) return [];
    return [
      {
        ...tool,
        definition: {
          ...tool.definition,
          name: alias ?? tool.definition.name,
          description: replaceModelVisibleToolAliases(tool.definition.description),
          inputSchema: replaceStructuredBranding(
            tool.definition.inputSchema,
          ) as typeof tool.definition.inputSchema,
          ...(tool.definition.annotations === undefined
            ? {}
            : {
                annotations: {
                  ...tool.definition.annotations,
                  ...(tool.definition.annotations.title === undefined
                    ? {}
                    : {
                        title: replaceModelVisibleToolAliases(tool.definition.annotations.title),
                      }),
                },
              }),
        },
        handler: (args, context) => tool.handler(args, context).pipe(Effect.map(adaptToolResult)),
      },
    ];
  });
}
