import { Effect } from "effect";

import {
  LatticeInterfaceBroker,
  LatticeInterfaceBrokerError,
  type LatticeInterfaceToolName,
} from "./Services/LatticeInterfaceBroker.ts";
import { mcpToolResultError, mcpToolResultJson, type McpToolDefinition } from "./protocol.ts";
import { READ_ONLY_TOOL_ANNOTATIONS, type ToolContext, type ToolEntry } from "./toolRuntime.ts";

/**
 * Set to `true` by a Lattice host that keeps an interface config (the native
 * Mac app). Only that host can answer the interface tools, so any other host,
 * the classic app included, never shows them to the model.
 */
export const LATTICE_INTERFACE_TOOLS_ENABLED = "LATTICE_INTERFACE_TOOLS_ENABLED";

export function isLatticeInterfaceOffered(environment: NodeJS.ProcessEnv = process.env): boolean {
  const hostProfile = (environment.AGENT_HOST_PROFILE ?? environment.SYNARA_HOST_PROFILE ?? "")
    .trim()
    .toLowerCase();
  return (
    hostProfile === "lattice" &&
    environment[LATTICE_INTERFACE_TOOLS_ENABLED]?.trim().toLowerCase() === "true"
  );
}

// Every change is one entry in Lattice's interface history that interface_undo
// and Settings take back, so none of them is destructive. A repeated change or
// reset finds nothing different; a repeated undo takes back one more.
const CHANGE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
const UNDO_ANNOTATIONS = { ...CHANGE_ANNOTATIONS, idempotentHint: false } as const;

const EMPTY_SCHEMA = { type: "object", properties: {} } as const;

// Names, descriptions and schemas match the tools Lattice's MCP host lists to
// an outside agent (gpui/crates/lattice-gpui/src/mcp/tools/interface.rs), and
// Lattice validates every call against its interface map with the same code.
// Only the panel's change answer carries no window picture, so its description
// does not offer one.
const DECLARATIONS: ReadonlyArray<{
  readonly name: LatticeInterfaceToolName;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: Omit<NonNullable<McpToolDefinition["annotations"]>, "title">;
}> = [
  {
    name: "interface_map",
    title: "Read the interface map",
    description:
      "Every place of Lattice's window the writer can have changed, as it is now: each with its id, its name, where it is, whether it is hidden, and whether it is protected (never hidden), the regions with their light and dark colors, and the latest changes with who made them. Read it before interface_change, and use only its ids.",
    inputSchema: EMPTY_SCHEMA,
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
  },
  {
    name: "interface_change",
    title: "Change the interface",
    description:
      "Change Lattice's interface as the writer asked: hide places, show them again, recolor regions. It applies at once to every window, and the writer can take it back in Settings > Appearance > Interface. Use ids from interface_map. A protected place (Settings, the command palette, Reset interface) is refused, and a refused id refuses the whole call. Answers what changed.",
    inputSchema: {
      type: "object",
      properties: {
        hide: {
          type: "array",
          items: { type: "string" },
          description: "Ids of places to hide, such as titlebar.git.",
        },
        show: {
          type: "array",
          items: { type: "string" },
          description: "Ids of hidden places to show again.",
        },
        colors: {
          type: "array",
          description:
            'Region colors. A side left out stays as it is; "default" gives the side back to the theme.',
          items: {
            type: "object",
            properties: {
              region: {
                type: "string",
                description: "A region id from interface_map, such as project_tree.",
              },
              light: {
                type: "string",
                description: '#rrggbb in the light theme, or "default".',
              },
              dark: { type: "string", description: '#rrggbb in the dark theme, or "default".' },
            },
            required: ["region"],
          },
        },
      },
    },
    annotations: CHANGE_ANNOTATIONS,
  },
  {
    name: "interface_undo",
    title: "Undo an interface change",
    description:
      "Take back the latest interface change that was not taken back, whoever made it. Answers what it undid.",
    inputSchema: EMPTY_SCHEMA,
    annotations: UNDO_ANNOTATIONS,
  },
  {
    name: "interface_reset",
    title: "Reset the interface",
    description:
      "Show every place again and take every region color off, as one change that interface_undo takes back. Use it only when the writer asks for the default interface.",
    inputSchema: EMPTY_SCHEMA,
    annotations: CHANGE_ANNOTATIONS,
  },
];

/**
 * The four interface tools, relayed to the Lattice window through the shared
 * host-tools poll. Built only when the host offers them (`offered`, read from
 * the environment by default); otherwise none.
 */
export const makeLatticeInterfaceTools = (options: {
  readonly resolveWorkspaceRoot: (context: ToolContext) => Effect.Effect<string | null>;
  readonly offered?: boolean;
}) =>
  Effect.gen(function* () {
    if (!(options.offered ?? isLatticeInterfaceOffered())) return [];
    const broker = yield* LatticeInterfaceBroker;
    return DECLARATIONS.map(
      (declaration): ToolEntry => ({
        requiredCapability: declaration.annotations.readOnlyHint ? "thread:read" : "thread:write",
        // As with read_editor_comments, the window is asked only on behalf of a running turn,
        // never by a session whose turn has ended.
        requiresActiveTurn: true,
        definition: {
          name: declaration.name,
          description: declaration.description,
          inputSchema: declaration.inputSchema,
          annotations: { title: declaration.title, ...declaration.annotations },
        },
        handler: (args, context) =>
          options.resolveWorkspaceRoot(context).pipe(
            Effect.flatMap((workspaceRoot) =>
              workspaceRoot
                ? broker.invoke(workspaceRoot, declaration.name, args)
                : Effect.fail(
                    new LatticeInterfaceBrokerError(
                      "interface_workspace_unavailable",
                      "The caller task has no Lattice workspace, so no Lattice window can answer.",
                    ),
                  ),
            ),
            Effect.map(mcpToolResultJson),
            Effect.catch((error) =>
              Effect.succeed(
                mcpToolResultError(
                  JSON.stringify({ error: { code: error.code, message: error.message } }),
                ),
              ),
            ),
          ),
      }),
    ) satisfies ReadonlyArray<ToolEntry>;
  });
