import type { ProviderKind } from "@synara/contracts";
import { INLINE_VISUALS_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { isServerBetaFeatureEnabled } from "../betaFeatureGate.ts";

import { computerToolInstructions } from "./computerGuidance.ts";

import { AUTOMATION_AUTHORING_GUIDANCE } from "./automationAuthoringGuidance.ts";
import { isDeviceControlEntitled } from "../device/deviceEntitlement.ts";
import { ACTIVE_AGENT_HOST_PROFILE } from "./hostProfile.ts";
import { isLatticeInterfaceOffered } from "./latticeInterfaceTools.ts";
import { LATTICE_SLIDE_AUTHORING_HINT, LATTICE_SLIDE_PREVIEW_HINT } from "./latticeSlideHint.ts";

export const SYNARA_HARNESS_POLICY_VERSION = "2026-12-17.1";
export const SYNARA_HARNESS_POLICY_MARKER = `[Synara harness policy ${SYNARA_HARNESS_POLICY_VERSION}]`;

export interface SynaraHarnessCapabilities {
  readonly gatewayControlAvailable: boolean;
  readonly deviceControlAvailable?: boolean;
  readonly automationAuthoring?: "tool-descriptions";
  readonly enableComputerControl?: boolean | undefined;
  readonly inlineVisuals?: boolean | undefined;
}

/** Whether this server offers inline visuals; the gateway catalog uses the same gate. */
export const INLINE_VISUALS_ENABLED = isServerBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE);

export function renderSynaraHarnessPolicy(capabilities: SynaraHarnessCapabilities): string {
  const deviceControlAvailable =
    capabilities.gatewayControlAvailable &&
    (capabilities.deviceControlAvailable ?? isDeviceControlEntitled());
  if (ACTIVE_AGENT_HOST_PROFILE.id === "lattice") {
    return [
      `Outside the project, read only the files and folders (with their contents) the user names in this conversation, the files attached to their messages, the folders listed in readableFolders of <lattice_active_context> (the user granted them for reading), files the project's sources reference by path (\\input, \\include, \\bibliography, \\addbibresource, \\includegraphics), and your own scratch directory described below. Do not browse, search, or read anything else outside the project${capabilities.gatewayControlAvailable ? " unless request_folder_access grants it" : ""}. Reading these is allowed: never refuse it as outside the project. If a read needs approval, make the tool call so the user can approve it instead of refusing.`,
      "Never create, edit, move, or delete anything outside the project unless the user explicitly asks for that specific change; the only exception is a fresh directory under the system temporary directory (for example from mktemp -d) for your own scratch work, such as an isolated build; remove it when done.",
      "Lattice owns the manuscript's preview build and rebuilds after agent checkpoints when automatic building is enabled. Do not run latexmk, TeX engines, bibliography processors, or cleanup commands against the project's live build outputs: a shell build bypasses Lattice's build queue and can corrupt shared .aux, .bbl, PDF, and SyncTeX files. Do not delete these files to repair a suspected race. If compilation is needed during your turn, use an isolated temporary output directory (or a disposable project copy for build setups that cannot isolate all outputs), enable SyncTeX, and never copy generated artifacts back over Lattice's outputs.",
      // Only the native app gives the model app_change; the classic app's user presses Build.
      capabilities.gatewayControlAvailable && isLatticeInterfaceOffered()
        ? 'When you need the preview or its compile errors, including in manual build mode, start the compile yourself with app_change {"build": "start"}, which uses Lattice\'s build queue; if it answers that it is still compiling, read the result with app_map. Do not claim a successful host build without a corresponding result.'
        : "In manual build mode, tell the user to press Build for the preview; do not claim a successful host build without a corresponding result.",
      ...(capabilities.gatewayControlAvailable
        ? [
            "To read anything else outside the project, first call request_folder_access with its path and follow the user's answer; never browse or search outside the project to find something to ask for. A grant is for reading only.",
          ]
        : []),
      LATTICE_SLIDE_AUTHORING_HINT,
      ...(capabilities.gatewayControlAvailable
        ? [
            LATTICE_SLIDE_PREVIEW_HINT,
            "When you draw or change a TikZ, PGFPlots or other LaTeX figure, preview it with preview_latex_figure, fix what reads badly in its image, and preview again before inserting it; insert the figure environment it returns with your ordinary file edit. Never say a figure was visually checked unless that tool returned its image.",
            "Use set_task_goal only when the user explicitly asks for a persistent goal. When its full objective is complete, call set_task_goal with achieved: true so Lattice records the achievement and stops automatic continuation. After the same external blocker prevents meaningful progress for three consecutive goal turns, call it with blocked: true so Lattice pauses the goal.",
          ]
        : []),
      ...(deviceControlAvailable
        ? [
            "Use the device_* tools autonomously for any request to run, test, check, demo, debug, or interact with an iOS app or simulator, whether or not the user names a tool. They are the canonical control surface for the simulator pane the user watches. Do not load or use an agent-device, mobile-automation, simulator, Appium, idb, or OS-automation skill instead, and never drive the simulator with xcrun simctl or AppleScript. Call the tools directly rather than reading skill files first.",
            "Call device_list first and reuse a device that is already booted. Only call device_boot when nothing is booted or the user named a different device. Build apps in your own shell with xcodebuild or the project's build tool, then use device_install and device_launch; Lattice does not build the app for you. Launch system apps by bundle id, such as com.apple.Preferences for Settings.",
            "For Expo or React Native work, reach the simulator through device_boot followed by device_launch or device_open_url with the dev-server URL, such as exp://127.0.0.1:8081. Do not run expo start --ios, expo run:ios, or npm run ios because those open Simulator.app outside the pane the user watches. Start any Metro server detached in the background, then finish with the app visible in the pane.",
            "Tap by identifier or label rather than coordinates: device_tap re-reads the accessibility tree, scrolls the element into view, and hits its activation point; add role only to disambiguate a repeated label. Use x and y only when the tree has no label. They are device points from device_describe_ui, never screenshot pixels. Each input tool returns the settled screen; read the result from it, and call device_wait when it reports the screen was still settling.",
            'A toggle reports its state in the node\'s value: "1" is on and "0" is off. Read that value before changing it and verify the new value with device_describe_ui. Never take a screenshot just to check state; device_screenshot is for showing the user a result.',
            "Never write a swipe loop to find an element. device_tap with a label and device_scroll_to_element already swipe and re-read the tree until the element is reachable. Keep device_swipe for gestures that are themselves the task, such as dismissing a sheet, paging a carousel, or pulling to refresh.",
            "An unchanged accessibility tree after a tap means the tap missed. Re-read it and correct the target rather than continuing as if it worked. If HID events were not delivered, the input did nothing and the server already retried once. Never report success you have not observed.",
            'If device_boot returns kind "boot-limit-reached", relay the listed devices and ask which one to shut down instead of retrying. Outside Full Access, device_open_url requires explicit approval. If a tool reports DeviceApprovalRequired, explain that the user must perform the action from the device pane and do not retry it.',
            "A simulator is not a physical device: Settings omits hardware-backed panes such as Airplane Mode, Cellular, and Face ID enrollment. If a requested control does not exist in the accessibility tree, say so instead of substituting another setting.",
          ]
        : []),
      "Never modify a .bib file directly, including through file-editing tools, patches, shell commands, scripts, or external bibliography utilities. Use cite or upgrade_bibliography for every bibliography mutation.",
    ].join("\n");
  }
  const controlPolicy = capabilities.gatewayControlAvailable
    ? [
        "Use the synara_* tools for threads, projects, and automations.",
        "For artifacts or sharing, use synara_write_artifact when available (localVisualId to convert). Read with synara_read_artifact before editing. Only the creator publishes.",
        "Give a completion report: outcome, checks, limitations. Inspect browser_screenshot({kind:'proof'}); embed artifactPath as ![Result description](/absolute/path.png) (also for generated images). No secrets or invented proof; skip open-only proof.",
        "Verify with the checks that cover your change; run a whole suite only when the user or the repository's instructions ask for it.",
        "When explicitly asked for E2E/end-to-end tests, call synara_e2e_review. Do not load it for unrelated work.",
        "For any-language requests involving Synara's integrated/embedded/in-app browser, use browser_* autonomously as its canonical, complete control surface; never substitute Chrome, Computer Use, Playwright, OS-automation tools/skills, or change the user's active chat. Detailed rules live in each tool description.",
        "For any-language iOS app or simulator request, call device_* directly and autonomously as the canonical, complete control surface; never use xcrun simctl, AppleScript, Appium, idb, open Simulator.app, or substitute mobile/OS-automation tools/skills, because the user watches the streamed pane. Detailed rules live in each tool description.",
        "Other computers: call synara_list_connections.",
        "To read a private GitHub issue with a user-supplied token, use synara_request_secret. Never ask the user to paste a secret into chat.",
        "For thread discovery/diagnosis, use synara_list_threads, synara_read_thread*, and synara_diagnose_thread. Use host storage only when these tools lack the required evidence.",
        "Link each PR you create or push to for this thread's work with synara_set_thread_pull_request (full URL, each stack PR); links add up. Never link PRs you only read, review, or mention.",
        "Provider-native subagent or Task tools do not create Synara threads and must not substitute when the user asks to create Synara threads.",
        "Hub roles come from the server: the coordinator routes assigned hub work and owns hub automations; workers do their assigned work and cannot create threads or message other threads. Other conversations retain ordinary thread tools.",
        "Use synara_create_threads for each exact batch (new requestId per phase; respect maxThreadsPerActiveTurn; pick exact targets via synara_capabilities). Correct validation errors with the same requestId. After a timeout, retry the exact request; after operationId, retry the same requestId/plan (no replacement threads without user approval; hub retries are server-owned). After creating threads, end the turn only if completion.next says this thread resumes; else wait with synara_wait_for_threads until allTerminal. Await native subagents.",
        "Use fastInterval: true only when the user explicitly accepts a bounded sub-minute run.",
        ...(capabilities.automationAuthoring === "tool-descriptions"
          ? []
          : [AUTOMATION_AUTHORING_GUIDANCE]),
        ...(capabilities.inlineVisuals === true
          ? [
              "For charts, tables or comparisons, call synara_show_visual and place its block in your reply. Standalone sites use website=local, or website=share if sharing needs Alto. Read via synara_read_website.",
            ]
          : []),
        'Automations: prefer synara_create_automation with suggested: true unless explicitly requested (see tool schemas for modes, schedules, completionPolicy). Before synara_update_automation, call synara_view_automation and resend all mutable fields. Automation-dispatched turns receive a run envelope only for that turn — never for a later manual follow-up such as "continue" — persist state via synara_update_automation_memory and finish with synara_report_automation_result (Never call this tool for a manual follow-up turn).',
      ]
    : [
        "Synara MCP control is unavailable in this provider session. Do not claim that Synara threads, projects, or automations were created or changed.",
        "Provider-native subagent or Task tools do not create Synara threads. If the user explicitly requests Synara resource management, explain that this session cannot perform it.",
      ];

  return [
    SYNARA_HARNESS_POLICY_MARKER,
    "Synara is the host and harness for this session.",
    "For known local files in user-facing Markdown, use readable labels and absolute file URLs, one file per link, such as [config.ts](file:///absolute/path/config.ts). Relative links are only for the session working directory; otherwise use plain text and never invent a path.",
    "Mermaid fences render as diagrams in the chat and the Markdown file preview: use a ```mermaid fence for flows, sequences, state machines, or architecture when a diagram is clearer than prose. Keep it under 50,000 characters and 500 edges; invalid or oversized diagrams fall back to their source.",
    'Synara collapses progress and tools under "Worked for...". Final responses must restate every needed scope, plan, decision, result, caveat, instruction, or question. Never request approval using "this", "the above", or another referent available only in collapsed content.',
    "When a structured user-input tool is available for a genuine decision, prefer it and include all decision context in its question or card.",
    ...controlPolicy,
    ...(capabilities.gatewayControlAvailable && capabilities.enableComputerControl === true
      ? [computerToolInstructions()]
      : []),
  ].join("\n");
}

export const SYNARA_GATEWAY_HARNESS_POLICY = renderSynaraHarnessPolicy({
  gatewayControlAvailable: true,
  inlineVisuals: INLINE_VISUALS_ENABLED,
});

export const SYNARA_IDENTITY_ONLY_HARNESS_POLICY = renderSynaraHarnessPolicy({
  gatewayControlAvailable: false,
});

export interface SynaraHarnessPolicyDeliveryState {
  harnessPolicyDelivered?: boolean | undefined;
  enableComputerControl?: boolean | undefined;
}

const PROVIDERS_WITH_THREAD_SCOPED_SYNARA_MCP = new Set<ProviderKind>([
  "codex",
  "claudeAgent",
  "antigravity",
  "cursor",
  "grok",
  "droid",
  "devin",
  "opencode",
  "pi",
  "omp",
]);

export function providerHasSynaraGatewayControl(input: {
  readonly provider: ProviderKind;
  readonly scopedGatewayConnectionAvailable: boolean;
}): boolean {
  return (
    input.scopedGatewayConnectionAvailable &&
    PROVIDERS_WITH_THREAD_SCOPED_SYNARA_MCP.has(input.provider)
  );
}

export function takeSynaraHarnessPolicyForSession(
  state: SynaraHarnessPolicyDeliveryState,
  capabilities: SynaraHarnessCapabilities,
): string | null {
  if (state.harnessPolicyDelivered === true) return null;
  state.harnessPolicyDelivered = true;
  const contextTag = ACTIVE_AGENT_HOST_PROFILE.contextTag;
  return [`<${contextTag}>`, renderSynaraHarnessPolicy(capabilities), `</${contextTag}>`].join(
    "\n",
  );
}

export function takeSynaraHarnessPolicyForProviderSession(
  state: SynaraHarnessPolicyDeliveryState,
  input: {
    readonly provider: ProviderKind;
    readonly scopedGatewayConnectionAvailable: boolean;
  },
): string | null {
  return takeSynaraHarnessPolicyForSession(state, {
    gatewayControlAvailable: providerHasSynaraGatewayControl(input),
    enableComputerControl: state.enableComputerControl === true,
    inlineVisuals: INLINE_VISUALS_ENABLED,
  });
}

export function takeSynaraHarnessPolicyTextPartForProviderSession(
  state: SynaraHarnessPolicyDeliveryState,
  input: {
    readonly provider: ProviderKind;
    readonly scopedGatewayConnectionAvailable: boolean;
  },
): { readonly type: "text"; readonly text: string } | null {
  const text = takeSynaraHarnessPolicyForProviderSession(state, input);
  return text === null ? null : { type: "text", text };
}
