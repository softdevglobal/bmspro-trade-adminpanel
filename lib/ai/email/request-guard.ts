import { parseWrittenDate } from "./dates";
import { checkArea, type ServiceArea } from "./service-area";

/**
 * Two checks before Sophie offers times or adds a request (docs/sophie-email-improvements/03 and 04). Pure.
 *  - A date the customer asked for that has already passed: ask for a new one. Never swap in other times.
 *  - A place the business doesn't go to: say so, once, and stop for that site. A place on neither list (when the
 *    owner listed where they work) is the owner's decision.
 * Both are read in the business's time zone.
 */

export type RequestGuard =
  | { ok: true }
  | { ok: false; reason: "past_date"; asked: string }
  | { ok: false; reason: "date_unclear"; written: string; readings: string }
  | { ok: false; reason: "out_of_area"; place: string }
  | { ok: false; reason: "area_unknown" };

const localDay = (at: number, timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
};

/** "15 January 2024". */
export function longDate(date: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * The date the customer asked for when every date they gave is in the past ("15 January 2024"). Null when they
 * gave no written date, or any one is today or later, or one can't be read as a date ("Wednesday morning").
 */
export function askedPastDate(preferredTimes: readonly string[] | undefined, input: { sentAt: number; now: number; timeZone: string }): string | null {
  const times = (preferredTimes ?? []).map((time) => time.trim()).filter(Boolean);
  if (times.length === 0) return null;
  const today = localDay(input.now, input.timeZone);
  const dates = times.map((time) => parseWrittenDate(time, input.sentAt, input.timeZone));
  if (dates.some((date) => date === null || date >= today)) return null;
  return (dates as string[]).sort()[0];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "03/04" with no year could be 3 April or 4 March: Sophie asks instead of guessing. Only a day and month written with
 * a slash, both 12 or under and different, with no year. "9.30am", "3/4/2027" and "13/04" are not ambiguous.
 */
export function unclearDate(preferredTimes: readonly string[] | undefined): { written: string; readings: string } | null {
  for (const time of preferredTimes ?? []) {
    const found = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/.exec(time);
    if (!found) continue;
    const [first, second] = [Number(found[1]), Number(found[2])];
    if (first < 1 || second < 1 || first > 12 || second > 12 || first === second) continue;
    return { written: found[0], readings: `${first} ${MONTHS[second - 1]} or ${second} ${MONTHS[first - 1]}` };
  }
  return null;
}

export function guardRequest(input: {
  preferredTimes?: readonly string[];
  suburb?: string | null;
  address?: string | null;
  area: ServiceArea;
  sentAt: number;
  now: number;
  timeZone: string;
}): RequestGuard {
  // The place first: "we don't go there" is the answer whatever date they asked for.
  const area = checkArea({ suburb: input.suburb, address: input.address }, input.area);
  if (area.outcome === "out") return { ok: false, reason: "out_of_area", place: area.place ?? "that area" };
  const asked = askedPastDate(input.preferredTimes, input);
  if (asked) return { ok: false, reason: "past_date", asked };
  const unclear = unclearDate(input.preferredTimes);
  if (unclear) return { ok: false, reason: "date_unclear", ...unclear };
  if (area.outcome === "unknown") return { ok: false, reason: "area_unknown" };
  return { ok: true };
}
