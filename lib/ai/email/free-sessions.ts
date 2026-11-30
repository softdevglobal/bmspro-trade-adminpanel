import { dateLabel } from "./hours";
import type { CardView } from "./cards";

/**
 * Free times for a new request, on the card (docs/sophie-email-learning-and-auto-reply.md §6.2, "as built"
 * 30 November 2026). When an email asks for a site inspection or a job, the card's form starts with the
 * first free morning or afternoon sessions from the business's own calendar, so the owner picks one
 * instead of working it out. Sophie books NOTHING: the owner confirms, as with every request.
 *
 * "Free" means what the booking page already means: an open day, not a closed date, and a session
 * (morning or afternoon) inside the working hours whose hourly slots are not all at the inspection
 * request capacity (lib/calendar/slot-occupancy.ts). All I/O comes in through `deps`, so the choice is
 * tested without Firebase.
 */

export type SessionName = "morning" | "afternoon";
export type SessionDay = { date: string; sessions: { timeRange: SessionName; exists: boolean; full: boolean }[] };
export type FreeSession = { date: string; timeRange: SessionName; label: string };

export type FreeSessionDeps = {
  timeZone(businessId: string): Promise<string>;
  businessHours(businessId: string, fromDate: string, toDate: string): Promise<{ startTime: string | null; endTime: string | null; openDays: number[] | null; closedDates: string[] }>;
  /** One load for the whole range (computeRequestSessionDays). */
  sessionDays(businessId: string, fromDate: string, toDate: string): Promise<SessionDay[]>;
};

const DAY_MS = 24 * 60 * 60_000;
export const SUGGEST_DAYS = 14;
export const SUGGEST_LIMIT = 3;

const localDate = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Pure: the first `limit` free sessions, earliest first. */
export function pickFreeSessions(
  days: readonly SessionDay[],
  rules: { openDays: readonly number[]; closedDates: ReadonlySet<string> },
  limit = SUGGEST_LIMIT,
): FreeSession[] {
  const picked: FreeSession[] = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!rules.openDays.includes(weekday(day.date)) || rules.closedDates.has(day.date)) continue;
    for (const session of day.sessions) {
      if (!session.exists || session.full) continue;
      picked.push({ date: day.date, timeRange: session.timeRange, label: `${dateLabel(day.date)}, ${session.timeRange}` });
      if (picked.length >= limit) return picked;
    }
  }
  return picked;
}

/**
 * The first free sessions from tomorrow, for the next two weeks. Empty when the open days and hours
 * aren't set (the owner sets them under Settings), when nothing is free, or when anything goes wrong:
 * the form is then just as it was.
 */
export async function suggestFreeSessions(deps: FreeSessionDeps, businessId: string, now = Date.now(), limit = SUGGEST_LIMIT): Promise<FreeSession[]> {
  try {
    const timeZone = await deps.timeZone(businessId);
    const from = addDays(localDate(now, timeZone), 1);
    const to = addDays(from, SUGGEST_DAYS - 1);
    const hours = await deps.businessHours(businessId, from, to);
    if (!hours.startTime || !hours.endTime || !hours.openDays?.length) return [];
    const days = await deps.sessionDays(businessId, from, to);
    return pickFreeSessions(days, { openDays: hours.openDays, closedDates: new Set(hours.closedDates) }, limit);
  } catch {
    return [];
  }
}

/** Does this card add a site inspection or a job request, so that a date matters? */
export const wantsDate = (card: Pick<CardView, "suggestions" | "prefill">) =>
  !!card.prefill && card.suggestions.some((item) => item.action.kind === "create_inspection" || item.action.kind === "create_job_request");

/** Puts the free times on the cards that need a date. One calendar look-up for all of them. */
export async function fillFreeTimes(deps: FreeSessionDeps, businessId: string, cards: CardView[], now = Date.now()): Promise<CardView[]> {
  if (!cards.some(wantsDate)) return cards;
  const slots = await suggestFreeSessions(deps, businessId, now);
  if (slots.length === 0) return cards;
  return cards.map((card) => (wantsDate(card) ? { ...card, freeTimes: slots } : card));
}
