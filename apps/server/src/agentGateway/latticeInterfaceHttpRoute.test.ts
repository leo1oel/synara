import { describe, expect, it } from "vitest";
import { isLatticeInterfaceResultBody } from "./latticeInterfaceHttpRoute.ts";

describe("Lattice interface HTTP result validation", () => {
  it("accepts the panel's answer or refusal and nothing that mixes or pads them", () => {
    const cases: ReadonlyArray<[body: unknown, accepted: boolean]> = [
      [{ id: "r", result: { ok: true, result: { changed: true, did: ["Hid Git"] } } }, true],
      [
        {
          id: "r",
          result: {
            ok: false,
            error: { code: "interface_tool_refused", message: "way.settings is protected" },
          },
        },
        true,
      ],
      [{ id: "r", result: { ok: true, result: {}, error: { code: "x", message: "y" } } }, false],
      [{ id: "r", result: { ok: false, result: {}, error: { code: "x", message: "y" } } }, false],
      [{ id: "r", result: { ok: false, error: { code: "x", message: " " } } }, false],
      [{ id: "r", result: { ok: false, error: { code: "x", message: "y", stack: "z" } } }, false],
      [{ id: "r", workspaceRoot: "/other", result: { ok: true, result: {} } }, false],
      [{ id: "x".repeat(129), result: { ok: true, result: {} } }, false],
    ];
    for (const [body, accepted] of cases)
      expect(isLatticeInterfaceResultBody(body), JSON.stringify(body)).toBe(accepted);
  });
});
