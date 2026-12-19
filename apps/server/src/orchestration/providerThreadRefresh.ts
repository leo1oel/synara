// FILE: providerThreadRefresh.ts
// Purpose: Find where an agent's own copy of a conversation runs past what its chat shows,
//          so a refresh appends only the turns made outside Synara, such as in the agent's CLI.
// Layer: Orchestration (pure)
//
// The chat and the agent's conversation are lined up as two ordered message lists: the
// longest order-keeping matching between them, cut at the shortest stretch of the agent's
// list that still holds every match. Everything after that stretch is new. Text is compared
// loosely because the two sides never hold exactly the same words: Synara appends file
// references and attachment notes to the text it sends, and a turn's assistant text may be
// split into messages at different points.

export interface RefreshMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export type ProviderThreadRefreshPlan =
  /** The agent's messages from `fromIndex` on are new; `fromIndex` equal to their count means none. */
  | { readonly kind: "append"; readonly fromIndex: number }
  /** The chat shows messages, but none of them is in the agent's conversation. */
  | { readonly kind: "unaligned" };

/**
 * Below this length one assistant text inside another is no evidence of the same message
 * ("Done." starts many replies), so short texts must be equal.
 */
const ASSISTANT_CONTAINMENT_MIN_LENGTH = 40;

function normalize(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

function sameMessage(chat: RefreshMessage, agent: RefreshMessage): boolean {
  if (chat.role !== agent.role) return false;
  // The agent holds what Synara sent: the typed text plus the blocks Synara appends to it.
  if (chat.role === "user") return agent.text.includes(chat.text);
  if (chat.text === agent.text) return true;
  return (
    Math.min(chat.text.length, agent.text.length) >= ASSISTANT_CONTAINMENT_MIN_LENGTH &&
    (agent.text.includes(chat.text) || chat.text.includes(agent.text))
  );
}

/**
 * `threadMessages` must reach back to the conversation's start, not only its end: with the
 * start cut off, a chat that repeats itself ("go on", "Done.") could line up with an earlier
 * stretch of the agent's messages and the cut would land too early, adding messages twice.
 */
export function planProviderThreadRefresh(input: {
  readonly threadMessages: ReadonlyArray<RefreshMessage>;
  readonly providerMessages: ReadonlyArray<RefreshMessage>;
}): ProviderThreadRefreshPlan {
  // A message without text (an attachment alone) can match nothing, so it is left out.
  const thread = input.threadMessages
    .map((message) => ({ role: message.role, text: normalize(message.text) }))
    .filter((message) => message.text.length > 0);
  const provider = input.providerMessages.map((message) => ({
    role: message.role,
    text: normalize(message.text),
  }));
  const width = provider.length + 1;

  // matched[j]: the most chat messages matchable within the agent's first j messages.
  let matched = new Uint32Array(width);
  for (const chatMessage of thread) {
    const next = new Uint32Array(width);
    for (let j = 1; j < width; j += 1) {
      const diagonal = matched[j - 1]! + (sameMessage(chatMessage, provider[j - 1]!) ? 1 : 0);
      next[j] = Math.max(matched[j]!, next[j - 1]!, diagonal);
    }
    matched = next;
  }

  const best = matched[width - 1]!;
  if (best === 0) {
    return thread.length === 0 ? { kind: "append", fromIndex: 0 } : { kind: "unaligned" };
  }
  return { kind: "append", fromIndex: matched.indexOf(best) };
}
