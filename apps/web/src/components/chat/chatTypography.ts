import type { CSSProperties } from "react";
import {
  DEFAULT_CHAT_FONT_SIZE_PX,
  MIN_CHAT_FONT_SIZE_PX,
  normalizeChatFontSizePx,
} from "../../appSettings";

export const WORK_ROW_STACK_CLASS_NAME = "flex flex-col gap-3.5";
export const WORK_ROW_DISCLOSED_CLASS_NAME = "work-row-branches flex flex-col gap-3.5 pt-3.5";

// One-line user bubbles are capsules: `--radius-user-message` (index.css) is half their
// height. No squircle smoothing there, which would flatten the round ends.
export const USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME =
  "chat-user-message-bubble rounded-[var(--radius-user-message)]";
export const USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME =
  "chat-user-message-bubble squircle rounded-[var(--radius-user-message-multiline)]";
// Same grey as the highlighted row of the recent-view switcher (RecentViewSwitcher.tsx), a
// step stronger than the code-surface tint so the bubble reads on light and dark themes.
// The Lattice embed keeps its host's reading surface (--app-user-message-background, set in
// embedMode.ts) instead of the fixed grey.
export const USER_MESSAGE_BUBBLE_BACKGROUND_CLASS_NAME = [
  "bg-zinc-500/8 dark:bg-zinc-400/10",
  "[html[data-synara-embed=true]_&]:bg-[var(--app-user-message-background)]",
].join(" ");
export const USER_MESSAGE_BUBBLE_SHELL_PADDING_CLASS_NAME = "py-2.5";
export const USER_MESSAGE_BUBBLE_SHELL_HORIZONTAL_PADDING_CLASS_NAME = "px-3.5";
export const USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME = [
  USER_MESSAGE_BUBBLE_SHELL_HORIZONTAL_PADDING_CLASS_NAME,
  USER_MESSAGE_BUBBLE_SHELL_PADDING_CLASS_NAME,
].join(" ");

const USER_MESSAGE_BUBBLE_BORDER_WIDTH_CLASS_NAME = "border";
const USER_MESSAGE_BUBBLE_TEMPORARY_BORDER_CLASS_NAME = [
  USER_MESSAGE_BUBBLE_BORDER_WIDTH_CLASS_NAME,
  "border-dashed",
  "border-[color:color-mix(in_srgb,var(--color-primary)_60%,transparent)]",
].join(" ");
const USER_MESSAGE_BUBBLE_PLAIN_BORDER_CLASS_NAME = [
  USER_MESSAGE_BUBBLE_BORDER_WIDTH_CLASS_NAME,
  "border-transparent",
].join(" ");

export const USER_INPUT_EXCHANGE_BUBBLE_CLASS_NAME = [
  USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME,
  USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
  USER_MESSAGE_BUBBLE_BORDER_WIDTH_CLASS_NAME,
  "border-dashed border-[color:var(--color-border)]",
  "w-max max-w-[85%] min-w-0",
].join(" ");

export const CHAT_BUBBLE_CHROME_CLASS_NAME = [
  USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
  USER_MESSAGE_BUBBLE_PLAIN_BORDER_CLASS_NAME,
].join(" ");

export function userMessageBubbleBorderClassName(isTemporaryThread: boolean): string {
  return isTemporaryThread
    ? USER_MESSAGE_BUBBLE_TEMPORARY_BORDER_CLASS_NAME
    : USER_MESSAGE_BUBBLE_PLAIN_BORDER_CLASS_NAME;
}
const CHAT_TRANSCRIPT_LINE_HEIGHT_RATIO = 1.625;

export function getChatTranscriptLineHeightPx(chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX): number {
  return normalizeChatFontSizePx(chatFontSizePx) * CHAT_TRANSCRIPT_LINE_HEIGHT_RATIO;
}

export function getChatTranscriptUserMessageLineHeightPx(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): number {
  return getChatTranscriptLineHeightPx(chatFontSizePx);
}

function buildChatTextStyle(fontSizePx: number, lineHeightPx: number): CSSProperties {
  return {
    fontSize: `${fontSizePx}px`,
    lineHeight: `${lineHeightPx}px`,
  };
}

export function getChatTranscriptTextStyle(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): CSSProperties {
  const normalizedChatFontSizePx = normalizeChatFontSizePx(chatFontSizePx);
  return buildChatTextStyle(
    normalizedChatFontSizePx,
    getChatTranscriptLineHeightPx(normalizedChatFontSizePx),
  );
}

export function getChatTranscriptUserMessageTextStyle(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): CSSProperties {
  const normalizedChatFontSizePx = normalizeChatFontSizePx(chatFontSizePx);
  return buildChatTextStyle(
    normalizedChatFontSizePx,
    getChatTranscriptUserMessageLineHeightPx(normalizedChatFontSizePx),
  );
}

export const LATTICE_REPLY_CLASS_NAME = "chat-markdown--lattice-reply";

// Lattice's panel sets replies one step above its tool log: 14/24 and 12/18 at the 13px setting.
export function getLatticeReplyTextStyle(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): CSSProperties {
  const base = normalizeChatFontSizePx(chatFontSizePx);
  return {
    ...buildChatTextStyle(base + 1, (base * 24) / 13),
    // Read by index.css so code blocks and tables keep the transcript's own size.
    "--chat-block-font-size": `${base}px`,
    "--chat-block-line-height": `${getChatTranscriptLineHeightPx(base)}px`,
  } as CSSProperties;
}

export function getLatticeToolSummaryTextStyle(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): CSSProperties {
  const base = normalizeChatFontSizePx(chatFontSizePx);
  return buildChatTextStyle(Math.max(MIN_CHAT_FONT_SIZE_PX, base - 1), (base * 18) / 13);
}

export function getChatMessageFooterTextStyle(
  chatFontSizePx = DEFAULT_CHAT_FONT_SIZE_PX,
): CSSProperties {
  const normalizedChatFontSizePx = normalizeChatFontSizePx(chatFontSizePx);
  const footerFontSizePx = Math.max(8, normalizedChatFontSizePx - 2);
  return buildChatTextStyle(footerFontSizePx, getChatTranscriptLineHeightPx(footerFontSizePx));
}
