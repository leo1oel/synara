import { describe, expect, it } from "vitest";

import { getLatticeReplyTextStyle, getLatticeToolSummaryTextStyle } from "./chatTypography";

// Intent: in Lattice's panel, replies are 14/24 and tool summaries 12/18 at the 13px setting,
// both following the reader's chat font size, and staying legible at the smallest one.
describe("Lattice transcript type scale", () => {
  it.each([
    { setting: 11, reply: ["12px", 20.31], summary: ["11px", 15.23] },
    { setting: 13, reply: ["14px", 24], summary: ["12px", 18] },
    { setting: 18, reply: ["19px", 33.23], summary: ["17px", 24.92] },
  ] as const)("follows a $setting px chat font setting", ({ setting, reply, summary }) => {
    for (const [style, [fontSize, lineHeightPx]] of [
      [getLatticeReplyTextStyle(setting), reply],
      [getLatticeToolSummaryTextStyle(setting), summary],
    ] as const) {
      expect(style.fontSize).toBe(fontSize);
      expect(Number.parseFloat(String(style.lineHeight))).toBeCloseTo(lineHeightPx, 2);
    }
  });
});
