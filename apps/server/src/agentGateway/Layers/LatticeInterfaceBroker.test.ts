import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { makeLatticeHostToolQueue } from "./LatticeHostToolQueue.ts";
import { makeLatticeInterfaceBroker } from "./LatticeInterfaceBroker.ts";
import type { LatticeInterfaceRequest } from "../Services/LatticeInterfaceBroker.ts";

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

  // A panel call waits for the panel's page to load before Lattice answers, so it is given
  // the panel deadline, and an interface call keeps the shorter one.
  it("gives a panel call the panel deadline and an interface call the interface deadline", async () => {
    const hostTools = makeLatticeHostToolQueue({ pollTimeoutMs: 2 });
    let next = 0;
    const broker = makeLatticeInterfaceBroker(hostTools, {
      randomId: () => `request-${(next += 1)}`,
      toolTimeoutMs: 1_000,
      panelToolTimeoutMs: 5_000,
    });
    for (const [tool, deadlineMs] of [
      ["interface_change", 1_000],
      ["panel_create", 5_000],
    ] as const) {
      const before = Date.now();
      const fiber = Effect.runFork(broker.invoke("/a", tool, {}));
      const delivery = await Effect.runPromise(hostTools.poll("/a"));
      const after = Date.now();
      const { expiresAt } = delivery!.request as LatticeInterfaceRequest;
      expect(expiresAt).toBeGreaterThanOrEqual(before + deadlineMs);
      expect(expiresAt).toBeLessThanOrEqual(after + deadlineMs);
      await Effect.runPromise(
        broker.complete("/a", delivery!.request.id, { ok: true, result: {} }),
      );
      await Effect.runPromise(Fiber.join(fiber));
    }
  });
});
