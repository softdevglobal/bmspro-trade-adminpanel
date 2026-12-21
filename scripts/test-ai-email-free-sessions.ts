import assert from "node:assert/strict";
import test from "node:test";

import type { CardView } from "../lib/ai/email/cards";
import { fillFreeTimes, pickFreeSessions, suggestFreeSessions, wantsDate, type FreeSessionDeps, type SessionDay } from "../lib/ai/email/free-sessions";

// docs/sophie-email-learning-and-auto-reply.md §6.2 (as built 30 November 2026): free times on the card.

const NOON = Date.UTC(2026, 10, 26, 1, 0); // 12 pm 26 November in Melbourne, so tomorrow is 2026-11-27
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const open = { exists: true, full: false } as const;

/** `count` days from `from`, every session free unless `overrides` says otherwise. */
function days(from: string, count: number, overrides: Record<string, Partial<Record<"morning" | "afternoon", { exists: boolean; full: boolean }>>> = {}): SessionDay[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.parse(`${from}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10);
    return { date, sessions: (["morning", "afternoon"] as const).map((timeRange) => ({ timeRange, ...(overrides[date]?.[timeRange] ?? open) })) };
  });
}
const MON_TO_FRI = [1, 2, 3, 4, 5];

test("the first three free sessions, earliest first, on open days only", () => {
  const picked = pickFreeSessions(days("2026-11-27", 14), { openDays: MON_TO_FRI, closedDates: new Set() });
  assert.equal(picked.length, 3);
  assert.ok(picked.every((slot) => MON_TO_FRI.includes(weekday(slot.date))), "never a weekend");
  assert.deepEqual(picked.map((slot) => slot.timeRange), ["morning", "afternoon", "morning"]);
  assert.deepEqual(picked.map((slot) => slot.date), [...picked.map((slot) => slot.date)].sort());
  assert.match(picked[0].label, /^\w+ \d+ \w+, morning$/);
});

test("a closed date, a full session and a session outside the working hours are never offered", () => {
  const list = days("2026-11-30", 5); // Mon 30 Nov to Fri 4 Dec
  const picked = pickFreeSessions(list, {
    openDays: MON_TO_FRI,
    closedDates: new Set(["2026-11-30"]),
  }, 10);
  assert.ok(!picked.some((slot) => slot.date === "2026-11-30"));
  const busy = pickFreeSessions(days("2026-12-01", 2, { "2026-12-01": { morning: { exists: true, full: true } } }), { openDays: MON_TO_FRI, closedDates: new Set() }, 10);
  assert.ok(!busy.some((slot) => slot.date === "2026-12-01" && slot.timeRange === "morning"));
  assert.ok(busy.some((slot) => slot.date === "2026-12-01" && slot.timeRange === "afternoon"), "the other session that day is still free");
  const shortDay = pickFreeSessions(days("2026-12-01", 1, { "2026-12-01": { afternoon: { exists: false, full: false } } }), { openDays: MON_TO_FRI, closedDates: new Set() }, 10);
  assert.deepEqual(shortDay.map((slot) => slot.timeRange), ["morning"], "no afternoon session in the working hours");
});

function deps(options: { hours?: Awaited<ReturnType<FreeSessionDeps["businessHours"]>>; list?: SessionDay[]; fail?: boolean } = {}) {
  const calls = { range: [] as string[], sessionDays: 0 };
  const value: FreeSessionDeps = {
    timeZone: async () => "Australia/Melbourne",
    businessHours: async (_id, from, to) => {
      calls.range.push(`${from}..${to}`);
      if (options.fail) throw new Error("boom");
      return options.hours ?? { startTime: "08:00", endTime: "17:00", openDays: MON_TO_FRI, closedDates: [] };
    },
    sessionDays: async (_id, from) => { calls.sessionDays++; return options.list ?? days(from, 14); },
  };
  return { value, calls };
}

test("times start tomorrow in the business's time zone and look two weeks ahead", async () => {
  const d = deps();
  const slots = await suggestFreeSessions(d.value, "business-a", NOON);
  assert.deepEqual(d.calls.range, ["2026-11-27..2026-12-10"]);
  assert.equal(slots.length, 3);
  assert.ok(slots.every((slot) => slot.date >= "2026-11-27"));
});

test("without open days and hours, with nothing free, or when anything fails: no suggestion, never an error", async () => {
  assert.deepEqual(await suggestFreeSessions(deps({ hours: { startTime: null, endTime: null, openDays: null, closedDates: [] } }).value, "business-a", NOON), []);
  assert.deepEqual(await suggestFreeSessions(deps({ hours: { startTime: "08:00", endTime: "17:00", openDays: [], closedDates: [] } }).value, "business-a", NOON), []);
  const allFull = days("2026-11-27", 14).map((day) => ({ ...day, sessions: day.sessions.map((session) => ({ ...session, full: true })) }));
  assert.deepEqual(await suggestFreeSessions(deps({ list: allFull }).value, "business-a", NOON), []);
  assert.deepEqual(await suggestFreeSessions(deps({ fail: true }).value, "business-a", NOON), []);
});

const card = (actions: string[], prefill = true) => ({
  suggestions: actions.map((kind) => ({ action: { kind }, label: kind })),
  prefill: prefill ? { email: "a@b.example" } : null,
  freeTimes: null,
}) as unknown as CardView;

test("only a card that adds an inspection or a job request gets times, from one look at the calendar", async () => {
  assert.equal(wantsDate(card(["save_customer", "create_inspection"])), true);
  assert.equal(wantsDate(card(["create_job_request"])), true);
  assert.equal(wantsDate(card(["reply", "notify_owner"])), false);
  assert.equal(wantsDate(card(["create_inspection"], false)), false);

  const d = deps();
  const cards = [card(["create_inspection"]), card(["reply"]), card(["create_job_request"])];
  const filled = await fillFreeTimes(d.value, "business-a", cards, NOON);
  assert.equal(filled[0].freeTimes?.length, 3);
  assert.equal(filled[1].freeTimes, null);
  assert.equal(filled[2].freeTimes?.length, 3);
  assert.equal(d.calls.sessionDays, 1, "one calendar look-up for all the cards");

  const none = deps();
  await fillFreeTimes(none.value, "business-a", [card(["reply"])], NOON);
  assert.equal(none.calls.sessionDays, 0, "no look-up when no card needs a date");
});
