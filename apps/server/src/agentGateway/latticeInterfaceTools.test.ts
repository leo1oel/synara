import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { makeLatticeHostToolQueue } from "./Layers/LatticeHostToolQueue.ts";
import { makeLatticeInterfaceBroker } from "./Layers/LatticeInterfaceBroker.ts";
import { LatticeInterfaceBroker } from "./Services/LatticeInterfaceBroker.ts";
import { isLatticeInterfaceOffered, makeLatticeInterfaceTools } from "./latticeInterfaceTools.ts";
import type { McpToolCallResult } from "./protocol.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context = {
  principal: {
    kind: "provider-session",
    sessionKey: "s",
    threadId: "t",
    provider: "claudeAgent",
    turnId: "turn",
  },
  callerThreadId: "t",
  callerThreadLabel: "t",
  callerSessionKey: "s",
  callerProvider: "claudeAgent",
  callerCapabilities: new Set(["thread:read", "thread:write"]),
  callerTurnId: "turn",
  assertCallerTurnActive: () => Effect.void,
  jsonRpcRequestId: "r",
} as ToolContext;

const text = (result: McpToolCallResult) => {
  const part = result.content[0];
  if (part?.type !== "text") throw new Error("Expected a text tool result");
  return JSON.parse(part.text) as unknown;
};

function setup(workspaceRoot: string | null) {
  const hostTools = makeLatticeHostToolQueue({ pollTimeoutMs: 20 });
  const broker = makeLatticeInterfaceBroker(hostTools, { toolTimeoutMs: 1_000 });
  const tools = Effect.runSync(
    makeLatticeInterfaceTools({
      resolveWorkspaceRoot: () => Effect.succeed(workspaceRoot),
      offered: true,
    }).pipe(Effect.provideService(LatticeInterfaceBroker, broker)),
  );
  const tool = (name: string) => tools.find((entry) => entry.definition.name === name)!;
  return { hostTools, broker, tool };
}

describe("Lattice interface tools", () => {
  // Only a Lattice host that keeps an interface config can answer them, and it says so with the flag.
  it("are offered only under the Lattice profile with the host's flag set to true", () => {
    const cases: ReadonlyArray<
      [profile: string | undefined, flag: string | undefined, offered: boolean]
    > = [
      ["lattice", "true", true],
      [" Lattice ", " TRUE ", true],
      ["lattice", undefined, false],
      ["lattice", "false", false],
      ["lattice", "1", false],
      ["synara", "true", false],
      [undefined, "true", false],
    ];
    for (const [profile, flag, offered] of cases) {
      const environment: NodeJS.ProcessEnv = {};
      if (profile !== undefined) environment.AGENT_HOST_PROFILE = profile;
      if (flag !== undefined) environment.LATTICE_INTERFACE_TOOLS_ENABLED = flag;
      expect(isLatticeInterfaceOffered(environment), JSON.stringify({ profile, flag })).toBe(
        offered,
      );
    }
  });

  it("relay a change to the workspace's panel and answer with what Lattice returned", async () => {
    const { hostTools, broker, tool } = setup("/papers/thesis");
    const fiber = Effect.runFork(
      tool("app_change").handler(
        { set: { "appearance.editorFontSize": 16 }, words: "bigger text" },
        context,
      ),
    );
    const delivery = await Effect.runPromise(hostTools.poll("/papers/thesis"));
    expect(delivery).toMatchObject({
      tool: "interface",
      request: {
        tool: "app_change",
        args: { set: { "appearance.editorFontSize": 16 }, words: "bigger text" },
      },
    });
    const answer = {
      change: 3,
      did: ["appearance.editorFontSize: 14 → 16"],
    };
    await expect(
      Effect.runPromise(
        broker.complete("/papers/thesis", delivery!.request.id, { ok: true, result: answer }),
      ),
    ).resolves.toBe(true);
    const result = await Effect.runPromise(Fiber.join(fiber));
    expect(result.isError).toBeUndefined();
    expect(text(result)).toEqual(answer);
  });

  it("answer a refusal with Lattice's code and reason, so the model can correct its call", async () => {
    const { hostTools, broker, tool } = setup("/papers/thesis");
    const fiber = Effect.runFork(
      tool("app_change").handler({ set: { "project.shellEscape": true }, words: "x" }, context),
    );
    const delivery = await Effect.runPromise(hostTools.poll("/papers/thesis"));
    await Effect.runPromise(
      broker.complete("/papers/thesis", delivery!.request.id, {
        ok: false,
        error: {
          code: "interface_tool_refused",
          message: "project.shellEscape: only the user changes it",
        },
      }),
    );
    const result = await Effect.runPromise(Fiber.join(fiber));
    expect(result.isError).toBe(true);
    expect(text(result)).toEqual({
      error: {
        code: "interface_tool_refused",
        message: "project.shellEscape: only the user changes it",
      },
    });
  });

  it("hand the model app_map's answer as its lines, not as one quoted string", async () => {
    const { hostTools, broker, tool } = setup("/papers/thesis");
    const fiber = Effect.runFork(tool("app_map").handler({ area: "builds" }, context));
    const delivery = await Effect.runPromise(hostTools.poll("/papers/thesis"));
    const lines =
      'autoBuildMode — Automatic build: "off" (agent)\nproject.engine — Engine: "auto" (agent)';
    await Effect.runPromise(
      broker.complete("/papers/thesis", delivery!.request.id, { ok: true, result: lines }),
    );
    const result = await Effect.runPromise(Fiber.join(fiber));
    expect(result.content).toEqual([{ type: "text", text: lines }]);
  });

  // LATT-138's agent-builds-panels in Lattice: the writer asks for an agent usage panel on the
  // left, and Lattice answers with the panel's state, its console and a picture of the window.
  it("relay panel_create and hand the model Lattice's picture of the window as an image", async () => {
    const { hostTools, broker, tool } = setup("/papers/thesis");
    const args = {
      id: "agent-usage",
      title: "Agent usage",
      place: "left",
      html: "<p>usage</p>",
      app_read: ["agent-usage"],
    };
    const fiber = Effect.runFork(tool("panel_create").handler(args, context));
    const delivery = await Effect.runPromise(hostTools.poll("/papers/thesis"));
    expect(delivery).toMatchObject({ tool: "interface", request: { tool: "panel_create", args } });
    const words = {
      status: "running",
      panel: { id: "agent-usage", title: "Agent usage", plugin: "dev.lattice-agent.agent-usage" },
      console: [],
    };
    // The first bytes of a PNG file, base64-encoded.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
    await Effect.runPromise(
      broker.complete("/papers/thesis", delivery!.request.id, {
        ok: true,
        result: { ...words, picture: { mimeType: "image/png", base64: png } },
      }),
    );
    const result = await Effect.runPromise(Fiber.join(fiber));
    expect(result.isError).toBeUndefined();
    expect(text(result)).toEqual(words);
    expect(result.content[1]).toEqual({ type: "image", data: png, mimeType: "image/png" });
  });

  it("keep a picture Lattice could not take in the words, with no image", async () => {
    const { hostTools, broker, tool } = setup("/papers/thesis");
    const fiber = Effect.runFork(tool("panel_update").handler({ id: "agent-usage" }, context));
    const delivery = await Effect.runPromise(hostTools.poll("/papers/thesis"));
    const answer = {
      status: "running",
      panel: { id: "agent-usage", title: "Agent usage", plugin: "dev.lattice-agent.agent-usage" },
      console: [],
      picture: "not captured: this system cannot capture the window",
    };
    await Effect.runPromise(
      broker.complete("/papers/thesis", delivery!.request.id, { ok: true, result: answer }),
    );
    const result = await Effect.runPromise(Fiber.join(fiber));
    expect(result.content).toHaveLength(1);
    expect(text(result)).toEqual(answer);
  });

  it("refuse a task with no workspace without offering the panel anything", async () => {
    const { hostTools, tool } = setup(null);
    const result = await Effect.runPromise(tool("app_map").handler({}, context));
    expect(result.isError).toBe(true);
    expect(text(result)).toMatchObject({ error: { code: "interface_workspace_unavailable" } });
    await expect(Effect.runPromise(hostTools.poll("/papers/thesis"))).resolves.toBeNull();
  });
});
