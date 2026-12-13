import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answerLatticeInterfaceRequest,
  awaitInterfaceHostResult,
  interfaceResultBody,
  LATTICE_INTERFACE_TOOL_RESULT,
} from "./latticeInterfaceRelay";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
});
function installWindow() {
  const listeners = new Set<(event: MessageEvent) => void>();
  const parent = { postMessage: vi.fn() };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      parent,
      addEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.delete(fn),
      setTimeout,
      clearTimeout,
    },
  });
  const answer = (source: unknown, origin: string, data: unknown) => {
    for (const listener of listeners) listener({ source, origin, data } as unknown as MessageEvent);
  };
  return { listeners, parent, answer };
}

const HOST = "https://lattice.test";

describe("Lattice interface relay", () => {
  // Lattice's parser (parseToolEnvelope) refuses any key beyond these, so the
  // workspace must not ride along.
  it("hands each interface and panel tool to the Lattice window in the envelope Lattice accepts", async () => {
    const calls = [
      { tool: "interface_map", args: {} },
      { tool: "interface_change", args: { hide: ["titlebar.git", "titlebar.history"] } },
      { tool: "interface_undo", args: {} },
      { tool: "interface_reset", args: {} },
      {
        tool: "panel_create",
        args: {
          id: "agent-usage",
          title: "Agent usage",
          place: "left",
          html: "<p>usage</p>",
          app_read: ["agent-usage"],
        },
      },
      { tool: "panel_update", args: { id: "agent-usage" } },
      { tool: "panel_remove", args: { id: "agent-usage" } },
    ];
    for (const { tool, args } of calls) {
      const { parent, answer, listeners } = installWindow();
      const expiresAt = Date.now() + 1_000;
      const promise = awaitInterfaceHostResult(
        { id: `r-${tool}`, tool, args, expiresAt },
        HOST,
        new AbortController().signal,
      );
      expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith(
        {
          type: "synara:interface-tool-request",
          version: 1,
          id: `r-${tool}`,
          expiresAt,
          tool,
          args,
        },
        HOST,
      );
      const result = {
        type: LATTICE_INTERFACE_TOOL_RESULT,
        version: 1,
        ok: true,
        result: { tool },
      };
      answer(parent, "https://elsewhere.test", { ...result, id: `r-${tool}` });
      answer(parent, HOST, { ...result, id: "another-request" });
      answer({}, HOST, { ...result, id: `r-${tool}` });
      expect(listeners.size).toBe(1);
      answer(parent, HOST, { ...result, id: `r-${tool}` });
      await expect(promise).resolves.toEqual({ ok: true, result: { tool } });
      expect(listeners.size).toBe(0);
    }
  });

  it("submits Lattice's refusal to the runtime for the panel's workspace", async () => {
    const { parent, answer } = installWindow();
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const done = answerLatticeInterfaceRequest(
      {
        id: "r1",
        tool: "interface_change",
        args: { hide: ["way.settings"] },
        expiresAt: Date.now() + 1_000,
      },
      {
        hostOrigin: HOST,
        workspaceRoot: "/papers/thesis",
        token: "token-1",
        signal: new AbortController().signal,
      },
    );
    answer(parent, HOST, {
      type: LATTICE_INTERFACE_TOOL_RESULT,
      version: 1,
      id: "r1",
      ok: false,
      error: { code: "interface_tool_refused", message: "way.settings is protected" },
    });
    await done;
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/lattice/interface-tools/result?workspaceRoot=%2Fpapers%2Fthesis",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer token-1", "Content-Type": "application/json" },
      }),
    );
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      id: "r1",
      result: {
        ok: false,
        error: { code: "interface_tool_refused", message: "way.settings is protected" },
      },
    });
  });

  // The runtime route refuses a body over 16 MiB whole, and the tool would then wait out its
  // deadline; only a panel answer's window picture grows that large.
  it("sends a panel answer whose picture outgrows the route without the picture", () => {
    const words = {
      status: "running",
      panel: { id: "agent-usage", title: "Agent usage", plugin: "dev.lattice-agent.agent-usage" },
      console: [],
    };
    const fits = { mimeType: "image/png", base64: "A".repeat(1024 * 1024) };
    expect(
      JSON.parse(interfaceResultBody("r1", { ok: true, result: { ...words, picture: fits } })),
    ).toEqual({ id: "r1", result: { ok: true, result: { ...words, picture: fits } } });
    const tooLarge = { mimeType: "image/png", base64: "A".repeat(16 * 1024 * 1024) };
    const sent = JSON.parse(
      interfaceResultBody("r1", { ok: true, result: { ...words, picture: tooLarge } }),
    );
    expect(sent.result.result).toMatchObject(words);
    expect(sent.result.result.picture).toMatch(/^not sent: /);
  });

  it("turns an answer that is neither a result nor a refusal into an invalid result", async () => {
    const { parent, answer } = installWindow();
    const promise = awaitInterfaceHostResult(
      { id: "r1", tool: "interface_map", args: {}, expiresAt: Date.now() + 1_000 },
      HOST,
      new AbortController().signal,
    );
    answer(parent, HOST, { type: LATTICE_INTERFACE_TOOL_RESULT, version: 1, id: "r1", ok: true });
    await expect(promise).resolves.toMatchObject({
      ok: false,
      error: { code: "interface_host_invalid_result" },
    });
  });

  it("answers an expired request itself without asking the Lattice window", async () => {
    const { parent } = installWindow();
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await answerLatticeInterfaceRequest(
      { id: "r1", tool: "interface_undo", args: {}, expiresAt: Date.now() - 1 },
      {
        hostOrigin: HOST,
        workspaceRoot: "/papers/thesis",
        token: "token-1",
        signal: new AbortController().signal,
      },
    );
    expect(parent.postMessage).not.toHaveBeenCalled();
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      id: "r1",
      result: { ok: false, error: { code: "interface_tool_expired" } },
    });
  });
});
