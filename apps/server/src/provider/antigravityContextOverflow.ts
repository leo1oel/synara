/**
 * agy ends a turn with these errors when even its newest step (usually one huge
 * tool output or document) cannot fit the model's context budget. The newer
 * wording comes from agy's trajectory serializer; the older one from its
 * previous truncation pass. Resuming the same agy conversation hits the same
 * step again, so the native session is unrecoverable.
 */
const CONTEXT_OVERFLOW_PATTERNS: ReadonlyArray<RegExp> = [
  /no messages fit within the context token budget/iu,
  /could not convert a single message before hitting truncation/iu,
];

export function isAntigravityContextOverflow(message: string): boolean {
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message));
}

/** Shown on the failed turn; the thread's next message starts a fresh agy session. */
export const ANTIGRAVITY_CONTEXT_OVERFLOW_MESSAGE =
  "Antigravity's context is full: a single step (such as a very large file or tool output) did not fit, so this turn stopped. Your next message starts a fresh Antigravity session with a summary of this thread; the failed request was not re-sent.\n" +
  "Antigravity 的上下文已满：单个步骤（例如过大的文件或工具输出）超出了限制，本轮已停止。你的下一条消息会以本线程的摘要开启新的 Antigravity 会话；失败的请求不会自动重发。";
