// FILE: gitActionRpcError.test.ts
// Purpose: A Git action that fails reaches the drawer with the reason it failed,
// and a Git action never fails for want of a model.

import { WsRpcError } from "@synara/contracts";
import { Cause, Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { TextGenerationRouting } from "./git/textGenerationRouting";
import { gitActionTextGeneration, toWsRpcError } from "./wsRpc";

const noProvider = new WsRpcError({
  message:
    "No AI provider is connected. Connect Codex, Claude in the Agent panel → Settings → Providers.",
  retryable: false,
});

describe("toWsRpcError", () => {
  it("keeps the message of a failure that arrived as a Cause", () => {
    const mapped = toWsRpcError(Cause.fail(noProvider), "Git action failed");
    expect(mapped.message).toBe(noProvider.message);
    expect(mapped.message).not.toBe("Git action failed");
  });

  it("keeps a nonzero-exit failure's own message", () => {
    const mapped = toWsRpcError(
      Cause.fail(new Error("fatal: Authentication failed for 'http://127.0.0.1/repo.git/'")),
      "Git action failed",
    );
    expect(mapped.message).toContain("Authentication failed");
  });

  it("still falls back when the cause carries no message", () => {
    expect(toWsRpcError(Cause.fail(new Error("")), "Git action failed").message).toBe(
      "Git action failed",
    );
    expect(toWsRpcError("not-an-error", "Git action failed").message).toBe("Git action failed");
  });

  it("passes an already mapped WsRpcError through unchanged", () => {
    expect(toWsRpcError(noProvider, "Git action failed")).toBe(noProvider);
  });
});

describe("gitActionTextGeneration", () => {
  const routing: TextGenerationRouting = {
    model: "claude-sonnet-5-5",
    modelSelection: {
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      model: "claude-sonnet-5-5",
    },
    providerOptions: undefined,
  };

  it("runs the action without a model when no provider can be routed", async () => {
    const result = await Effect.runPromise(gitActionTextGeneration(Effect.fail(noProvider)));
    expect(result.modelSelection).toBeUndefined();
    expect(result.providerOptions).toBeUndefined();
  });

  it("hands the resolved routing through when a provider is usable", async () => {
    const result = await Effect.runPromise(gitActionTextGeneration(Effect.succeed(routing)));
    expect(result.modelSelection).toEqual(routing.modelSelection);
  });
});
