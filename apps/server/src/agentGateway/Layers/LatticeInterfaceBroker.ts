import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";

import {
  LatticeHostToolQueue,
  type LatticeHostToolQueueShape,
} from "../Services/LatticeHostToolQueue.ts";
import {
  LatticeInterfaceBroker,
  LatticeInterfaceBrokerError,
  type LatticeInterfaceBrokerShape,
  type LatticeInterfaceRequest,
  type LatticeInterfaceResult,
  type LatticeInterfaceToolName,
} from "../Services/LatticeInterfaceBroker.ts";
import { LatticeHostToolQueueLive } from "./LatticeHostToolQueue.ts";

export const LATTICE_INTERFACE_TOOL_TIMEOUT_MS = 30_000;
// A panel call writes and installs the panel, gives its page up to 14 seconds to
// load and then photographs the window (agent_panels/run.rs in Lattice), so a
// page that loads slowly still answers well inside this.
export const LATTICE_PANEL_TOOL_TIMEOUT_MS = 60_000;

const isPanelTool = (tool: LatticeInterfaceToolName) => tool.startsWith("panel_");

export function makeLatticeInterfaceBroker(
  hostTools: LatticeHostToolQueueShape,
  options?: {
    readonly randomId?: () => string;
    readonly toolTimeoutMs?: number;
    readonly panelToolTimeoutMs?: number;
  },
): LatticeInterfaceBrokerShape {
  const pending = new Map<
    string,
    {
      readonly workspaceRoot: string;
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: LatticeInterfaceBrokerError) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();
  const randomId = options?.randomId ?? randomUUID;
  const toolTimeoutMs = options?.toolTimeoutMs ?? LATTICE_INTERFACE_TOOL_TIMEOUT_MS;
  const panelToolTimeoutMs = options?.panelToolTimeoutMs ?? LATTICE_PANEL_TOOL_TIMEOUT_MS;

  return {
    invoke: (workspaceRoot, tool, args) =>
      Effect.callback<unknown, LatticeInterfaceBrokerError>((resume) => {
        const id = randomId();
        const timeoutMs = isPanelTool(tool) ? panelToolTimeoutMs : toolTimeoutMs;
        const request = {
          id,
          tool,
          args,
          expiresAt: Date.now() + timeoutMs,
        } satisfies LatticeInterfaceRequest;
        const timer = setTimeout(() => {
          pending.delete(id);
          hostTools.withdraw(workspaceRoot, id);
          resume(
            Effect.fail(
              new LatticeInterfaceBrokerError(
                "interface_tool_timeout",
                `Lattice did not answer ${tool} within ${Math.round(timeoutMs / 1000)} seconds. The Agent panel may be closed.`,
              ),
            ),
          );
        }, timeoutMs);
        pending.set(id, {
          workspaceRoot,
          resolve: (value) => resume(Effect.succeed(value)),
          reject: (error) => resume(Effect.fail(error)),
          timer,
        });
        hostTools.offer(workspaceRoot, "interface", request);
        return Effect.sync(() => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          hostTools.withdraw(workspaceRoot, id);
        });
      }),
    complete: (workspaceRoot, id, result: LatticeInterfaceResult) =>
      Effect.sync(() => {
        const entry = pending.get(id);
        if (!entry || entry.workspaceRoot !== workspaceRoot) return false;
        pending.delete(id);
        clearTimeout(entry.timer);
        if (result.ok) entry.resolve(result.result);
        else {
          entry.reject(
            new LatticeInterfaceBrokerError(
              result.error?.code ?? "interface_tool_failed",
              result.error?.message ?? "Lattice refused the interface request.",
            ),
          );
        }
        return true;
      }),
  };
}

export const LatticeInterfaceBrokerLive = Layer.effect(
  LatticeInterfaceBroker,
  Effect.gen(function* () {
    return makeLatticeInterfaceBroker(yield* LatticeHostToolQueue);
  }),
).pipe(Layer.provide(LatticeHostToolQueueLive));
