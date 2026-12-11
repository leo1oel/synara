import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { makeLatticeHostToolQueue } from "./LatticeHostToolQueue.ts";
import { makeLatticeInterfaceBroker } from "./LatticeInterfaceBroker.ts";

describe("LatticeInterfaceBroker", () => {
  it("keeps workspaces apart and withdraws a request no panel answered in time", async () => {
    const hostTools = makeLatticeHostToolQueue({ pollTimeoutMs: 2 });
    const broker = makeLatticeInterfaceBroker(hostTools, {
      randomId: () => "interface-1",
      toolTimeoutMs: 10,
    });
    const fiber = Effect.runFork(broker.invoke("/a", "interface_map", {}));
    await expect(Effect.runPromise(hostTools.poll("/b"))).resolves.toBeNull();
    await expect(
      Effect.runPromise(broker.complete("/b", "interface-1", { ok: true, result: {} })),
    ).resolves.toBe(false);
    await expect(Effect.runPromise(Fiber.join(fiber))).rejects.toMatchObject({
      code: "interface_tool_timeout",
    });
    await expect(Effect.runPromise(hostTools.poll("/a"))).resolves.toBeNull();
  });
});
