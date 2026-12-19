// Intent (lattice-writer/lattice#1899, part C): turns continued in the agy CLI appear in the
// Lattice chat after "Refresh from Antigravity", in order, after what the chat already shows,
// and a second refresh adds nothing.

import { describe, expect, it } from "vitest";

import { appendProviderReferencesPromptBlock } from "../provider/promptReferenceProjection";
import { planProviderThreadRefresh, type RefreshMessage } from "./providerThreadRefresh";

const user = (text: string): RefreshMessage => ({ role: "user", text });
const assistant = (text: string): RefreshMessage => ({ role: "assistant", text });

/** What agy received for a chat message that named a file: Synara appends the reference. */
function sentWithReference(text: string): string {
  return (
    appendProviderReferencesPromptBlock({
      text,
      mentions: [{ name: "main.tex", path: "/papers/draft/main.tex" }],
    }) ?? text
  );
}

describe("planProviderThreadRefresh", () => {
  const chat = [
    user("Tighten the abstract of @main.tex to 150 words."),
    assistant(
      "I rewrote the abstract to 148 words and kept the three contributions in the same order.",
    ),
  ];
  const conversation = [
    user(sentWithReference("Tighten the abstract of @main.tex to 150 words.")),
    assistant(
      "I rewrote the abstract to 148 words and kept the three contributions in the same order.",
    ),
    user("Now make the title shorter."),
    assistant("Done."),
    user("Also fix the citation style in section 2."),
    assistant("Section 2 now uses author-year citations throughout, matching the rest."),
  ];

  it("starts the new messages right after the last one the chat shows", () => {
    expect(
      planProviderThreadRefresh({ threadMessages: chat, providerMessages: conversation }),
    ).toEqual({ kind: "append", fromIndex: 2 });
  });

  it("adds nothing once the chat shows the whole conversation", () => {
    const refreshed = [...chat, ...conversation.slice(2)];
    expect(
      planProviderThreadRefresh({ threadMessages: refreshed, providerMessages: conversation }),
    ).toEqual({ kind: "append", fromIndex: conversation.length });
  });

  it("refuses a chat none of whose messages are in the conversation", () => {
    expect(
      planProviderThreadRefresh({
        threadMessages: [user("Summarize related work."), assistant("Here is a summary.")],
        providerMessages: conversation,
      }),
    ).toEqual({ kind: "unaligned" });
  });

  it("takes the whole conversation for a chat that shows no messages yet", () => {
    expect(
      planProviderThreadRefresh({ threadMessages: [], providerMessages: conversation }),
    ).toEqual({ kind: "append", fromIndex: 0 });
  });

  // Bounded check of two rules, run on every conversation of up to 5 messages:
  // 1. When the chat shows the conversation's first k messages, each as Synara showed it
  //    (the same assistant text; the user's typed text, which agy may hold with a block
  //    appended), the new messages are exactly the conversation's messages from k on.
  // 2. After those are added, a second refresh adds nothing.
  // The texts repeat and overlap ("go" is inside "go on", one long reply is inside the other,
  // a short reply starts a longer one), so many alignments tie and the cut must still land
  // right after the k-th message.
  describe("bounded check: every conversation of up to 5 messages", () => {
    const longReply = "The bibliography now resolves every key used in the draft.";
    const variants: ReadonlyArray<{ shown: RefreshMessage; held: RefreshMessage }> = [
      ...["go", "go on", "Fix it"].flatMap((typed) => [
        { shown: user(typed), held: user(typed) },
        { shown: user(typed), held: user(sentWithReference(typed)) },
      ]),
      ...[
        "Done.",
        "Done. The title is shorter.",
        longReply,
        `${longReply} Two keys were renamed.`,
      ].map((text) => ({ shown: assistant(text), held: assistant(text) })),
    ];
    const MAX_MESSAGES = 5;

    function* conversations(length: number): Generator<ReadonlyArray<number>> {
      if (length === 0) {
        yield [];
        return;
      }
      for (const prefix of conversations(length - 1)) {
        for (let variant = 0; variant < variants.length; variant += 1) {
          yield [...prefix, variant];
        }
      }
    }

    it("adds exactly the unseen messages, and nothing on a second refresh", () => {
      let cases = 0;
      for (let length = 0; length <= MAX_MESSAGES; length += 1) {
        for (const picks of conversations(length)) {
          const held = picks.map((pick) => variants[pick]!.held);
          for (let shownCount = 0; shownCount <= length; shownCount += 1) {
            const shown = picks.slice(0, shownCount).map((pick) => variants[pick]!.shown);
            const first = planProviderThreadRefresh({
              threadMessages: shown,
              providerMessages: held,
            });
            if (first.kind !== "append" || first.fromIndex !== shownCount) {
              expect.fail(
                `${JSON.stringify({ shown, held })} gave ${JSON.stringify(first)}, expected the messages from ${shownCount}`,
              );
            }
            const afterRefresh = [...shown, ...held.slice(shownCount)];
            const second = planProviderThreadRefresh({
              threadMessages: afterRefresh,
              providerMessages: held,
            });
            if (second.kind !== "append" || second.fromIndex !== length) {
              expect.fail(
                `${JSON.stringify({ afterRefresh, held })} gave ${JSON.stringify(second)} on a second refresh`,
              );
            }
            cases += 1;
          }
        }
      }
      // Each length n gives variants^n conversations and n + 1 cut points.
      let expectedCases = 0;
      for (let length = 0; length <= MAX_MESSAGES; length += 1) {
        expectedCases += variants.length ** length * (length + 1);
      }
      expect(cases).toBe(expectedCases);
    });
  });
});
