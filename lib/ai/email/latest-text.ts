/**
 * The customer's newest words, separated from the earlier messages their mail app quoted underneath
 * ("On Mon, 1 Dec 2026 at 9:00 AM, Sophie <...> wrote:", "> ...", Outlook's "From: ... Sent: ...", forwarded headers).
 * Pure. Sorting and the quote-only check read the newest words; the quoted part is only background, so an old
 * "quote only" can't override a new request (and a new "quote only" can't be hidden by an old visit request).
 */

const WROTE = /^\s*on\s.{3,300}\bwrote:?\s*$/i;
const WROTE_START = /^\s*on\s.{3,300}$/i;
const ORIGINAL = /^\s*(-{2,}|_{3,}|={3,})\s*(original message|forwarded message|begin forwarded message)?\s*(-{2,}|_{3,}|={3,})?\s*$/i;
const FORWARD_BEGIN = /^\s*begin forwarded message:?\s*$/i;
const HEADER_LINE = /^\s*(from|sent|date|to|cc|subject):\s*\S/i;
const QUOTED_LINE = /^\s*>/;

/** Where the quoted history starts, as a line index, or -1. */
function quoteStart(lines: string[]): number {
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (WROTE.test(line)) return index;
    // "On Mon, 1 Dec 2026 at 9:00 AM, Name <a@b.com>" wrapped, with "wrote:" on the next line.
    if (WROTE_START.test(line) && /^\s*.{0,200}\bwrote:?\s*$/i.test(lines[index + 1] ?? "") && /\d/.test(line)) return index;
    if (ORIGINAL.test(line) && /original|forwarded/i.test(line)) return index;
    if (FORWARD_BEGIN.test(line)) return index;
    if (/^\s*_{5,}\s*$/.test(line) && HEADER_LINE.test(lines[index + 1] ?? "")) return index;
    // Outlook: "From: x" then Sent:/Date:/To:/Subject: within the next few lines.
    if (/^\s*from:\s*\S/i.test(line)) {
      const next = lines.slice(index + 1, index + 5).filter((candidate) => HEADER_LINE.test(candidate)).length;
      if (next >= 2) return index;
    }
    if (QUOTED_LINE.test(line)) return index;
  }
  return -1;
}

export function splitQuoted(text: string): { latest: string; history: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = quoteStart(lines);
  if (at < 0) return { latest: text.trim(), history: "" };
  const latest = lines.slice(0, at).join("\n").trim();
  // Nothing above the quote (the whole email is a forward or a quote): keep it all as the newest words.
  if (!latest) return { latest: text.trim(), history: "" };
  return { latest, history: lines.slice(at).join("\n").trim() };
}

export const latestText = (text: string): string => splitQuoted(text).latest;
