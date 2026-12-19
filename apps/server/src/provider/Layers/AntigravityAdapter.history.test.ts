// Intent (lattice-writer/lattice#1899, part C): Synara reads an agy conversation, turns made in
// the agy CLI included, by reopening it with session/load and keeping what agy replays.

import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as Acp from "@agentclientprotocol/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../../config";
import { readAcpReplayTurnMessages } from "../acp/AcpConversationReplay";
import type { AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime";
import type { AntigravityAcpRuntimeInput } from "../acp/AntigravityAcpSupport";
import { makeFakeAcpSessionRuntime } from "../acp/testing/fakeAcpSessionRuntime";
import { AntigravityAdapter } from "../Services/AntigravityAdapter";
import {
  type AntigravityAdapterDependencies,
  makeAntigravityAdapterLive,
} from "./AntigravityAdapter";

const CONVERSATION_ID = "0b6f7d1e-5f0c-4a43-9d1b-agy-conversation";

/** An agy that replays `replay` while it answers session/load. */
function makeReplayingRuntime(replay: ReadonlyArray<Acp.SessionUpdate>) {
  const runtimeInputs: AntigravityAcpRuntimeInput[] = [];
  let onUpdate: Parameters<AcpSessionRuntimeShape["handleSessionUpdate"]>[0] | undefined;
  const runtime: AcpSessionRuntimeShape = {
    ...makeFakeAcpSessionRuntime({ sessionId: CONVERSATION_ID }),
    handleSessionUpdate: (handler) =>
      Effect.sync(() => {
        onUpdate = handler;
      }),
    start: () =>
      Effect.gen(function* () {
        for (const update of replay) {
          yield* onUpdate?.({ sessionId: CONVERSATION_ID, update }) ?? Effect.void;
        }
        return {
          sessionId: CONVERSATION_ID,
          initializeResult: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
          } as Acp.InitializeResponse,
          sessionSetupResult: {} as Acp.LoadSessionResponse,
          modelConfigId: undefined,
          sessionSetupMethod: "load" as const,
        };
      }),
  };
  const makeRuntime = ((input: AntigravityAcpRuntimeInput) =>
    Effect.sync(() => {
      runtimeInputs.push(input);
      return runtime;
    })) as unknown as NonNullable<AntigravityAdapterDependencies["makeRuntime"]>;
  return { makeRuntime, runtimeInputs };
}

const text = (value: string): Acp.ContentBlock => ({ type: "text", text: value });

describe("Antigravity readExternalThread", () => {
  it("reopens the conversation with session/load and reads back its messages", async () => {
    const agy = makeReplayingRuntime([
      { sessionUpdate: "user_message_chunk", content: text("Shorten the title.") },
      { sessionUpdate: "agent_message_chunk", content: text("The title has seven words now.") },
      { sessionUpdate: "user_message_chunk", content: text("Fix the citation in section 2.") },
      { sessionUpdate: "agent_message_chunk", content: text("Section 2 cites Lee (2024) now.") },
    ]);
    const layer = makeAntigravityAdapterLive({ makeRuntime: agy.makeRuntime }).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "antigravity-history-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    const snapshot = await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* AntigravityAdapter;
        return yield* adapter.readExternalThread!({
          externalThreadId: CONVERSATION_ID,
          cwd: process.cwd(),
        });
      }).pipe(Effect.provide(layer), Effect.scoped),
    );

    expect(agy.runtimeInputs).toHaveLength(1);
    expect(agy.runtimeInputs[0]).toMatchObject({
      resumeSessionId: CONVERSATION_ID,
      preferSessionLoad: true,
      cwd: process.cwd(),
    });
    expect(readAcpReplayTurnMessages(snapshot.turns)).toEqual([
      { role: "user", text: "Shorten the title." },
      { role: "assistant", text: "The title has seven words now." },
      { role: "user", text: "Fix the citation in section 2." },
      { role: "assistant", text: "Section 2 cites Lee (2024) now." },
    ]);
  });
});
