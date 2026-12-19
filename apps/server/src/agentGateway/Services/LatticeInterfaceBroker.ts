import { ServiceMap } from "effect";
import type { Effect } from "effect";

/**
 * The interface and panel tools Lattice's native app answers for the embedded
 * panel (`src/agent/agent-interface-tools.ts` in Lattice), under the same names
 * its MCP host lists to an outside agent. Lattice takes all seven from one
 * message, so they share one relay.
 */
export const LATTICE_INTERFACE_TOOL_NAMES = [
  "interface_map",
  "interface_change",
  "interface_undo",
  "interface_reset",
  "panel_create",
  "panel_update",
  "panel_remove",
] as const;

export type LatticeInterfaceToolName = (typeof LATTICE_INTERFACE_TOOL_NAMES)[number];

export interface LatticeInterfaceRequest {
  readonly id: string;
  readonly tool: LatticeInterfaceToolName;
  readonly args: Record<string, unknown>;
  readonly expiresAt: number;
}

export interface LatticeInterfaceResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

export class LatticeInterfaceBrokerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface LatticeInterfaceBrokerShape {
  readonly invoke: (
    workspaceRoot: string,
    tool: LatticeInterfaceToolName,
    args: Record<string, unknown>,
  ) => Effect.Effect<unknown, LatticeInterfaceBrokerError>;
  readonly complete: (
    workspaceRoot: string,
    id: string,
    result: LatticeInterfaceResult,
  ) => Effect.Effect<boolean>;
}

export class LatticeInterfaceBroker extends ServiceMap.Service<
  LatticeInterfaceBroker,
  LatticeInterfaceBrokerShape
>()("synara/agentGateway/Services/LatticeInterfaceBroker") {}
