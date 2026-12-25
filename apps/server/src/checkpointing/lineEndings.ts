export type LineEnding = "\n" | "\r\n";

/** Null when there is no single ending to keep: binary, mixed, or no line break. */
export function uniformLineEnding(text: string): LineEnding | null {
  if (text.includes("\0")) return null;
  const breaks = text.split("\n").length - 1;
  if (breaks === 0) return null;
  const crlfBreaks = text.split("\r\n").length - 1;
  return crlfBreaks === 0 ? "\n" : crlfBreaks === breaks ? "\r\n" : null;
}

export function withLineEnding(text: string, ending: LineEnding): string {
  return text.replace(/\r?\n/g, ending);
}
