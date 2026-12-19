// FILE: AcpConversationReplay.ts
// Purpose: The user and assistant messages of a conversation an ACP agent replays in answer
//          to `session/load`, read from the `session/update` notifications it sends.
// Layer: Provider ACP support
//
// The replay streams like a live turn: text arrives as `user_message_chunk` and
// `agent_message_chunk` pieces, with tool calls, thoughts and plans between them. Only the
// text is kept, split into messages by the rules AcpSessionRuntime uses live, so a turn
// reads back as the messages its chat showed: a tool call ends the assistant's current
// text, and later text starts a new message unless it names the message id of earlier text
// in the same turn, which it then continues.

import type * as Acp from "@agentclientprotocol/sdk";
import { TurnId } from "@synara/contracts";

import type { ProviderThreadTurnSnapshot } from "../Services/ProviderAdapter.ts";

export interface AcpReplayMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

interface DraftMessage {
  readonly role: AcpReplayMessage["role"];
  readonly messageId: string | undefined;
  text: string;
}

function chunkText(content: Acp.ContentBlock): string {
  return content.type === "text" ? content.text : "";
}

export function collectAcpReplayMessages(
  notifications: ReadonlyArray<Acp.SessionNotification>,
): ReadonlyArray<AcpReplayMessage> {
  const drafts: DraftMessage[] = [];
  // The message the next id-less chunk of the same role continues.
  let active: DraftMessage | undefined;
  // Messages of the current turn by id; a user message starts a new turn.
  let turnMessagesById = new Map<string, DraftMessage>();

  const start = (role: DraftMessage["role"], messageId: string | undefined): DraftMessage => {
    const draft: DraftMessage = { role, messageId, text: "" };
    drafts.push(draft);
    if (messageId !== undefined) turnMessagesById.set(messageId, draft);
    return draft;
  };

  for (const notification of notifications) {
    const update = notification.update;
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        const messageId = update.messageId ?? undefined;
        if (
          active?.role !== "user" ||
          (messageId !== undefined && active.messageId !== messageId)
        ) {
          turnMessagesById = new Map();
          active = start("user", messageId);
        }
        active.text += chunkText(update.content);
        break;
      }
      case "agent_message_chunk": {
        const messageId = update.messageId ?? undefined;
        const text = chunkText(update.content);
        let target: DraftMessage | undefined;
        if (messageId !== undefined) {
          target = turnMessagesById.get(messageId);
          if (target?.role !== "assistant") target = undefined;
        } else if (active?.role === "assistant") {
          target = active;
        }
        // Live, blank text opens no message of its own.
        if (target === undefined && text.trim().length === 0) break;
        active = target ?? start("assistant", messageId);
        active.text += text;
        break;
      }
      case "tool_call":
      case "tool_call_update":
        if (active?.role === "assistant") active = undefined;
        break;
      default:
        break;
    }
  }
  return drafts.flatMap((draft): AcpReplayMessage[] => {
    const text = draft.text.trim();
    return text ? [{ role: draft.role, text }] : [];
  });
}

const REPLAY_MESSAGE_ITEM = "acpReplayMessage";

/** A thread snapshot's turns: each user message opens one, holding the replies after it. */
export function acpReplayTurns(
  messages: ReadonlyArray<AcpReplayMessage>,
): ReadonlyArray<ProviderThreadTurnSnapshot> {
  const turns: Array<{ id: TurnId; items: Array<unknown> }> = [];
  for (const message of messages) {
    if (message.role === "user" || turns.length === 0) {
      turns.push({ id: TurnId.makeUnsafe(`acp-replay:${turns.length}`), items: [] });
    }
    turns.at(-1)?.items.push({ type: REPLAY_MESSAGE_ITEM, role: message.role, text: message.text });
  }
  return turns;
}

/** The messages `acpReplayTurns` put into a snapshot, in order. */
export function readAcpReplayTurnMessages(
  turns: ReadonlyArray<{ readonly items: ReadonlyArray<unknown> }>,
): ReadonlyArray<AcpReplayMessage> {
  return turns.flatMap((turn) =>
    turn.items.flatMap((item): AcpReplayMessage[] => {
      if (!item || typeof item !== "object") return [];
      const candidate = item as { type?: unknown; role?: unknown; text?: unknown };
      if (candidate.type !== REPLAY_MESSAGE_ITEM || typeof candidate.text !== "string") return [];
      return candidate.role === "user" || candidate.role === "assistant"
        ? [{ role: candidate.role, text: candidate.text }]
        : [];
    }),
  );
}
