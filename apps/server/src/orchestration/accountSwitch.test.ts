import { DEFAULT_MODEL_BY_PROVIDER } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  accountSwitchChain,
  accountSwitchModelSelection,
  selectSwitchTarget,
} from "./accountSwitch.ts";

// Intent: LATT-744's approved plan - move to the next enabled, signed-in account of the same
// agent that has not refused in this chain and shows no window at 100%.
const codexAccounts = [
  { instanceId: "codex", driver: "codex", enabled: true },
  { instanceId: "codex_work", driver: "codex", enabled: true },
  { instanceId: "codex_spare", driver: "codex", enabled: true },
  { instanceId: "claudeAgent", driver: "claudeAgent", enabled: true },
];
const signedIn = (instanceId: string) => ({
  instanceId,
  authStatus: "authenticated" as const,
});

describe("selectSwitchTarget", () => {
  const statuses = ["codex", "codex_work", "codex_spare", "claudeAgent"].map(signedIn);

  it("takes the first other account of the same agent in account-list order", () => {
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex"]),
        instances: codexAccounts,
        statuses,
        usage: null,
      }),
    ).toBe("codex_work");
  });

  it("skips accounts that refused earlier in the chain", () => {
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex_work", "codex"]),
        instances: codexAccounts,
        statuses,
        usage: null,
      }),
    ).toBe("codex_spare");
  });

  it("skips disabled and signed-out accounts", () => {
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex"]),
        instances: [codexAccounts[0]!, { ...codexAccounts[1]!, enabled: false }, codexAccounts[2]!],
        statuses: [
          signedIn("codex"),
          signedIn("codex_work"),
          { instanceId: "codex_spare", authStatus: "unauthenticated" as const },
        ],
        usage: null,
      }),
    ).toBeNull();
  });

  it("treats an account whose sign-in state is unknown as not signed in", () => {
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex"]),
        instances: codexAccounts,
        statuses: [{ instanceId: "codex_work", authStatus: "unknown" }, signedIn("codex_spare")],
        usage: null,
      }),
    ).toBe("codex_spare");
  });

  it("skips an account with a usage window at 100% but not one at 99%", () => {
    const usage = [
      {
        provider: "codex" as const,
        instanceId: "codex_work",
        limits: [
          { window: "5h", usedPercent: 40 },
          { window: "weekly", usedPercent: 100 },
        ],
      },
      {
        provider: "codex" as const,
        instanceId: "codex_spare",
        limits: [{ window: "5h", usedPercent: 99 }],
      },
    ];
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex"]),
        instances: codexAccounts,
        statuses,
        usage,
      }),
    ).toBe("codex_spare");
  });

  it("matches a default-account snapshot that omits its instance id by provider", () => {
    expect(
      selectSwitchTarget({
        provider: "codex",
        refused: new Set(["codex_work", "codex_spare"]),
        instances: codexAccounts,
        statuses,
        usage: [{ provider: "codex", limits: [{ window: "5h", usedPercent: 100 }] }],
      }),
    ).toBeNull();
  });

  it("never crosses agents", () => {
    expect(
      selectSwitchTarget({
        provider: "claudeAgent",
        refused: new Set(["claudeAgent"]),
        instances: codexAccounts,
        statuses,
        usage: null,
      }),
    ).toBeNull();
  });
});

describe("accountSwitchChain", () => {
  const handoff = (id: string, createdAt: string, from: string, to: string) => ({
    id,
    tone: "info" as const,
    kind: "provider.handoff",
    summary: "Handed off",
    payload: {
      sourceModelSelection: { provider: "codex", instanceId: from, model: "gpt-5" },
      targetModelSelection: { provider: "codex", instanceId: to, model: "gpt-5" },
    },
    turnId: null,
    createdAt,
  });
  const message = (
    id: string,
    createdAt: string,
    dispatchOrigin: "user" | "automation" | "agent",
  ) => ({
    id,
    role: "user" as const,
    text: "x",
    turnId: null,
    streaming: false,
    dispatchOrigin,
    createdAt,
    updatedAt: createdAt,
  });

  it("collects the refusing account and the sources of handoffs since the person last wrote", () => {
    const chain = accountSwitchChain(
      {
        messages: [
          message("m1", "2026-12-19T10:00:00.000Z", "user"),
          message("m2", "2026-12-19T10:06:00.000Z", "automation"),
        ],
        activities: [handoff("a1", "2026-12-19T10:05:00.000Z", "codex", "codex_work")],
      } as never,
      "codex_work",
    );
    expect([...chain].toSorted()).toEqual(["codex", "codex_work"]);
  });

  it("forgets handoffs from before the person's latest message", () => {
    const chain = accountSwitchChain(
      {
        messages: [message("m1", "2026-12-19T11:00:00.000Z", "user")],
        activities: [handoff("a1", "2026-12-19T10:05:00.000Z", "codex", "codex_work")],
      } as never,
      "codex_work",
    );
    expect([...chain]).toEqual(["codex_work"]);
  });
});

describe("accountSwitchModelSelection", () => {
  const current = {
    provider: "codex",
    instanceId: "codex",
    model: "gpt-5.6-sol",
    options: { effort: "high" },
  };

  it("keeps the model and options when the target account has not refused it", () => {
    expect(accountSwitchModelSelection(current as never, "codex_work", undefined)).toEqual({
      ...current,
      instanceId: "codex_work",
    });
  });

  it("falls back to the provider default when the target account lacks the model", () => {
    expect(
      accountSwitchModelSelection(current as never, "codex_work", {
        unavailableModels: [
          { model: "gpt-5.6-sol", reason: "not on plan", recordedAt: "2026-12-19T10:00:00.000Z" },
        ],
      }),
    ).toEqual({
      provider: "codex",
      instanceId: "codex_work",
      model: DEFAULT_MODEL_BY_PROVIDER.codex,
    });
  });
});

// Rule (LATT-744 plan, loop guard): in one run of switches no account is chosen twice, so the
// run ends after at most as many switches as there are other accounts.
// Bounded check: every combination of four accounts' states (usable, disabled, signed out,
// used up) crossed with every starting refusing account, up to 4 accounts.
describe("account switch loop guard (bounded check, 4 accounts)", () => {
  const ids = ["a", "b", "c", "d"];
  const states = ["usable", "disabled", "signed-out", "used-up"] as const;
  const cases: Array<ReadonlyArray<(typeof states)[number]>> = [];
  for (const a of states)
    for (const b of states)
      for (const c of states) for (const d of states) cases.push([a, b, c, d]);

  it("never picks a refused or unusable account and never repeats one in a run", () => {
    for (const combo of cases) {
      for (const start of ids) {
        const refused = new Set([start]);
        const picks: string[] = [];
        for (let step = 0; step <= ids.length; step++) {
          const target = selectSwitchTarget({
            provider: "codex",
            refused,
            instances: ids.map((id, i) => ({
              instanceId: id,
              driver: "codex",
              enabled: combo[i] !== "disabled",
            })),
            statuses: ids.map((id, i) => ({
              instanceId: id,
              authStatus:
                combo[i] === "signed-out"
                  ? ("unauthenticated" as const)
                  : ("authenticated" as const),
            })),
            usage: ids.map((id, i) => ({
              provider: "codex" as const,
              instanceId: id,
              limits: [{ window: "5h", usedPercent: combo[i] === "used-up" ? 100 : 10 }],
            })),
          });
          if (target === null) break;
          expect(combo[ids.indexOf(target)]).toBe("usable");
          expect(refused.has(target)).toBe(false);
          picks.push(target);
          refused.add(target);
        }
        expect(new Set(picks).size).toBe(picks.length);
        expect(picks.length).toBeLessThan(ids.length);
        const remaining = ids.filter((id, i) => id !== start && combo[i] === "usable");
        expect(picks).toEqual(remaining);
      }
    }
  });
});
