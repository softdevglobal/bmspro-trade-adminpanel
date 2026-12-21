/**
 * Which of the offered times the customer picked ("Wednesday morning suits", "the second one", "Wed 2 Dec").
 * Pure. It only ever chooses among the times Sophie offered (or the calendar's free sessions): it never turns
 * words into a new date. Anything unclear, more than one match, or a "doesn't suit" means no choice, and the
 * owner reads it.
 */

export type SessionOption = { date: string; timeRange: "morning" | "afternoon" | string };

const WEEKDAYS: [RegExp, number][] = [
  [/\bsun(day)?\b/, 0], [/\bmon(day)?\b/, 1], [/\btue(s|sday)?\b/, 2], [/\bwed(nesday)?\b/, 3],
  [/\bthu(r|rs|rsday)?\b/, 4], [/\bfri(day)?\b/, 5], [/\bsat(urday)?\b/, 6],
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ORDINALS: [RegExp, number][] = [
  [/\b(first|1st)( one| option| time)?\b/, 0], [/\b(second|2nd)( one| option| time)?\b/, 1], [/\b(third|3rd|last)( one| option| time)?\b/, 2],
];
/** "Wednesday doesn't suit", "can't do Tuesday", "not available": never read as a choice. */
const NEGATIVE = /\b(not|n't|cannot|can't|cant|unable|won't|wont|no good|doesn't|doesnt|busy|away)\b/;

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export function chooseOffered<T extends SessionOption>(raw: string, options: readonly T[]): T | null {
  const text = raw.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");
  if (!text.trim() || options.length === 0 || NEGATIVE.test(text)) return null;

  // "The second one" refers to the order they were offered in.
  for (const [pattern, index] of ORDINALS) {
    if (pattern.test(text) && !WEEKDAYS.some(([day]) => day.test(text))) return options[index] ?? null;
  }

  const days = WEEKDAYS.filter(([pattern]) => pattern.test(text)).map(([, day]) => day);
  // "am"/"pm" only after a number ("10am"): a bare "am" is just "I am".
  const range = /\b(morning|before lunch)\b|\d\s?am\b/.test(text) ? "morning" : /\b(afternoon|arvo|after lunch)\b|\d\s?pm\b/.test(text) ? "afternoon" : null;
  // "2 Dec", "2nd December", "December 2".
  const dayOfMonth = text.match(/\b(\d{1,2})(st|nd|rd|th)?\s+([a-z]{3})[a-z]*\b/) ?? text.match(/\b([a-z]{3})[a-z]*\s+(\d{1,2})(st|nd|rd|th)?\b/);
  let date: { day: number; month: number } | null = null;
  if (dayOfMonth) {
    const [dayText, monthText] = /\d/.test(dayOfMonth[1]) ? [dayOfMonth[1], dayOfMonth[3]] : [dayOfMonth[2], dayOfMonth[1]];
    const month = MONTHS.indexOf(monthText.slice(0, 3));
    if (month >= 0) date = { day: Number(dayText), month: month + 1 };
  }
  if (days.length > 1 || (days.length === 0 && !date)) return null;

  const matches = options.filter((option) => {
    if (days.length === 1 && weekday(option.date) !== days[0]) return false;
    if (date) {
      const [, month, day] = option.date.split("-").map(Number);
      if (month !== date.month || day !== date.day) return false;
    }
    return range === null || option.timeRange === range;
  });
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) return null;
  const earliest = [...matches].sort((a, b) => a.date.localeCompare(b.date) || (a.timeRange === "morning" ? -1 : 1));
  // "Wednesday" with both sessions offered that day: still one day, so the first session of it.
  if (range === null && matches.every((option) => option.date === matches[0].date)) return earliest[0];
  // "Friday" with several Fridays free: the next one, as people mean it. Only by weekday, never a guessed date.
  if (days.length === 1 && !date && (range !== null || new Set(matches.map((option) => option.date)).size === matches.length)) return earliest[0];
  return null;
}
