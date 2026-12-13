import type { LatticeHostToolContext } from "./latticeHostToolRelay";

export const SYNARA_INTERFACE_TOOL_REQUEST = "synara:interface-tool-request";
export const LATTICE_INTERFACE_TOOL_RESULT = "lattice:interface-tool-result";
const RESULT_PATH = "/api/lattice/interface-tools/result";
// LATTICE_INTERFACE_MAX_BODY_BYTES on the server.
const RESULT_MAX_BODY_BYTES = 16 * 1024 * 1024;

const INTERFACE_TOOLS: ReadonlySet<string> = new Set([
  "interface_map",
  "interface_change",
  "interface_undo",
  "interface_reset",
  "panel_create",
  "panel_update",
  "panel_remove",
]);

interface InterfaceRequest {
  readonly id: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly expiresAt: number;
}

interface InterfaceResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

function isInterfaceRequest(value: unknown): value is InterfaceRequest {
  return (
    record(value) &&
    bounded(value.id, 128) &&
    typeof value.tool === "string" &&
    INTERFACE_TOOLS.has(value.tool) &&
    record(value.args) &&
    typeof value.expiresAt === "number" &&
    Number.isFinite(value.expiresAt)
  );
}

const failure = (code: string, message: string): InterfaceResult => ({
  ok: false,
  error: { code, message },
});

// The host answers with Lattice's own result, which the runtime route checks
// again; this keeps a malformed or foreign answer from reaching it at all.
function hostAnswer(data: Record<string, unknown>): InterfaceResult {
  if (data.ok === true && data.result !== undefined && data.error === undefined)
    return { ok: true, result: data.result };
  const error = data.error;
  if (
    data.ok === false &&
    data.result === undefined &&
    record(error) &&
    bounded(error.code, 128) &&
    bounded(error.message, 2_000)
  )
    return failure(error.code, error.message);
  return failure(
    "interface_host_invalid_result",
    "The Lattice window answered the interface tool with an invalid result.",
  );
}

/**
 * Hands one interface request to the Lattice window and waits for its answer.
 * The message carries exactly the fields Lattice's parser accepts (it refuses
 * any other key), so the workspace stays out of it.
 */
export function awaitInterfaceHostResult(
  request: InterfaceRequest,
  hostOrigin: string,
  signal: AbortSignal,
): Promise<InterfaceResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: InterfaceResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== hostOrigin) return;
      const data: unknown = event.data;
      if (
        !record(data) ||
        data.type !== LATTICE_INTERFACE_TOOL_RESULT ||
        data.version !== 1 ||
        data.id !== request.id
      )
        return;
      finish(hostAnswer(data));
    };
    const onAbort = () =>
      finish(failure("interface_relay_stopped", "The Agent panel stopped relaying to Lattice."));
    const timer = window.setTimeout(
      () =>
        finish(
          failure(
            "interface_host_timeout",
            "The Lattice window did not answer the interface tool before the deadline.",
          ),
        ),
      Math.max(0, request.expiresAt - Date.now()),
    );
    window.addEventListener("message", onMessage);
    signal.addEventListener("abort", onAbort, { once: true });
    window.parent.postMessage(
      {
        type: SYNARA_INTERFACE_TOOL_REQUEST,
        version: 1,
        id: request.id,
        expiresAt: request.expiresAt,
        tool: request.tool,
        args: request.args,
      },
      hostOrigin,
    );
  });
}

/**
 * The body the runtime route accepts. Only a panel answer's picture of the window
 * can outgrow it; that answer goes without the picture, saying so, because the
 * route would refuse it whole and the tool would wait out its deadline instead.
 */
export function interfaceResultBody(id: string, result: InterfaceResult): string {
  const body = JSON.stringify({ id, result });
  if (new TextEncoder().encode(body).byteLength <= RESULT_MAX_BODY_BYTES) return body;
  const answer = result.result;
  if (result.ok && record(answer) && answer.picture !== undefined) {
    return JSON.stringify({
      id,
      result: {
        ok: true,
        result: {
          ...answer,
          picture: "not sent: the picture of the window is larger than the Agent panel relays",
        },
      },
    });
  }
  return JSON.stringify({
    id,
    result: failure(
      "interface_result_too_large",
      "Lattice's answer is larger than the Agent panel relays.",
    ),
  });
}

async function submitResult(
  id: string,
  result: InterfaceResult,
  { token, workspaceRoot, signal }: LatticeHostToolContext,
): Promise<void> {
  const body = interfaceResultBody(id, result);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${RESULT_PATH}?${new URLSearchParams({ workspaceRoot })}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body,
        signal,
      });
      // 409: the tool call already ended (timed out or was interrupted).
      if (response.ok || response.status === 409) return;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 200 * (attempt + 1)));
  }
}

export async function answerLatticeInterfaceRequest(
  value: unknown,
  context: LatticeHostToolContext,
): Promise<void> {
  if (!isInterfaceRequest(value)) throw new Error("Invalid interface tool request.");
  const result =
    value.expiresAt <= Date.now()
      ? failure("interface_tool_expired", "The interface request expired before Lattice saw it.")
      : await awaitInterfaceHostResult(value, context.hostOrigin, context.signal);
  if (context.signal.aborted) return;
  await submitResult(value.id, result, context);
}
