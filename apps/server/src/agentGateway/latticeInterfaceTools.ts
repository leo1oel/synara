import { Effect } from "effect";

import {
  LatticeInterfaceBroker,
  LatticeInterfaceBrokerError,
  type LatticeInterfaceToolName,
} from "./Services/LatticeInterfaceBroker.ts";
import {
  mcpToolResultError,
  mcpToolResultJson,
  type McpToolCallResult,
  type McpToolDefinition,
} from "./protocol.ts";
import { READ_ONLY_TOOL_ANNOTATIONS, type ToolContext, type ToolEntry } from "./toolRuntime.ts";

/**
 * Set to `true` by a Lattice host that keeps an interface config and docks
 * agent-made panels (the native Mac app). Only that host can answer the
 * interface and panel tools, so any other host, the classic app included,
 * never shows them to the model.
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
// A second panel_create of one id is refused, and panel_remove deletes the
// panel's folder, which nothing takes back.
const PANEL_CREATE_ANNOTATIONS = { ...CHANGE_ANNOTATIONS, idempotentHint: false } as const;
const PANEL_UPDATE_ANNOTATIONS = CHANGE_ANNOTATIONS;
const PANEL_REMOVE_ANNOTATIONS = {
  ...CHANGE_ANNOTATIONS,
  destructiveHint: true,
  idempotentHint: false,
} as const;

const PANEL_PLACES = ["left", "right", "bottom"];
const PANEL_APP_READS = ["build-status", "agent-usage"];
const PANEL_PROJECT_READS = ["context", "bibliography"];

const EMPTY_SCHEMA = { type: "object", properties: {} } as const;

// Names, descriptions and schemas match the tools Lattice's MCP host lists to
// an outside agent (gpui/crates/lattice-gpui/src/mcp/tools/interface.rs and
// panel.rs), and Lattice checks every call with the same code. Only
// interface_change differs: Lattice's MCP host adds a picture of the window to
// its answer and the Agent panel's answer has none, so its description does
// not offer one. A panel tool's answer does carry the picture.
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
  {
    name: "panel_create",
    title: "Add a panel",
    description:
      "Add a panel to Lattice's window for the writer: you write a web page (plain HTML, CSS and JavaScript in one file) and Lattice shows it in a docked panel. It can read Lattice's data only through `lattice.read(topic)` and `lattice.subscribe(topic, callback)`, and only the `app_read`, `project_read`, `network` and `secrets` you list here (read the customize-lattice skill for the topics). Answers the panel's state, the page's console messages and errors, and a picture of the window with the panel in it: look at it, and fix what is wrong with panel_update. A panel that needs the network, the bibliography or saved secrets waits for the writer's yes first, and the answer says so.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Short name of lowercase letters, digits and dashes, such as agent-usage.",
        },
        title: { type: "string", description: "The panel's tab title." },
        place: {
          type: "string",
          enum: PANEL_PLACES,
          description: "Where it docks first: left, right or bottom. Default right.",
        },
        icon: {
          type: "string",
          description: "A Lucide icon name for the tab and the button, such as gauge.",
        },
        html: {
          type: "string",
          description:
            "The page, as one HTML file. Style it with the CSS variables --text, --muted, --panel, --success, --danger so it follows the theme.",
        },
        files: {
          type: "object",
          description:
            'Other text files the page loads, by path inside the panel\'s folder, such as {"app.js": "..."}.',
          additionalProperties: { type: "string" },
        },
        app_read: {
          type: "array",
          items: { type: "string", enum: PANEL_APP_READS },
          description: "App data the page reads: build-status, agent-usage.",
        },
        project_read: {
          type: "array",
          items: { type: "string", enum: PANEL_PROJECT_READS },
          description: "Project data the page reads: context, bibliography.",
        },
        network: {
          type: "array",
          items: { type: "string" },
          description: "Origins the page may fetch from, such as https://api.example.org.",
        },
        secrets: {
          type: "array",
          items: { type: "string" },
          description: "Names of saved secrets the panel needs.",
        },
        button: {
          type: "boolean",
          description: "Also add a title bar button that shows and hides the panel.",
        },
      },
      required: ["id", "title", "html"],
    },
    annotations: PANEL_CREATE_ANNOTATIONS,
  },
  {
    name: "panel_update",
    title: "Change a panel",
    description:
      "Change a panel you made with panel_create: send only what changes (`html`, `files`, `title`, `place`, `icon`, the access lists, `button`). The panel reloads. Send only the `id` to reload it and look again. Answers like panel_create.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        place: { type: "string", enum: PANEL_PLACES },
        icon: { type: "string" },
        html: { type: "string" },
        files: {
          type: "object",
          description: "Files to write by path; null removes one.",
          additionalProperties: { type: ["string", "null"] },
        },
        app_read: { type: "array", items: { type: "string", enum: PANEL_APP_READS } },
        project_read: { type: "array", items: { type: "string", enum: PANEL_PROJECT_READS } },
        network: { type: "array", items: { type: "string" } },
        secrets: { type: "array", items: { type: "string" } },
        button: { type: "boolean" },
      },
      required: ["id"],
    },
    annotations: PANEL_UPDATE_ANNOTATIONS,
  },
  {
    name: "panel_remove",
    title: "Remove a panel",
    description:
      "Remove a panel you made with panel_create: its panel and button leave the window and its folder is deleted.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    annotations: PANEL_REMOVE_ANNOTATIONS,
  },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Lattice answers a panel call with a picture of the window beside its words, as
// `picture: { mimeType: "image/png", base64 }`. The picture goes to the model as
// image content, as Lattice's MCP host sends it to an outside agent, so the model
// sees the panel without decoding anything. A picture Lattice could not take is a
// string saying why, and stays with the words.
export function latticeInterfaceToolResult(value: unknown): McpToolCallResult {
  const picture = isRecord(value) ? value.picture : undefined;
  if (
    !isRecord(value) ||
    !isRecord(picture) ||
    picture.mimeType !== "image/png" ||
    typeof picture.base64 !== "string" ||
    picture.base64.length === 0
  )
    return mcpToolResultJson(value);
  const words = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "picture"));
  return {
    content: [
      { type: "text", text: JSON.stringify(words, null, 2) },
      { type: "image", data: picture.base64, mimeType: "image/png" },
    ],
  };
}

/**
 * The four interface tools and the three panel tools, relayed to the Lattice
 * window through the shared host-tools poll. Built only when the host offers
 * them (`offered`, read from the environment by default); otherwise none.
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
            Effect.map(latticeInterfaceToolResult),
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
