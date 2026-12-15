import { describe, expect, it } from "vitest";

import { isAntigravityContextOverflow } from "./antigravityContextOverflow.ts";

describe("isAntigravityContextOverflow", () => {
  it.each([
    "agent executor error: pre-invocation hook: context summarization: serializing trajectory for context summary: no messages fit within the context token budget",
    "agent executor error: could not convert a single message before hitting truncation",
  ])("recognises agy's overflow wording: %s", (text) => {
    expect(isAntigravityContextOverflow(text)).toBe(true);
  });

  it.each(["model overloaded", "Antigravity stopped responding", ""])(
    "ignores unrelated failures: %j",
    (text) => {
      expect(isAntigravityContextOverflow(text)).toBe(false);
    },
  );
});
