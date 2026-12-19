import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { authErrorResponse } from "../auth/effectHttp.ts";
import {
  LatticeInterfaceBroker,
  type LatticeInterfaceResult,
} from "./Services/LatticeInterfaceBroker.ts";
import { readMcpJsonBody } from "./httpRoute.ts";
import { authenticateLatticeRelayRequest } from "./latticeRelayAuthentication.ts";

export const LATTICE_INTERFACE_RESULT_PATH = "/api/lattice/interface-tools/result";
// A panel tool's answer carries a PNG of the whole window, base64-encoded; at
// full Retina resolution on a large display that runs to several megabytes.
export const LATTICE_INTERFACE_MAX_BODY_BYTES = 16 * 1024 * 1024;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: ReadonlyArray<string>) =>
  Object.keys(value).every((key) => keys.includes(key));
const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

export function isLatticeInterfaceResultBody(
  value: unknown,
): value is { id: string; result: LatticeInterfaceResult } {
  if (
    !record(value) ||
    !only(value, ["id", "result"]) ||
    !bounded(value.id, 128) ||
    !record(value.result) ||
    !only(value.result, ["ok", "result", "error"]) ||
    typeof value.result.ok !== "boolean"
  )
    return false;
  if (value.result.ok) return value.result.error === undefined;
  const error = value.result.error;
  return (
    value.result.result === undefined &&
    record(error) &&
    only(error, ["code", "message"]) &&
    bounded(error.code, 128) &&
    bounded(error.message, 2_000)
  );
}

function workspaceRootFromRequest(request: HttpServerRequest.HttpServerRequest): string | null {
  const value = HttpServerRequest.toURL(request)?.searchParams.get("workspaceRoot")?.trim();
  return value && value.length <= 4_096 ? value : null;
}

export const latticeInterfaceRouteLayer = HttpRouter.add(
  "POST",
  LATTICE_INTERFACE_RESULT_PATH,
  Effect.gen(function* () {
    yield* authenticateLatticeRelayRequest;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const workspaceRoot = workspaceRootFromRequest(request);
    if (!workspaceRoot) return HttpServerResponse.text("Missing workspaceRoot", { status: 400 });
    const body = yield* readMcpJsonBody(request, LATTICE_INTERFACE_MAX_BODY_BYTES);
    if (body.kind === "too-large")
      return HttpServerResponse.text("Payload Too Large", { status: 413 });
    if (body.kind !== "ok" || !isLatticeInterfaceResultBody(body.body))
      return HttpServerResponse.jsonUnsafe({ error: "Invalid interface result." }, { status: 400 });
    const accepted = yield* (yield* LatticeInterfaceBroker).complete(
      workspaceRoot,
      body.body.id,
      body.body.result,
    );
    return HttpServerResponse.jsonUnsafe({ accepted }, { status: accepted ? 200 : 409 });
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);
