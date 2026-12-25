import { parseComputerInvocation } from "./computerInvocation";

export const SWARMS_UNAVAILABLE_MESSAGE = "Swarms are unavailable on this host.";

/** Whether a provider would receive a leading `/swarm`; the server strips a `/computer-use` wrapper before sending. */
export function invokesSwarmCommand(text: string): boolean {
  const authored = parseComputerInvocation(text)?.prompt ?? text;
  return /^\/swarm(?:\s|$)/i.test(authored.trim());
}
