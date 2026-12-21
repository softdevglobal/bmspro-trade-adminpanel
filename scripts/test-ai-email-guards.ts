import assert from "node:assert/strict";
import test from "node:test";

import { Timestamp } from "firebase-admin/firestore";

import { threadDetails, threadHasOtherSenders, threadPendingRequest } from "../lib/ai/email/conversation";
import { latestText, splitQuoted } from "../lib/ai/email/latest-text";
import { askedPastDate, guardRequest, longDate, unclearDate } from "../lib/ai/email/request-guard";
import { checkArea, serviceAreaFrom, tidyPlaces, type ServiceArea } from "../lib/ai/email/service-area";
import { effectiveIdentity, mapIdentity, NO_IDENTITY, plausiblePhone, tidyIdentity } from "../lib/ai/email/appearance";
import { applyCodeChecks, asksForQuoteOnly } from "../lib/ai/email/classify";
import { renderReply, type ReplyFacts } from "../lib/ai/email/templates";
import { DEFAULT_STYLE } from "../lib/ai/email/style";
import type { EmailTriageResult } from "../lib/ai/email/types";
import { knowledgeCoverage } from "../lib/ai/email/knowledge-coverage";
import { KNOWLEDGE_ITEMS, missingSentence, pilotChecklist, pilotChecklistRequired, pilotReady } from "../lib/ai/email/readiness";
import { fakeFirestore } from "./fake-firestore";

// docs/sophie-email-improvements: thread isolation (01), the customer's newest words (02), past dates (03) and the
// service area (04).

// ---- 02: the newest words, apart from quoted history --------------------------------------------

test("the newest words are separated from what the mail app quoted underneath", () => {
  const gmail = "Actually, could someone come and look first?\n\nOn Mon, 30 Nov 2026 at 9:04 AM, Safe Spark <hello@safespark.example> wrote:\n> I'm after a quote only at this stage.";
  assert.deepEqual(splitQuoted(gmail), { latest: "Actually, could someone come and look first?", history: "On Mon, 30 Nov 2026 at 9:04 AM, Safe Spark <hello@safespark.example> wrote:\n> I'm after a quote only at this stage." });

  const wrapped = "Yes please.\n\nOn Mon, 30 Nov 2026 at 9:04 AM, Safe Spark\n<hello@safespark.example> wrote:\n> older";
  assert.equal(latestText(wrapped), "Yes please.");

  const outlook = "Thanks, that works.\n\nFrom: Safe Spark <hello@safespark.example>\nSent: Monday, 30 November 2026 9:04 AM\nTo: Alex\nSubject: Re: Quote\n\nolder words";
  assert.equal(latestText(outlook), "Thanks, that works.");

  assert.equal(latestText("Hi\n\n-----Original Message-----\nFrom: x\nolder"), "Hi");
  assert.equal(latestText("Just one plain message."), "Just one plain message.");
  // Nothing above the quote: the whole email is kept as the newest words.
  assert.equal(latestText("> only a quote"), "> only a quote");
});

test("an old 'quote only' in the quoted history can't override a new request, and the reverse", () => {
  const quote = "Hi, could you please send a quote for 26 downlights? Quote only at this stage.";
  const visit = `Actually, could someone come and look first?\n\nOn Mon, 30 Nov 2026 at 9:04 AM, Alex wrote:\n> ${quote}`;
  assert.equal(asksForQuoteOnly(visit), true, "the whole email still says it");
  assert.equal(asksForQuoteOnly(latestText(visit)), false, "the newest words don't");

  const result = { kind: "inspection_request", flags: [] } as unknown as EmailTriageResult;
  assert.equal(applyCodeChecks(result, [], latestText(visit)).kind, "inspection_request");
  assert.equal(applyCodeChecks(result, [], latestText(`Quote only please.\n\nOn Mon, Sam wrote:\n> please come and inspect`)).kind, "quote_request");
});

// ---- 01: one customer's details are never mixed with another person's -------------------------

const OWNER = { businessId: "business-a", threadId: "thread-1", connectionId: "conn-a", senderKey: "key-jordan" };
const row = (senderKey: string | undefined, extracted: Record<string, unknown>, at: number, extra: Record<string, unknown> = {}) => ({
  businessId: "business-a", threadId: "thread-1", connectionId: "conn-a", ...(senderKey ? { senderKey } : {}),
  result: { extracted }, updatedAt: Timestamp.fromMillis(at), ...extra,
});
const CURRENT = { extracted: { customerName: "Jordan Test" } } as unknown as EmailTriageResult;

test("a thread's details come only from the same sender, mailbox and business", async () => {
  const { db, table } = fakeFirestore();
  table("ai_email_triage").set("t1", row("key-jordan", { service: "switchboard check", phone: "0400 333 444" }, 1));
  table("ai_email_triage").set("t2", row("key-casey", { phone: "0400 111 222", address: "14 Example Road", suburb: "Ryde" }, 2));
  table("ai_email_triage").set("t3", row(undefined, { phone: "0400 999 999" }, 3));
  table("ai_email_triage").set("t4", { ...row("key-jordan", { address: "1 Other Business St" }, 4), businessId: "business-b" });
  table("ai_email_triage").set("t5", { ...row("key-jordan", { suburb: "Other Mailbox" }, 5), connectionId: "conn-z" });

  const merged = await threadDetails(db, { ...OWNER, current: CURRENT });
  assert.deepEqual(merged, { service: "switchboard check", phone: "0400 333 444", customerName: "Jordan Test" });
});

test("another person writing in the thread means Sophie adds nothing herself; the same person alone doesn't", async () => {
  const { db, table } = fakeFirestore();
  table("ai_email_triage").set("t1", row("key-jordan", { service: "downlights" }, 1));
  assert.equal(await threadHasOtherSenders(db, OWNER), false, "one customer over several emails");
  table("ai_email_triage").set("t2", row("key-casey", { phone: "0400 111 222" }, 2));
  assert.equal(await threadHasOtherSenders(db, OWNER), true, "a landlord joins in");
  assert.equal(await threadHasOtherSenders(db, { ...OWNER, threadId: "" }), false);
});

test("a row from before senders were stored counts as someone else, and a placeholder row doesn't", async () => {
  const { db, table } = fakeFirestore();
  table("ai_email_triage").set("old", row(undefined, { phone: "0400 999 999" }, 1));
  assert.equal(await threadHasOtherSenders(db, OWNER), true);
  const placeholders = fakeFirestore();
  placeholders.table("ai_email_triage").set("now", { businessId: "business-a", threadId: "thread-1", connectionId: "conn-a" });
  assert.equal(await threadHasOtherSenders(placeholders.db, OWNER), false, "the email being sorted right now has no result yet");
});

test("a time pick only applies to a request made from this customer's own emails", async () => {
  const { db, table } = fakeFirestore();
  table("ai_email_triage").set("a".repeat(40), row("key-jordan", {}, 1));
  table("requests").set("req-1", { businessId: "business-a", status: "pending", sophieEmailTriageId: "a".repeat(40), createdAt: "2026-12-01T00:00:00Z", preferredSlots: [{ date: "2026-12-02", timeRange: "morning" }] });
  assert.deepEqual(await threadPendingRequest(db, OWNER), { id: "req-1", slots: [{ date: "2026-12-02", timeRange: "morning" }], offered: null });
  // The reply that was sent kept its own list, in the order the customer read it, even if the request's order changed since.
  const sent = [{ date: "2026-12-02", timeRange: "morning" }, { date: "2026-12-02", timeRange: "afternoon" }, { date: "2026-12-03", timeRange: "morning" }];
  table("ai_email_triage").set("a".repeat(40), { ...row("key-jordan", {}, 1), offeredSlots: { slots: sent, timeZone: "Australia/Sydney", sentAt: 500, template: "request_received" } });
  table("requests").set("req-1", { businessId: "business-a", status: "pending", sophieEmailTriageId: "a".repeat(40), createdAt: "2026-12-01T00:00:00Z", preferredSlots: [sent[2], sent[0], sent[1]] });
  const pending = await threadPendingRequest(db, OWNER);
  assert.deepEqual(pending?.offered, { slots: sent, sentAt: 500 });
  assert.deepEqual(pending?.slots, [sent[2], sent[0], sent[1]]);
  assert.equal(await threadPendingRequest(db, { ...OWNER, senderKey: "key-casey" }), null, "Casey didn't write the email behind that request");
});

// ---- 03: a date that has already passed ---------------------------------------------------------

const SYDNEY = "Australia/Sydney";
const DEC_1 = Date.UTC(2026, 11, 1, 1, 0); // 12 pm, 1 Dec 2026 in Sydney

test("a date that has already passed is asked about; a future or unreadable date is not", () => {
  const input = { sentAt: DEC_1, now: DEC_1, timeZone: SYDNEY };
  assert.equal(askedPastDate(["15 January 2024"], input), "2024-01-15");
  assert.equal(askedPastDate(["15/01/2024"], input), "2024-01-15");
  assert.equal(askedPastDate(["15 January 2027"], input), null);
  assert.equal(askedPastDate(["15 January 2024", "Wednesday morning"], input), null, "one date can't be read, so it isn't judged");
  assert.equal(askedPastDate(["15 January 2024", "20 December 2026"], input), null, "one future date is enough");
  assert.equal(askedPastDate(["Wednesday morning"], input), null);
  assert.equal(askedPastDate([], input), null);
  assert.equal(askedPastDate(undefined, input), null);
  assert.equal(longDate("2024-01-15"), "15 January 2024");
});

test("today is not past in the business's time zone, even when it is already tomorrow in UTC", () => {
  // 9:30 pm, 1 Dec in Melbourne is 10:30 UTC, still 1 Dec. 11 pm in Sydney on 1 Dec is 12:00 UTC 1 Dec.
  const lateSydney = Date.UTC(2026, 11, 1, 12, 30); // 11:30 pm 1 Dec in Sydney
  assert.equal(askedPastDate(["1 December 2026"], { sentAt: lateSydney, now: lateSydney, timeZone: SYDNEY }), null);
  // 12:30 am on 2 Dec in Sydney is still 1 Dec in UTC; "1 December" has now passed in Sydney.
  const justAfter = Date.UTC(2026, 11, 1, 13, 30);
  assert.equal(askedPastDate(["1 December 2026"], { sentAt: justAfter, now: justAfter, timeZone: SYDNEY }), "2026-12-01");
});

// ---- 04: service area ---------------------------------------------------------------------------

const area = (over: Partial<ServiceArea> = {}): ServiceArea => ({ serviceSuburbs: ["Ryde", "Epping", "2112"], excludedSuburbs: ["Penrith"], approvedAt: 1, ...over });

test("with no approved list, Sophie doesn't check the place at all", () => {
  assert.equal(checkArea({ suburb: "Penrith" }, area({ approvedAt: null })).outcome, "unconfigured");
  assert.equal(checkArea({ suburb: "Penrith" }, area({ serviceSuburbs: [], excludedSuburbs: [] })).outcome, "unconfigured");
});

test("an excluded suburb is out; a listed one is in; one on neither list is the owner's decision", () => {
  assert.deepEqual(checkArea({ suburb: "Penrith" }, area()), { outcome: "out", place: "Penrith" });
  assert.deepEqual(checkArea({ suburb: "penrith nsw 2750" }, area()), { outcome: "out", place: "penrith nsw 2750" });
  assert.equal(checkArea({ suburb: "Ryde" }, area()).outcome, "in");
  assert.equal(checkArea({ suburb: "Parramatta" }, area()).outcome, "unknown");
  assert.equal(checkArea({ suburb: "Parramatta" }, area({ serviceSuburbs: [] })).outcome, "in", "only a 'never' list: everywhere else is fine");
  assert.equal(checkArea({}, area()).outcome, "unknown", "no place given yet");
});

test("a postcode on the list matches the postcode in the address, and a street name never decides the suburb", () => {
  assert.equal(checkArea({ suburb: "Somewhere", address: "5 Test St, NSW 2112" }, area()).outcome, "in");
  assert.equal(checkArea({ suburb: "Ryde", address: "12 Penrith Road" }, area()).outcome, "in", "Penrith Road in Ryde");
  assert.equal(checkArea({ address: "3 Test Way, Penrith NSW 2750" }, area()).outcome, "out", "with no suburb the address is read");
  assert.equal(checkArea({ suburb: "Rydelands" }, area()).outcome, "unknown", "whole words only");
});

test("the business's own Service areas are tidied and used as the places it serves", () => {
  assert.deepEqual(tidyPlaces("Ryde,  Epping\nryde ; Penrith"), ["Ryde", "Epping", "Penrith"]);
  assert.deepEqual(tidyPlaces(["x", "  Ryde  ", 5, "R".repeat(41)]), ["Ryde"]);
  assert.deepEqual(serviceAreaFrom(undefined), { serviceSuburbs: [], excludedSuburbs: [], approvedAt: null }, "no Service areas: no check");
  assert.deepEqual(serviceAreaFrom([" Ryde ", "Kundasale", "ryde"]), { serviceSuburbs: ["Ryde", "Kundasale"], excludedSuburbs: [], approvedAt: 1 });
  assert.equal(checkArea({ suburb: "Kundasale" }, serviceAreaFrom(["Kundasale"])).outcome, "in");
  assert.equal(checkArea({ suburb: "Penrith" }, serviceAreaFrom(["Kundasale"])).outcome, "unknown", "a place that isn't on the list is the owner's decision");
  assert.equal(checkArea({ suburb: "Penrith" }, serviceAreaFrom([])).outcome, "unconfigured");
});

test("the guard: the place first, then a past date, then a place the owner hasn't listed", () => {
  const base = { sentAt: DEC_1, now: DEC_1, timeZone: SYDNEY, area: area() };
  assert.deepEqual(guardRequest({ ...base, suburb: "Penrith", preferredTimes: ["15 January 2024"] }), { ok: false, reason: "out_of_area", place: "Penrith" });
  assert.deepEqual(guardRequest({ ...base, suburb: "Ryde", preferredTimes: ["15 January 2024"] }), { ok: false, reason: "past_date", asked: "2024-01-15" });
  assert.deepEqual(guardRequest({ ...base, suburb: "Parramatta" }), { ok: false, reason: "area_unknown" });
  assert.deepEqual(guardRequest({ ...base, suburb: "Ryde", preferredTimes: ["15 January 2027"] }), { ok: true });
  assert.deepEqual(guardRequest({ ...base, area: area({ approvedAt: null }), suburb: "Penrith", preferredTimes: [] }), { ok: true }, "no list, no check");
});

// ---- The two replies -------------------------------------------------------------------------

const FACTS: ReplyFacts = { businessName: "Safe Spark Electrical", businessPhone: null, ownerFirstName: null, firstName: "Morgan", serviceName: null, suburb: null, originalSubject: "Intercom inspection", firstInThread: true };

test("a past date is asked about with no times and no booking; an excluded place gets one polite no", () => {
  const past = renderReply("date_needed", { ...FACTS, serviceName: "a video intercom inspection", pastDate: "15 January 2024" }, DEFAULT_STYLE);
  assert.ok(past.ok);
  assert.equal(past.body, [
    "Hi Morgan,", "",
    "Thanks for getting in touch about a video intercom inspection. 15 January 2024 has already passed. Could you send a future date that suits you? Nothing has been booked.",
    "", "Thanks,", "Sophie", "Safe Spark Electrical",
  ].join("\n"));
  assert.ok(!/free at the moment|morning|afternoon/.test(past.body), "no substitute times");
  assert.deepEqual(renderReply("date_needed", FACTS, DEFAULT_STYLE), { ok: false, missing: ["pastDate"] });

  const out = renderReply("out_of_area", { ...FACTS, areaPlace: "Penrith" }, DEFAULT_STYLE);
  assert.ok(out.ok && out.body.includes("Sorry, we don't service Penrith, so we can't quote or book work at that address."), out.ok ? out.body : "");
  assert.ok(out.ok && !/address where the work is|free at the moment|visit/.test(out.body), "no request for an address, no times");
  assert.deepEqual(renderReply("out_of_area", FACTS, DEFAULT_STYLE), { ok: false, missing: ["areaPlace"] });
});

// ---- 06: how the business appears in replies ------------------------------------------------------

test("the owner's own trading name, sender name and phone come first; the profile fills the rest", () => {
  const profile = { name: "Northside Workshop", phone: "(02) 9000 0000" };
  assert.deepEqual(effectiveIdentity(profile, NO_IDENTITY, SYDNEY), { businessName: "Northside Workshop", businessPhone: "(02) 9000 0000", senderName: "Northside Workshop" });
  const set = { tradingName: "Safe Spark Electrical", senderName: "Safe Spark", replyPhone: "1300 123 456", approvedAt: 1 };
  assert.deepEqual(effectiveIdentity(profile, set, SYDNEY), { businessName: "Safe Spark Electrical", businessPhone: "1300 123 456", senderName: "Safe Spark" });
  assert.equal(effectiveIdentity(profile, { ...NO_IDENTITY, tradingName: "Demo Volt Services" }, SYDNEY).senderName, "Demo Volt Services", "no sender name chosen: the trading name");
  assert.equal(effectiveIdentity({ name: null, phone: null }, NO_IDENTITY, SYDNEY).businessName, null, "nothing to show: the reply isn't sent");
});

test("a phone number that can't be a local number for an Australian business is never quoted", () => {
  assert.equal(plausiblePhone("+94 77 123 4567", "Australia/Sydney"), null);
  assert.equal(plausiblePhone("+61 2 9000 0000", "Australia/Sydney"), "+61 2 9000 0000");
  assert.equal(plausiblePhone("0412 345 678", "Australia/Melbourne"), "0412 345 678");
  assert.equal(plausiblePhone("1300 123 456", "Australia/Perth"), "1300 123 456");
  assert.equal(plausiblePhone("13 12 34", "Australia/Perth"), "13 12 34");
  assert.equal(plausiblePhone("+94 77 123 4567", "Asia/Colombo"), "+94 77 123 4567", "elsewhere, the profile's own number stands");
  assert.equal(plausiblePhone("", "Australia/Sydney"), null);
});

test("the owner's three lines are checked, and an empty line means the profile", () => {
  assert.deepEqual(tidyIdentity({ tradingName: "  Safe  Spark Electrical ", senderName: "", replyPhone: "(02) 9000 0001" }), { ok: true, identity: { tradingName: "Safe Spark Electrical", senderName: null, replyPhone: "(02) 9000 0001" } });
  assert.deepEqual(tidyIdentity({ tradingName: "x" }), { ok: false, field: "tradingName", error: "Use 2 to 80 letters or numbers for the trading name, with no links, email addresses or symbols." });
  assert.equal(tidyIdentity({ senderName: "Sophie <a@b.com>" }).ok, false, "no email addresses or symbols in a name");
  assert.equal(tidyIdentity({ tradingName: "https://example.com" }).ok, false);
  assert.equal(tidyIdentity({ replyPhone: "call me" }).ok, false);
  assert.equal(tidyIdentity({ replyPhone: "12" }).ok, false);
  assert.deepEqual(mapIdentity(undefined), NO_IDENTITY);
  assert.deepEqual(mapIdentity({ identity: { tradingName: "Safe Spark", senderName: "", replyPhone: "(02) 9000 0001", approvedAt: Timestamp.fromMillis(7) } }), { tradingName: "Safe Spark", senderName: null, replyPhone: "(02) 9000 0001", approvedAt: 7 });
});

// ---- 09: what must be in place before Sophie acts on her own (nothing is ticked by hand) ---------------------------

const NOTHING = { serviceAreaSet: false, hoursSet: false, nameSet: false, phoneSet: false };

test("with nothing in place, every item is open and Sophie's own switches wait", () => {
  const items = pilotChecklist(NOTHING);
  assert.deepEqual(items.map((item) => item.id), ["service_area", "trading_identity", "contact_number", "opening_hours", "services_solar", "inspection_fees", "photo_pricing", "supplied_fittings", "urgent_contact", "holiday_rules"]);
  assert.ok(items.every((item) => !item.done));
  assert.equal(pilotReady(items), false);
  assert.match(missingSentence(items), /^Before your assistant acts alone, set up: where you work; /);
  assert.ok(missingSentence(items).includes("what a site inspection costs"));
});

test("business details tick the first four; the answers tick when they are in published knowledge", () => {
  const items = pilotChecklist({ serviceAreaSet: true, hoursSet: true, nameSet: true, phoneSet: true, knowledge: { inspection_fees: true, holiday_rules: true } });
  const done = (id: string) => items.find((item) => item.id === id)!.done;
  assert.deepEqual(["service_area", "trading_identity", "contact_number", "opening_hours"].map(done), [true, true, true, true]);
  assert.deepEqual(["inspection_fees", "holiday_rules", "services_solar", "photo_pricing", "supplied_fittings", "urgent_contact"].map(done), [true, true, false, false, false, false]);
  assert.deepEqual(items.map((item) => item.how), [...Array(4).fill("derived"), ...Array(6).fill("knowledge")]);
  assert.equal(pilotReady(items), false, "no item can be ticked by hand: the missing ones have to be added to Knowledge");

  const all = pilotChecklist({ serviceAreaSet: true, hoursSet: true, nameSet: true, phoneSet: true, knowledge: Object.fromEntries(KNOWLEDGE_ITEMS.map((item) => [item, true])) });
  assert.equal(pilotReady(all), true);
  assert.equal(missingSentence(all), "");
});

test("the checklist is required unless a developer turns it off", () => {
  assert.equal(pilotChecklistRequired({}), true);
  assert.equal(pilotChecklistRequired({ AI_EMAIL_SKIP_PILOT_CHECKLIST: "false" }), true);
  assert.equal(pilotChecklistRequired({ AI_EMAIL_SKIP_PILOT_CHECKLIST: "true" }), false);
});

test("answers the owner has published are found there; what isn't published stays open", () => {
  const none = knowledgeCoverage([]);
  assert.ok(Object.values(none).every((found) => !found));

  const found = knowledgeCoverage([
    { title: "Inspection fees", kind: "faq", body: "A site inspection costs $99, taken off the job price if you go ahead." },
    { title: "Can I send photos?", kind: "faq", body: "Yes, send photos and we can often give a rough estimate from them." },
    { title: "Own fittings", kind: "policy", body: "You are welcome to supply your own light fittings, but we can't guarantee products we didn't supply." },
    { title: "Emergencies", kind: "faq", body: "For an urgent electrical emergency after hours, call us on 02 9000 0000." },
    { title: "Public holidays", kind: "faq", body: "We're normally closed on public holidays." },
    { title: "Service descriptions", kind: "service_descriptions", body: "## Downlights\nWe install LED downlights in homes and offices." },
  ]);
  assert.deepEqual(found, { services_solar: true, inspection_fees: true, photo_pricing: true, supplied_fittings: true, urgent_contact: true, holiday_rules: true });

  const partial = knowledgeCoverage([{ title: "About us", kind: "note", body: "Family run since 1998. Friendly team." }, { title: "Opening", kind: "faq", body: "We open at 8 am." }]);
  assert.ok(Object.values(partial).every((value) => !value));
});

// ---- An unclear date is asked about, not guessed ----------------------------------------------------------

test("a day and month that could be read two ways is asked about; clear dates are not", () => {
  assert.deepEqual(unclearDate(["03/04"]), { written: "03/04", readings: "3 April or 4 March" });
  assert.deepEqual(unclearDate(["Could someone come on 5/6 in the morning"]), { written: "5/6", readings: "5 June or 6 May" });
  assert.equal(unclearDate(["13/04"]), null, "13 can only be a day");
  assert.equal(unclearDate(["3/4/2027"]), null, "a year was written");
  assert.equal(unclearDate(["4/4"]), null, "the same either way");
  assert.equal(unclearDate(["9.05am"]), null, "a time, not a date");
  assert.equal(unclearDate(["Wednesday morning", "15 January 2027"]), null);
  assert.equal(unclearDate(undefined), null);
  const base = { sentAt: DEC_1, now: DEC_1, timeZone: SYDNEY, area: area() };
  assert.deepEqual(guardRequest({ ...base, suburb: "Ryde", preferredTimes: ["03/04"] }), { ok: false, reason: "date_unclear", written: "03/04", readings: "3 April or 4 March" });
  assert.deepEqual(guardRequest({ ...base, suburb: "Penrith", preferredTimes: ["03/04"] }), { ok: false, reason: "out_of_area", place: "Penrith" }, "the place still comes first");
});

test("the unclear-date reply asks which date, offers no times and books nothing", () => {
  const reply = renderReply("date_unclear", { ...FACTS, serviceName: "a power point repair", unclearDate: "03/04", unclearReadings: "3 April or 4 March" }, DEFAULT_STYLE);
  assert.ok(reply.ok);
  assert.ok(reply.body.includes("Could you confirm which date you mean by 03/04? It could be 3 April or 4 March. Nothing has been booked."), reply.body);
  assert.ok(!/free at the moment|morning|afternoon/.test(reply.body));
  assert.deepEqual(renderReply("date_unclear", FACTS, DEFAULT_STYLE), { ok: false, missing: ["unclearDate", "unclearReadings"] });
});

test("the enquiry reply doesn't ask for a suburb the customer already gave", () => {
  const asks = renderReply("enquiry_received", FACTS, DEFAULT_STYLE);
  assert.ok(asks.ok && asks.body.includes("what you need, and the suburb where the work is?"));
  const knows = renderReply("enquiry_received", { ...FACTS, suburb: "Ryde" }, DEFAULT_STYLE);
  assert.ok(knows.ok && knows.body.includes("what you need? ") && !knows.body.includes("the suburb"), knows.ok ? knows.body : "");
});

test("an email that says it is automatic ('do not reply') is never answered, even from an ordinary address", async () => {
  const { saysItIsAutomatic } = await import("../lib/ai/email/precheck");
  assert.equal(saysItIsAutomatic("This is an automated system-generated email. Please do not reply to this email address."), true);
  assert.equal(saysItIsAutomatic("This mailbox is not monitored."), true);
  assert.equal(saysItIsAutomatic("Hi, can you come and look at my intercom? Please reply when you can."), false);
});
