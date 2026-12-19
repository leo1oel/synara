import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  LatticePresentationBroker,
  type LatticePresentationBrokerShape,
} from "./Services/LatticePresentationBroker.ts";
import { makeLatticeFolderAccessTools, parseFolderAccessArgs } from "./latticeFolderAccessTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context = {
  principal: {
    kind: "provider-session",
    sessionKey: "s",
    threadId: "t",
    provider: "codex",
    turnId: "turn",
  },
  callerThreadId: "t",
  callerThreadLabel: "t",
  callerSessionKey: "s",
  callerProvider: "codex",
  callerCapabilities: new Set(["thread:read"]),
  callerTurnId: "turn",
  assertCallerTurnActive: () => Effect.void,
  jsonRpcRequestId: "r",
} as ToolContext;

const ZOTERO = "/Users/me/Zotero/storage/XZNA6DVR";

async function folderTool(answer: () => unknown, root: string | null = "/workspace") {
  const calls: Array<{ root: string; action: string; args: Record<string, unknown> }> = [];
  const broker: LatticePresentationBrokerShape = {
    invoke: (workspaceRoot, action, args) =>
      Effect.sync(() => (calls.push({ root: workspaceRoot, action, args }), answer())),
    complete: () => Effect.succeed(false),
  };
  const [tool] = await Effect.runPromise(
    makeLatticeFolderAccessTools({ resolveWorkspaceRoot: () => Effect.succeed(root) }).pipe(
      Effect.provideService(LatticePresentationBroker, broker),
    ),
  );
  return { tool: tool!, calls };
}

const text = (result: { content: ReadonlyArray<unknown> }) =>
  (result.content[0] as { text: string }).text;

describe("Lattice folder access tool", () => {
  it("asks the host and returns the user's answer", async () => {
    const answer = { decision: "always", folder: ZOTERO, readableFolders: [ZOTERO] };
    const { tool, calls } = await folderTool(() => answer);
    expect(tool.definition.name).toBe("request_folder_access");
    const result = await Effect.runPromise(
      tool.handler({ path: `${ZOTERO}/paper.pdf`, reason: "  Cite the method.  " }, context),
    );
    expect(calls).toEqual([
      {
        root: "/workspace",
        action: "request_folder_access",
        args: { path: `${ZOTERO}/paper.pdf`, reason: "Cite the method." },
      },
    ]);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toEqual(answer);
  });

  it("passes on pending and denied answers as they are", async () => {
    for (const decision of ["pending", "denied", "once"]) {
      const { tool } = await folderTool(() => ({ decision, folder: ZOTERO }));
      const result = await Effect.runPromise(
        tool.handler({ path: ZOTERO, reason: "Read it." }, context),
      );
      expect(JSON.parse(text(result)).decision).toBe(decision);
    }
  });

  it("refuses relative paths, missing reasons and extra fields before asking", async () => {
    const { tool, calls } = await folderTool(() => ({ decision: "once", folder: ZOTERO }));
    for (const args of [
      { path: "../StyleSSP", reason: "Read it." },
      { path: ZOTERO, reason: " " },
      { path: ZOTERO },
      { path: ZOTERO, reason: "Read it.", write: true },
    ]) {
      const result = await Effect.runPromise(tool.handler(args, context));
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result)).error.code).toBe("folder_access_invalid_input");
    }
    expect(calls).toEqual([]);
  });

  it("accepts Windows and UNC paths", () => {
    expect(parseFolderAccessArgs({ path: "C:\\Users\\me\\Zotero", reason: "r" }).path).toBe(
      "C:\\Users\\me\\Zotero",
    );
    expect(parseFolderAccessArgs({ path: "\\\\server\\share", reason: "r" }).path).toBe(
      "\\\\server\\share",
    );
  });

  it("reports a malformed host answer and a missing workspace as errors", async () => {
    const malformed = await folderTool(() => ({ decision: "maybe", folder: ZOTERO }));
    const bad = await Effect.runPromise(
      malformed.tool.handler({ path: ZOTERO, reason: "r" }, context),
    );
    expect(JSON.parse(text(bad)).error.code).toBe("folder_access_invalid_result");
    const homeless = await folderTool(() => ({ decision: "once", folder: ZOTERO }), null);
    const none = await Effect.runPromise(
      homeless.tool.handler({ path: ZOTERO, reason: "r" }, context),
    );
    expect(JSON.parse(text(none)).error.code).toBe("folder_access_workspace_unavailable");
    expect(homeless.calls).toEqual([]);
  });
});
