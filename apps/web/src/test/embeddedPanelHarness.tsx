import {
  CheckpointRef,
  COMPUTER_WS_METHODS,
  DEVICE_WS_METHODS,
  type MessageId,
  ORCHESTRATION_WS_METHODS,
  type OrchestrationReadModel,
  ProjectId,
  ThreadId,
  type TurnId,
  WS_COMPATIBILITY_QUERY,
  WS_METHODS,
  type WsWelcomePayload,
} from "@synara/contracts";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { http, HttpResponse, ws } from "msw";
import { setupWorker } from "msw/browser";
import { StrictMode } from "react";
import { expect, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { applyEmbedTheme, type EmbedModeConfig } from "../embedMode";
import { getRouter } from "../router";
import { useStore } from "../store";
import { initialState } from "../storeState";
import { resetWsNativeApiForTest } from "../wsNativeApi";
import {
  createBrowserTestServerConfig,
  createBrowserTestServerSettings,
  createFullscreenTestHost,
} from "./browserHarness";
import {
  createShellSnapshotFromReadModel,
  type EffectRpcWebSocketClient,
  flattenEffectRpcRequestPayload,
  readEffectRpcClientMessage,
  sendEffectRpcChunk,
  sendEffectRpcExit,
} from "./effectRpcWebSocketMock";

export const NOW_ISO = "2026-03-04T12:00:00.000Z";
export const ALPHA_PROJECT_ID = ProjectId.makeUnsafe("project-alpha");
export const BETA_PROJECT_ID = ProjectId.makeUnsafe("project-beta");
export const ALPHA_THREAD_ID = ThreadId.makeUnsafe("thread-alpha-1");
export const BETA_THREAD_1 = ThreadId.makeUnsafe("thread-beta-1");
export const BETA_THREAD_2 = ThreadId.makeUnsafe("thread-beta-2");
export const COMPOSER_SELECTOR = '[data-chat-composer-form="true"]';
const EMBED_MODE_STORAGE_KEY = "synara.poc.embed-mode";
const HOST_ORIGIN = window.location.origin;

export type ReadModelThread = OrchestrationReadModel["threads"][number];

function project(id: ProjectId, title: string, workspaceRoot: string) {
  return {
    id,
    kind: "project" as const,
    title,
    workspaceRoot,
    defaultModelSelection: { provider: "codex" as const, model: "gpt-5" },
    scripts: [],
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    deletedAt: null,
  };
}

export function thread(
  id: ThreadId,
  projectId: ProjectId,
  text: string,
  updatedAt = NOW_ISO,
): ReadModelThread {
  return {
    id,
    projectId,
    title: text,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    runtimeMode: "full-access",
    envMode: "local",
    branch: "main",
    worktreePath: null,
    latestTurn: null,
    createdAt: NOW_ISO,
    updatedAt,
    deletedAt: null,
    handoff: null,
    messages: [
      {
        id: `${id}-message` as MessageId,
        role: "user",
        text,
        turnId: null,
        streaming: false,
        source: "native",
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    ],
    activities: [],
    proposedPlans: [],
    checkpoints: [],
    session: {
      threadId: id,
      status: "ready",
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId: null,
      lastError: null,
      updatedAt: NOW_ISO,
    },
  };
}

/** The thread's prompt answered by one settled turn, which changed `files` when given. */
export function withSettledTurn(
  base: ReadModelThread,
  turnId: TurnId,
  answer: string,
  files: readonly string[] = [],
): ReadModelThread {
  const assistantMessageId = `${base.id}-reply` as MessageId;
  const prompt = base.messages[0]!;
  return {
    ...base,
    latestTurn: {
      turnId,
      state: "completed",
      requestedAt: NOW_ISO,
      startedAt: NOW_ISO,
      completedAt: NOW_ISO,
      assistantMessageId,
    },
    messages: [
      { ...prompt, turnId },
      { ...prompt, id: assistantMessageId, role: "assistant", text: answer, turnId },
    ],
    checkpoints:
      files.length === 0
        ? []
        : [
            {
              turnId,
              checkpointTurnCount: 1,
              checkpointRef: CheckpointRef.makeUnsafe(`refs/synara/checkpoints/${base.id}/turn/1`),
              status: "ready",
              files: files.map((path) => ({ path, kind: "modified", additions: 12, deletions: 3 })),
              assistantMessageId,
              completedAt: NOW_ISO,
            },
          ],
  };
}

export function buildSnapshot(alphaThreads: ReadModelThread[]): OrchestrationReadModel {
  return {
    snapshotSequence: 1,
    spaces: [],
    projects: [
      project(ALPHA_PROJECT_ID, "Alpha", "/work/alpha"),
      project(BETA_PROJECT_ID, "Beta", "/work/beta"),
    ],
    threads: [
      ...alphaThreads,
      thread(BETA_THREAD_1, BETA_PROJECT_ID, "Beta first conversation"),
      thread(BETA_THREAD_2, BETA_PROJECT_ID, "Beta second conversation"),
    ],
    updatedAt: NOW_ISO,
  };
}

const serverConfig = createBrowserTestServerConfig(NOW_ISO);
const welcome: WsWelcomePayload = {
  cwd: "/work/alpha",
  projectName: "Alpha",
  bootstrapProjectId: ALPHA_PROJECT_ID,
  bootstrapThreadId: ALPHA_THREAD_ID,
};

/** What the mocked server answers with; tests set it before mounting or between connections. */
export const panelServer = {
  snapshot: buildSnapshot([]),
  instanceId: "browser-test-server",
  /** Holds the sidebar snapshot back until `sendShellSnapshot`, so a thread's detail lands first. */
  holdShellSnapshot: false,
  sendShellSnapshot: () => {},
  /** Holds every reply with a thread's detail back until `sendThreadDetail`. */
  holdThreadDetail: false,
  sendThreadDetail: () => {
    panelServer.holdThreadDetail = false;
    for (const reply of heldThreadDetail.splice(0)) reply();
  },
  threadSubscriptions: 0,
  commands: [] as Array<{ readonly [key: string]: unknown }>,
};
const heldThreadDetail: Array<() => void> = [];

function replyWithThreadDetail(reply: () => void) {
  if (panelServer.holdThreadDetail) heldThreadDetail.push(reply);
  else reply();
}

function threadDetail(threadId: unknown) {
  const { snapshotSequence, threads } = panelServer.snapshot;
  const detail = threads.find((entry) => entry.id === threadId);
  return detail ? { snapshotSequence, thread: detail, historyRevisionSequence: 0 } : null;
}

function resolveWsRpc(tag: string): unknown {
  if (tag === ORCHESTRATION_WS_METHODS.getShellSnapshot) {
    return createShellSnapshotFromReadModel(panelServer.snapshot);
  }
  if (tag === ORCHESTRATION_WS_METHODS.getSnapshot) return panelServer.snapshot;
  if (tag === ORCHESTRATION_WS_METHODS.replayEvents) return [];
  if (tag === WS_METHODS.serverGetSettings) return createBrowserTestServerSettings(NOW_ISO);
  if (tag === WS_METHODS.serverGetConfig) return serverConfig;
  if (tag === WS_METHODS.projectsListDevServers) return { servers: [] };
  if (tag === WS_METHODS.automationList) return { definitions: [], runs: [] };
  if (tag === WS_METHODS.todoList) return { todos: [] };
  if (tag === WS_METHODS.gitListBranches) {
    return {
      isRepo: true,
      hasOriginRemote: true,
      branches: [{ name: "main", current: true, isDefault: true, worktreePath: null }],
    };
  }
  if (tag === WS_METHODS.gitStatus) {
    return {
      branch: "main",
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    };
  }
  if (tag === WS_METHODS.projectsSearchEntries) return { entries: [], truncated: false };
  return {};
}

function sendShellSnapshot(client: EffectRpcWebSocketClient, requestId: string) {
  sendEffectRpcChunk(client, requestId, {
    kind: "snapshot",
    snapshot: createShellSnapshotFromReadModel(panelServer.snapshot),
  });
}

interface PanelConnection extends EffectRpcWebSocketClient {
  readonly close: (code?: number, reason?: string) => void;
}
// msw's own `clients` set lags behind the sockets it lists, so closing those can miss the live one.
const connections = new Set<PanelConnection>();
const wsLink = ws.link(/ws(s)?:\/\/.*/);
const worker = setupWorker(
  wsLink.addEventListener("connection", ({ client }) => {
    // The real server refuses a page that still names the instance it replaced; only then does the page negotiate again.
    const expected = client.url.searchParams.get(WS_COMPATIBILITY_QUERY.serverInstanceId);
    if (expected !== null && expected !== panelServer.instanceId) {
      client.close(1008, "server replaced");
      return;
    }
    connections.add(client);
    client.addEventListener("close", () => connections.delete(client));
    client.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      const parsed = readEffectRpcClientMessage(client, event.data, panelServer.instanceId);
      if (parsed.kind !== "request") return;
      const { id, tag, payload } = parsed.request;
      const body = flattenEffectRpcRequestPayload(tag, payload);
      const method = body._tag;
      if (method === WS_METHODS.subscribeServerLifecycle) {
        sendEffectRpcChunk(client, id, { type: "welcome", payload: welcome });
        return;
      }
      if (method === WS_METHODS.subscribeServerConfig) {
        sendEffectRpcChunk(client, id, { type: "snapshot", config: serverConfig });
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeShell) {
        if (panelServer.holdShellSnapshot) {
          panelServer.sendShellSnapshot = () => sendShellSnapshot(client, id);
        } else {
          sendShellSnapshot(client, id);
        }
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeThread && "threadId" in body) {
        panelServer.threadSubscriptions += 1;
        replyWithThreadDetail(() => {
          const snapshot = threadDetail(body.threadId);
          if (snapshot) sendEffectRpcChunk(client, id, { kind: "snapshot", snapshot });
        });
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot && "threadId" in body) {
        replyWithThreadDetail(() => sendEffectRpcExit(client, id, threadDetail(body.threadId)));
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.dispatchCommand) {
        panelServer.commands.push(body);
        sendEffectRpcExit(client, id, { sequence: panelServer.snapshot.snapshotSequence });
        return;
      }
      if (
        method === WS_METHODS.subscribeServerProviderStatuses ||
        method === WS_METHODS.subscribeServerSettings ||
        method === WS_METHODS.subscribeServerKeepAwake ||
        method === WS_METHODS.subscribeTerminalEvents ||
        method === WS_METHODS.subscribeOrchestrationDomainEvents ||
        method === WS_METHODS.subscribeProjectDevServerEvents ||
        method === WS_METHODS.subscribeAutomationEvents ||
        method === WS_METHODS.subscribeTodoEvents ||
        // Infinite subscriptions stay open; an Exit reads as a dead socket and reconnects.
        method === DEVICE_WS_METHODS.subscribeEvents ||
        method === COMPUTER_WS_METHODS.subscribeEvents
      ) {
        return;
      }
      sendEffectRpcExit(client, id, resolveWsRpc(method));
    });
  }),
  http.get("*/attachments/:attachmentId", () => new HttpResponse(null, { status: 204 })),
  http.get("*/api/project-favicon", () => new HttpResponse(null, { status: 204 })),
);

async function waitForWsMockInterception(): Promise<void> {
  // A socket opened before the service worker activates bypasses the mock.
  await vi.waitFor(
    async () => {
      const socket = new WebSocket(`ws://${window.location.host}/__mock-interception-probe`);
      try {
        await vi.waitFor(() => expect(wsLink.clients.size).toBeGreaterThan(0), {
          timeout: 1_000,
          interval: 16,
        });
      } finally {
        socket.close();
      }
    },
    { timeout: 30_000, interval: 250 },
  );
}

/** The tests' 20 s waits time the route, so the code-split route modules load first. */
export async function startPanelServer(
  ...routes: Array<"/_chat/$threadId" | "/_chat/settings">
): Promise<void> {
  await worker.start({
    onUnhandledRequest: "bypass",
    quiet: true,
    serviceWorker: { url: "/mockServiceWorker.js" },
  });
  await waitForWsMockInterception();
  const preload = getRouter(createMemoryHistory({ initialEntries: [`/${ALPHA_THREAD_ID}`] }));
  await Promise.all([
    preload.loadRouteChunk(preload.routesById["/_chat"]),
    ...routes.map((route) => preload.loadRouteChunk(preload.routesById[route])),
  ]);
}

export async function stopPanelServer(): Promise<void> {
  sessionStorage.removeItem(EMBED_MODE_STORAGE_KEY);
  document.documentElement.removeAttribute("data-synara-embed");
  await resetWsNativeApiForTest();
  await worker.stop();
}

/** Closes every live socket; the page reconnects to whatever `panelServer` answers with by then. */
export function dropPanelConnections(): void {
  for (const client of [...connections]) client.close(1012, "restart");
}

export async function resetEmbeddedPanel(theme: EmbedModeConfig["theme"] = "light") {
  await resetWsNativeApiForTest();
  localStorage.clear();
  document.body.innerHTML = "";
  const config: EmbedModeConfig = {
    workspaceRoot: "/work/alpha",
    theme,
    surface: "chrome",
    hostOrigin: HOST_ORIGIN,
    locale: "en",
  };
  sessionStorage.setItem(EMBED_MODE_STORAGE_KEY, JSON.stringify(config));
  applyEmbedTheme(config);
  useComposerDraftStore.setState({
    draftsByThreadId: {},
    draftThreadsByThreadId: {},
    projectDraftThreadIdByProjectId: {},
  });
  useStore.setState(initialState);
  heldThreadDetail.length = 0;
  Object.assign(panelServer, {
    snapshot: buildSnapshot([thread(ALPHA_THREAD_ID, ALPHA_PROJECT_ID, "Alpha conversation")]),
    instanceId: "browser-test-server",
    holdShellSnapshot: false,
    sendShellSnapshot: () => {},
    holdThreadDetail: false,
    threadSubscriptions: 0,
    commands: [],
  });
}

export async function mountEmbeddedPanel(path: string, options?: { strict?: boolean }) {
  const host = createFullscreenTestHost();
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  const app = <RouterProvider router={router} />;
  // main.tsx mounts the app in StrictMode, which replays every effect's mount after its cleanup.
  const screen = await render(options?.strict ? <StrictMode>{app}</StrictMode> : app, {
    container: host,
  });
  return {
    host,
    router,
    cleanup: async () => {
      await screen.unmount();
      if (host.isConnected) host.remove();
      await router.options.context.queryClient.cancelQueries();
      router.options.context.queryClient.clear();
    },
  };
}

export type EmbeddedPanel = Awaited<ReturnType<typeof mountEmbeddedPanel>>;

/** A message from the window that embeds this frame. */
export function sendFromHost(data: { readonly type: string; readonly [key: string]: unknown }) {
  window.dispatchEvent(
    new MessageEvent("message", { source: window.parent, origin: HOST_ORIGIN, data }),
  );
}

/** Records the panel's messages of the given types instead of posting them to the test runner. */
export function recordHostMessages(...types: string[]) {
  const received: Array<{ readonly type: string; readonly [key: string]: unknown }> = [];
  const postMessage = window.parent.postMessage.bind(window.parent) as (...args: unknown[]) => void;
  vi.spyOn(window.parent, "postMessage").mockImplementation(((
    message: { type?: unknown } | null,
    ...rest: unknown[]
  ) => {
    if (typeof message?.type === "string" && types.includes(message.type)) {
      received.push(message as { type: string });
      return;
    }
    postMessage(message, ...rest);
  }) as typeof window.parent.postMessage);
  return received;
}
