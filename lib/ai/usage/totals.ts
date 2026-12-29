import { AggregateField, type CollectionReference, type Query } from "firebase-admin/firestore";
import { isMissingFirestoreIndex } from "@/lib/firebase/indexed-query";
import { countReads } from "@/lib/server-timing";
import { serviceMsInPeriod, type UsageEvent, type UsageKind, type UsagePeriod } from "./calculation";

/**
 * Usage totals added up by Firestore, so a period costs about one read per 1,000 events instead of
 * one per event. The totals always come from the events themselves: there is no stored balance to drift.
 */
const KINDS: UsageKind[] = ["voice", "chat", "email"];
/** No event lasts longer than this (voiceUsage rejects longer calls), so only events ending this
 * soon after a period boundary can have started before it. */
const LONGEST_EVENT_MS = 6 * 3_600_000;

export type UsageTotals = { breakdown: Record<UsageKind, number>; eventCount: number };
/** Thrown by the slow count (only used without the indexes) when a period has more events than it reads. */
export const USAGE_LIMIT_ERROR = "Usage period exceeds reporting limit";

/** Events that ended inside [from, to). */
const endedIn = (events: Query, from: number, to: number) =>
  events.where("endedAt", ">=", from).where("endedAt", "<", to);

async function read(query: Query): Promise<UsageEvent[]> {
  const snapshot = await query.get();
  countReads(Math.max(1, snapshot.docs.length));
  return snapshot.docs.map(doc => doc.data() as UsageEvent);
}

/** The corrections for calls that run across the start or the end of the period. */
async function boundaries(events: CollectionReference, period: UsagePeriod): Promise<UsageTotals> {
  const [atStart, afterEnd] = await Promise.all([
    read(endedIn(events, period.start, Math.min(period.start + LONGEST_EVENT_MS, period.end))),
    read(endedIn(events, period.end, period.end + LONGEST_EVENT_MS)),
  ]);
  const totals: UsageTotals = { breakdown: { voice: 0, chat: 0, email: 0 }, eventCount: 0 };
  // Events that ended inside the period were added whole: take off the part before it started.
  for (const event of atStart) {
    const counted = serviceMsInPeriod(event, period);
    if (event.serviceMs > 0) totals.breakdown[event.kind] -= event.serviceMs - counted;
    if (event.serviceMs > 0 && counted === 0) totals.eventCount -= 1;
  }
  // Events that ended after the period were not added: add the part inside it.
  for (const event of afterEnd) {
    const counted = serviceMsInPeriod(event, period);
    totals.breakdown[event.kind] += counted;
    if (counted > 0) totals.eventCount += 1;
  }
  return totals;
}

async function aggregate(query: Query) {
  const snapshot = await query.aggregate({ ms: AggregateField.sum("serviceMs"), events: AggregateField.count() }).get();
  const { ms, events } = snapshot.data();
  countReads(Math.max(1, Math.ceil(events / 1000)));
  return { ms: ms ?? 0, events };
}

/** The old way, used only until the indexes are deployed. */
async function scan(events: CollectionReference, period: UsagePeriod): Promise<UsageTotals> {
  const rows = await read(events.where("endedAt", ">=", period.start).orderBy("endedAt").limit(10_001));
  // Never display a partial balance as an accurate one.
  if (rows.length > 10_000) throw new Error(USAGE_LIMIT_ERROR);
  const totals: UsageTotals = { breakdown: { voice: 0, chat: 0, email: 0 }, eventCount: 0 };
  for (const event of rows) {
    const counted = serviceMsInPeriod(event, period);
    totals.breakdown[event.kind] += counted;
    if (counted > 0) totals.eventCount += 1;
  }
  return totals;
}

async function withFallback(events: CollectionReference, period: UsagePeriod, run: () => Promise<UsageTotals>) {
  try {
    return await run();
  } catch (error) {
    if (!isMissingFirestoreIndex(error)) throw error;
    console.warn("[firestore-reads] ai-usage-totals: index unavailable; adding up every event. Deploy firestore indexes.");
    return scan(events, period);
  }
}

/** Totals by kind, for the usage page. */
export function usageTotals(events: CollectionReference, period: UsagePeriod): Promise<UsageTotals> {
  return withFallback(events, period, async () => {
    const window = endedIn(events, period.start, period.end).where("serviceMs", ">", 0);
    const [edges, ...kinds] = await Promise.all([
      boundaries(events, period),
      ...KINDS.map(kind => aggregate(window.where("kind", "==", kind))),
    ]);
    KINDS.forEach((kind, i) => {
      edges.breakdown[kind] += kinds[i].ms;
      edges.eventCount += kinds[i].events;
    });
    return edges;
  });
}

/** The latest events shown on the usage page. */
export async function recentUsage(events: CollectionReference, period: UsagePeriod): Promise<UsageEvent[]> {
  const [inside, afterEnd] = await Promise.all([
    // More than 20, because a few entries (a session with no talk time) count for nothing.
    read(endedIn(events, period.start, period.end).orderBy("endedAt", "desc").limit(40)),
    // A call still running when the period ended.
    read(endedIn(events, period.end, period.end + LONGEST_EVENT_MS)),
  ]);
  return [...inside, ...afterEnd].filter(event => serviceMsInPeriod(event, period) > 0)
    .sort((a, b) => b.endedAt - a.endedAt).slice(0, 20);
}
