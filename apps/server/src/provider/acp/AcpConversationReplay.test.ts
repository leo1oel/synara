// Intent (lattice-writer/lattice#1899, part C): a conversation agy replays on `session/load`
// reads back as the messages the chat showed live, so a refresh can find where the chat ends.

import type * as Acp from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";

import { collectAcpReplayMessages } from "./AcpConversationReplay";

const sessionId = "6f1d1c3e-agy-conversation";
const notify = (update: Acp.SessionUpdate): Acp.SessionNotification => ({ sessionId, update });
const text = (value: string): Acp.ContentBlock => ({ type: "text", text: value });

describe("collectAcpReplayMessages", () => {
  it("splits the assistant's text where a tool call ended it live, and drops thoughts", () => {
    const replay = [
      notify({ sessionUpdate: "user_message_chunk", content: text("Make the title ") }),
      notify({ sessionUpdate: "user_message_chunk", content: text("shorter.") }),
      notify({ sessionUpdate: "agent_thought_chunk", content: text("Need to open main.tex.") }),
      notify({ sessionUpdate: "agent_message_chunk", content: text("Let me read the title.") }),
      notify({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Read main.tex",
        kind: "read",
        status: "pending",
      }),
      notify({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" }),
      notify({ sessionUpdate: "agent_message_chunk", content: text("\n") }),
      notify({ sessionUpdate: "agent_message_chunk", content: text("The title now has ") }),
      notify({ sessionUpdate: "agent_message_chunk", content: text("seven words.") }),
      notify({ sessionUpdate: "user_message_chunk", content: text("Thanks.") }),
      notify({ sessionUpdate: "agent_message_chunk", content: text("You're welcome.") }),
    ];

    expect(collectAcpReplayMessages(replay)).toEqual([
      { role: "user", text: "Make the title shorter." },
      { role: "assistant", text: "Let me read the title." },
      { role: "assistant", text: "The title now has seven words." },
      { role: "user", text: "Thanks." },
      { role: "assistant", text: "You're welcome." },
    ]);
  });

  it("continues earlier text of the turn that comes back with the same message id", () => {
    const replay = [
      notify({ sessionUpdate: "user_message_chunk", content: text("Check the bibliography.") }),
      notify({
        sessionUpdate: "agent_message_chunk",
        messageId: "msg-1",
        content: text("Checking every key."),
      }),
      notify({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Read refs.bib",
        kind: "read",
        status: "completed",
      }),
      notify({
        sessionUpdate: "agent_message_chunk",
        messageId: "msg-1",
        content: text(" All 42 keys resolve."),
      }),
      notify({
        sessionUpdate: "agent_message_chunk",
        messageId: "msg-2",
        content: text("Nothing to change."),
      }),
    ];

    expect(collectAcpReplayMessages(replay)).toEqual([
      { role: "user", text: "Check the bibliography." },
      { role: "assistant", text: "Checking every key. All 42 keys resolve." },
      { role: "assistant", text: "Nothing to change." },
    ]);
  });
});
