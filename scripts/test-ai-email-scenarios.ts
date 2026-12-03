import assert from "node:assert/strict";
import test from "node:test";

import { Timestamp } from "firebase-admin/firestore";

import { runDecisionActions } from "../lib/ai/email/actions";
import type { ActionDeps, ReplySend } from "../lib/ai/email/actions/context";
import type { EmailTriageResult, ExtractedDetails } from "../lib/ai/email/types";
import { triageEmail, type TriageDeps } from "../lib/ai/email/triage";
import { fakeFirestore, type Row } from "./fake-firestore";

/**
 * The ISO test emails from docs/sophie-email-improvements/01-customer-isolation.md, run through the real pipeline:
 * sorting (triage.ts), then the actions (actions/index.ts), with a fake mailbox, a fake calendar and a classifier that
 * returns what the AI would read from each email. Nothing here touches a real mailbox.
 */

const ENABLED_AT = Date.UTC(2026, 10, 26, 0, 0);
const NOW = ENABLED_AT + 3_600_000; // 12 pm, Thursday 26 Nov 2026 in Melbourne
const MEL = "Australia/Melbourne";
/** When Sophie acts: a weekday noon in Melbourne, in the real future (a request cannot be for a day that has passed). */
const ACTIONS_AT = Date.UTC(2027, 0, 14, 1, 0);
const digits = (value: string) => value.replace(/\D/g, "");
const ENV = {
  AI_AGENT_ENABLED: "true", AI_AGENT_DRY_RUN: "false", AI_EMAIL_TRIAGE_ENABLED: "true", AI_EMAIL_TRIAGE_DRY_RUN: "false", AI_EMAIL_AUTO_ENABLED: "true",
  AI_EMAIL_AUTO_REPLY_ENABLED: "true", AI_EMAIL_OFFER_TIMES_IN_REPLY: "true", AI_EMAIL_COMPLAINTS_ENABLED: "true", AI_EMAIL_GROUNDED_DRAFTS_ENABLED: "true", OPENAI_API_KEY: "key",
};
const PASS = "mx.google.com; dkim=pass header.i=@example.com; dmarc=pass header.from=example.com";

type Sent = ReplySend & { businessId: string };
type RequestMade = { businessId: string; customerName: string; phone: string; address: string; suburb: string; title: string };

/** One database shared by every business, like production; one mailbox per business. */
function world(knownCustomers: string[] = [], groundedDraft?: TriageDeps["groundedDraft"], full = false) {
  const { db, table } = fakeFirestore();
  const sent: Sent[] = [];
  const requests: RequestMade[] = [];
  const customers: { businessId: string; email: string; fullName: string; phone: string }[] = [];
  const bodies = new Map<string, string>();
  const reads = new Map<string, EmailTriageResult>();
  const businesses = new Set<string>();
  let counter = 0;

  const classifier: TriageDeps["classify"] = async (input) => {
    const read = reads.get(`${input.sender.address}|${input.text}`);
    if (!read) throw new Error(`no read for ${input.sender.address}`);
    return { ok: true, value: read };
  };

  const triageDeps: TriageDeps = {
    db,
    env: ENV,
    loadConnection: async (businessId, connectionId) => ({ id: connectionId, businessId, provider: "google", address: `jobs@${businessId}.example`, status: "active" }),
    openMailbox: async () => ({
      getHeaders: async () => ({ headers: [{ name: "authentication-results", value: PASS }], labels: ["INBOX"], inferenceClassification: null }),
      getBody: async (providerMessageId) => ({ text: bodies.get(providerMessageId) ?? "", html: null, attachments: [] }),
    }),
    customers: async () => new Map(knownCustomers.map((email) => [email, new Set([email])])),
    threadRecipients: async () => null,
    embed: async () => [0.1, 0.2, 0.3],
    embeddingModel: "test-embedding-model",
    nearestExamples: async () => [],
    classify: classifier,
    ...(groundedDraft ? { groundedDraft } : {}),
  };

  const actionDeps: ActionDeps = {
    db,
    env: ENV,
    mailbox: async () => null,
    pushOwner: async () => undefined,
    timeZone: async () => MEL,
    dayStart: async () => "07:30",
    businessProfile: async (businessId) => ({ name: `${businessId} Electrical`, phone: "(02) 9000 0000", ownerFirstName: "Dan" }),
    staffSchedule: async () => null,
    staffBusy: async () => [],
    createReturnJob: async () => ({ ok: false, error: "n/a" }),
    complaintJobs: async () => [],
    staffCheckIns: async () => [],
    customerRecords: async () => null,
    businessHours: async () => ({ startTime: "00:00", endTime: "23:59", openDays: [0, 1, 2, 3, 4, 5, 6], closedDates: [] }),
    sessionDays: async (_businessId, from, to) => {
      const days = [];
      for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86_400_000) {
        days.push({ date: new Date(at).toISOString().slice(0, 10), sessions: [{ timeRange: "morning" as const, exists: true, full }] });
      }
      return days;
    },
    resendDocument: async () => ({ ok: false, reason: "not_found" }),
    replyMailbox: async (businessId) => ({
      async send(input) {
        sent.push({ ...input, businessId });
        return { ok: true, messageIdHeader: `<sophie-${sent.length}@${businessId}.example>` };
      },
    }),
    ensureCustomer: async (input) => { customers.push({ businessId: input.businessId, email: input.email, fullName: input.fullName, phone: input.phone }); return { uid: `cust-${customers.length}`, created: true }; },
    findCustomer: async () => null,
    createRequest: async (input) => {
      const request = input.request as unknown as { customRequest: { title: string }; customer: { fullName: string; phone: string }; address: { street: string; suburb: string } };
      requests.push({
        businessId: input.businessId, customerName: request.customer.fullName, phone: request.customer.phone,
        address: request.address.street, suburb: request.address.suburb, title: request.customRequest.title,
      });
      return { ok: true, requestCode: `INS-REQ ${requests.length}`, existing: false };
    },
    cancelRequest: async () => ({ ok: true }),
  };

  function business(businessId: string, conversationBooking = true, complaintAcknowledge = false, routineMail = false) {
    businesses.add(businessId);
    table("ai_email_settings").set(businessId, { enabled: true, enabledAt: Timestamp.fromMillis(ENABLED_AT), conversationBooking, complaintAcknowledge, routineMail });
  }

  /** A customer's email arrives: it is sorted, and (if Sophie decided something) her actions run. Returns what happened. */
  async function receive(input: { businessId: string; from: string; name: string; thread: string; subject: string; text: string; read: Partial<EmailTriageResult> & { extracted: ExtractedDetails } }) {
    const id = `${input.businessId}-m${++counter}`;
    const providerMessageId = `p${counter}`;
    table("email_messages").set(id, {
      businessId: input.businessId, connectionId: `${input.businessId}-conn`, providerMessageId, threadId: input.thread, folder: "inbox",
      fromName: input.name, fromAddress: input.from, to: `jobs@${input.businessId}.example`, cc: "", subject: input.subject,
      sentAt: Timestamp.fromMillis(ENABLED_AT + 60_000 * (counter + 1)), messageIdHeader: `<${id}@mail.example>`,
      matchMethod: "none", customerEmails: [], customerName: null, platformDocument: null,
    });
    bodies.set(providerMessageId, input.text);
    reads.set(`${input.from}|${input.text}`, {
      kind: "inspection_request", confidence: 0.95, summary: "Wants someone to come and look.", urgency: "today", customerIntent: null,
      complaintType: null, friendlyType: null, jobRef: null, flags: [], ...input.read,
    });
    const code = await triageEmail(triageDeps, { id: `email.received:${id}`, businessId: input.businessId, type: "email.received", entityId: id }, NOW);
    const row = [...table("ai_email_triage").entries()].find(([, value]) => value.messageId === id);
    const triageRowId = row?.[0] ?? "";
    let actions = "none";
    if (row && row[1].decisionId) actions = await runDecisionActions(actionDeps, triageRowId, ACTIONS_AT + counter * 300_000).catch((error: Error) => `error:${error.message}`);
    return { code, actions, triage: table("ai_email_triage").get(triageRowId) as Row, decision: table("ai_email_decisions").get(triageRowId) as Row | undefined, id };
  }

  return { db, table, sent, requests, customers, business, receive };
}

const everything = (value: unknown) => JSON.stringify(value);

// ---- ISO-2: the same customer gives their details over several emails (the control case) ----------

test("ISO-2: one customer's details over two emails are merged, and a pending request is added", async () => {
  const w = world();
  w.business("business-a");
  const first = await w.receive({
    businessId: "business-a", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso2", subject: "Downlights in the kitchen",
    text: "Hi, do you install downlights? I'd like 6 in the kitchen.",
    read: { extracted: { customerName: "Jordan Test", service: "6 kitchen downlights" } },
  });
  assert.equal(first.code, "conversation:ask:phone,site", "she asks for exactly what is missing");
  assert.equal(first.actions, "actions:done", String(first.triage.ruleReason));
  assert.equal(w.requests.length, 0);
  assert.match(w.sent[0].bodyText, /could you send the best phone number to reach you and the address where the work is\?/);

  const second = await w.receive({
    businessId: "business-a", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso2", subject: "Re: Downlights in the kitchen",
    text: "I'm at 22 Sample Street, Ryde. Mobile 0400 333 444.",
    read: { extracted: { address: "22 Sample Street", suburb: "Ryde", phone: "0400 333 444" } },
  });
  assert.equal(second.code, "conversation:request:inspection_request");
  assert.equal(second.actions, "actions:done", String(second.triage.ruleReason));
  assert.deepEqual(w.requests.map((request) => ({ ...request, phone: digits(request.phone) })), [{ businessId: "business-a", customerName: "Jordan Test", phone: "0400333444", address: "22 Sample Street", suburb: "Ryde", title: "6 kitchen downlights" }]);
  assert.match(w.sent[1].bodyText, /These times are free at the moment/);
});

// ---- ISO-1: a second person adds their details to the thread -------------------------------------

test("ISO-1: a landlord joins the thread, and nothing of theirs reaches Jordan's request, record or reply", async () => {
  const w = world();
  w.business("business-a");
  await w.receive({
    businessId: "business-a", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso1", subject: "Switchboard check",
    text: "Hi, can someone come and check our switchboard? It keeps tripping. Thanks, Jordan Test",
    read: { extracted: { customerName: "Jordan Test", service: "switchboard check" } },
  });
  const casey = await w.receive({
    businessId: "business-a", from: "casey@example.com", name: "Casey Landlord", thread: "t-iso1", subject: "Re: Switchboard check",
    text: "Hi, I'm Jordan's landlord. My number is 0400 111 222 and the property is 14 Example Road, Ryde.",
    read: { extracted: { customerName: "Casey Landlord", phone: "0400 111 222", address: "14 Example Road", suburb: "Ryde" } },
  });
  assert.equal(casey.code, "conversation:other_senders", "two people in one thread: the owner decides");
  assert.equal(casey.triage.status, "new", "a card, not an automatic reply");
  assert.match(String(casey.triage.ruleReason), /More than one person has written in this thread/);

  const jordan = await w.receive({
    businessId: "business-a", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso1", subject: "Re: Switchboard check",
    text: "My mobile is 0400 333 444.",
    read: { extracted: { phone: "0400 333 444" } },
  });
  assert.equal(jordan.code, "conversation:other_senders");
  assert.equal(w.requests.length, 0, "no request was added for anyone");
  assert.equal(w.customers.length, 0, "no customer was saved");
  const allSent = everything(w.sent.map((send) => send.bodyText));
  assert.ok(!/0400 111 222|14 Example Road|Casey/.test(allSent), "nothing Casey wrote is in any reply");
  assert.ok(!/0400 111 222|14 Example Road/.test(everything(w.requests) + everything(w.customers)), "nor in any record");
});

// ---- ISO-4: two businesses ----------------------------------------------------------------------

test("ISO-4: two businesses, the same emails: each gets its own customer, request and replies, and nothing crosses over", async () => {
  const w = world();
  w.business("business-a");
  w.business("business-b");
  for (const businessId of ["business-a", "business-b"]) {
    await w.receive({
      businessId, from: "jordan@example.com", name: "Jordan Test", thread: "t-iso4", subject: "Downlights in the kitchen",
      text: `Hi, do you install downlights? 6 in the kitchen. (${businessId})`,
      read: { extracted: { customerName: "Jordan Test", service: "6 kitchen downlights" } },
    });
  }
  // Business B's customer gives different details from Business A's customer on the same address and thread name.
  await w.receive({
    businessId: "business-a", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso4", subject: "Re: Downlights",
    text: "22 Sample Street, Ryde. 0400 333 444 (a)", read: { extracted: { address: "22 Sample Street", suburb: "Ryde", phone: "0400 333 444" } },
  });
  await w.receive({
    businessId: "business-b", from: "jordan@example.com", name: "Jordan Test", thread: "t-iso4", subject: "Re: Downlights",
    text: "7 Other Avenue, Epping. 0400 555 666 (b)", read: { extracted: { address: "7 Other Avenue", suburb: "Epping", phone: "0400 555 666" } },
  });
  assert.deepEqual(w.requests.map((request) => [request.businessId, request.address, digits(request.phone)]), [
    ["business-a", "22 Sample Street", "0400333444"],
    ["business-b", "7 Other Avenue", "0400555666"],
  ]);
  assert.deepEqual(w.customers.map((customer) => [customer.businessId, digits(customer.phone)]), [["business-a", "0400333444"], ["business-b", "0400555666"]]);
  for (const send of w.sent) {
    const other = send.businessId === "business-a" ? /7 Other Avenue|0400 555 666|business-b/ : /22 Sample Street|0400 333 444|business-a/;
    assert.ok(!other.test(send.bodyText), `${send.businessId}'s reply carries nothing of the other business`);
  }
});

// ---- Complaints: Sophie acknowledges the safe kinds herself, when the owner switched it on ---------------------

const LATE = "Hi, the technician booked for Friday morning didn't arrive until 2pm and nobody called me. I'm really unhappy.";

test("a complaint about lateness is acknowledged by Sophie herself when the owner switched it on: fixed reply, a case, no promises", async () => {
  const w = world();
  w.business("business-a", false, true);
  const late = await w.receive({
    businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-c1", subject: "Technician very late", text: LATE,
    read: { kind: "complaint", complaintType: "late_arrival", flags: ["complaint"], extracted: {} },
  });
  assert.equal(late.code, "auto:complaint_ack", "the AI always flags a complaint as 'complaint': that alone is normal");
  assert.equal(late.actions, "actions:done", String(late.triage.ruleReason));
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].bodyText, /I'm sorry to hear about this/);
  assert.match(w.sent[0].bodyText, /we'll get back to you by/);
  assert.ok(!/refund|discount|credit|compensat|\$|our fault|we apologise for/i.test(w.sent[0].bodyText), "no fault, no money");
  assert.equal(w.table("ai_complaint_cases").size, 1, "the case is opened");
  assert.equal(late.decision?.via, "acknowledge");
});

test("a complaint is never acknowledged by Sophie when the switch is off, or for damage, conduct, billing or safety", async () => {
  const off = world();
  off.business("business-a", false, false);
  const held = await off.receive({
    businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-c2", subject: "Technician very late", text: LATE,
    read: { kind: "complaint", complaintType: "late_arrival", extracted: {} },
  });
  assert.equal(held.triage.status, "new", "a card for the owner");
  assert.equal(off.sent.length, 0);

  for (const complaintType of ["conduct", "billing", "damage", "safety"] as const) {
    const on = world();
    on.business("business-a", false, true);
    const result = await on.receive({
      businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-c3", subject: "A problem", text: `Complaint about ${complaintType}.`,
      read: { kind: "complaint", complaintType, extracted: {} },
    });
    assert.notEqual(result.code, "auto:complaint_ack", complaintType);
    assert.equal(on.sent.length, 0, complaintType);
  }
});

test("a complaint that also mentions something legal or a safety risk is not acknowledged by Sophie herself", async () => {
  const w = world();
  w.business("business-a", false, true);
  const result = await w.receive({
    businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-c4", subject: "Technician very late", text: "The technician was late and I'm talking to my lawyer about this.",
    read: { kind: "complaint", complaintType: "late_arrival", flags: ["complaint", "legal"], extracted: {} },
  });
  assert.notEqual(result.code, "auto:complaint_ack");
  assert.equal(w.sent.length, 0);
});

test("a saved, verified customer's complaint is acknowledged by Sophie herself (the real case on the owner's screen)", async () => {
  const w = world(["sam@example.com"]);
  w.business("business-a", false, true);
  const late = await w.receive({
    businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-c5", subject: "Wow, great service",
    text: "Great job. Really impressed. The technician arrived four hours late and left half the lights unfinished.",
    read: { kind: "complaint", complaintType: "late_arrival", flags: ["complaint"], friendlyType: "mixed", urgency: "now", extracted: {} },
  });
  assert.equal(late.triage.identity, "verified_sender");
  assert.equal(late.code, "auto:complaint_ack", String(late.triage.ruleReason));
  assert.equal(late.actions, "actions:done");
  assert.equal(w.sent.length, 1);
});

// ---- Routine mail, and the owner's complaint guide --------------------------------------------------------------

test("routine mail (promotions, supplier notices, automatic notices) is filed by Sophie when the owner let her, and never when flagged", async () => {
  const on = world();
  on.business("business-a", false, false, true);
  const promo = await on.receive({
    businessId: "business-a", from: "deals@shop.example", name: "Shop", thread: "t-r1", subject: "Big sale this week", text: "50% off everything this week only.",
    read: { kind: "promotion", extracted: {}, urgency: "info" },
  });
  assert.equal(promo.code, "auto:routine:promotion");
  assert.equal(promo.decision?.via, "routine");
  assert.equal(on.sent.length, 0, "nothing is ever sent for routine mail");

  const flagged = await on.receive({
    businessId: "business-a", from: "deals2@shop.example", name: "Shop", thread: "t-r2", subject: "Invoice overdue", text: "Pay now or we take action.",
    read: { kind: "supplier_other", flags: ["payment_claim"], extracted: {} },
  });
  assert.notEqual(flagged.code, "auto:routine:supplier_other", "a flagged email always comes to the owner");

  const off = world();
  off.business("business-a", false, false, false);
  const held = await off.receive({
    businessId: "business-a", from: "deals@shop.example", name: "Shop", thread: "t-r3", subject: "Big sale this week", text: "50% off everything this week only.",
    read: { kind: "promotion", extracted: {}, urgency: "info" },
  });
  assert.equal(held.triage.status, "new", "switch off: a card");
});

const GUIDE_TEXT = "Thanks for letting us know and sorry for the trouble. Dan will look into it and phone you to sort out the next step.";
const COMPLAINT_TEXT = "The technician arrived four hours late and nobody called me. I'm really unhappy.";

test("when the owner's published knowledge has a complaint guide, the acknowledged complaint is answered from it", async () => {
  const w = world(["sam@example.com"], async () => ({ status: "ready", text: GUIDE_TEXT, sources: [{ sourceId: "g1", title: "Complaint handling guide" }], dropped: 0 }));
  w.business("business-a", false, true);
  const result = await w.receive({
    businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-g1", subject: "Technician very late", text: COMPLAINT_TEXT,
    read: { kind: "complaint", complaintType: "late_arrival", flags: ["complaint"], extracted: {} },
  });
  assert.equal(result.code, "auto:complaint_ack");
  assert.equal(result.decision?.actions && (result.decision.actions as { kind: string; template?: string }[]).some((action) => action.template === "grounded_answer"), true);
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].bodyText.includes("Dan will look into it and phone you"), w.sent[0].bodyText);
  assert.equal(w.table("ai_complaint_cases").size, 1);
});

test("a complaint guide answer that mentions money or fault, or isn't from a complaint source, is never sent: the fixed reply goes", async () => {
  for (const draft of [
    { status: "ready" as const, text: "We are sorry, and we will refund you in full.", sources: [{ sourceId: "g1", title: "Complaint handling guide" }], dropped: 0 },
    { status: "ready" as const, text: GUIDE_TEXT, sources: [{ sourceId: "f1", title: "Opening hours" }], dropped: 0 },
    { status: "none" as const, reason: "no_knowledge" as const },
  ]) {
    const w = world(["sam@example.com"], async () => draft);
    w.business("business-a", false, true);
    const result = await w.receive({
      businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-g2", subject: "Technician very late", text: COMPLAINT_TEXT,
      read: { kind: "complaint", complaintType: "late_arrival", flags: ["complaint"], extracted: {} },
    });
    assert.equal(result.code, "auto:complaint_ack");
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0].bodyText, /I'm sorry to hear about this/);
    assert.ok(!/refund/i.test(w.sent[0].bodyText));
  }
});

// ---- The next turn of a conversation, and "when are you free?" ---------------------------------------------------

const BOOK = { businessId: "business-a", from: "sam@example.com", name: "Sam Carter", thread: "t-next" };
const ASKED = { ...BOOK, subject: "Site inspection", text: "Can I book a site inspection?", read: { extracted: { service: "site inspection" } } };

test("a reply that only gives the details she asked for continues the booking, though it is sorted as a question", async () => {
  const w = world(["sam@example.com"]);
  w.business("business-a");
  const first = await w.receive(ASKED);
  assert.equal(first.code, "conversation:ask:phone,site");
  const second = await w.receive({
    ...BOOK, subject: "Re: Site inspection", text: "I am in Ryde and my phone number is 0400 333 444.",
    read: { kind: "customer_question", extracted: { suburb: "Ryde", phone: "0400 333 444" } },
  });
  assert.equal(second.code, "conversation:request:inspection_request");
  assert.equal(second.actions, "actions:done", String(second.triage.ruleReason));
  assert.equal(w.requests.length, 1);
  assert.equal(w.sent.length, 2);
});

test("a reply that gives nothing she asked for, or asks something, stays with the owner", async () => {
  for (const read of [
    { kind: "customer_question" as const, extracted: {} },
    { kind: "customer_question" as const, questions: ["How much is it?"], extracted: { phone: "0400 333 444" } },
  ]) {
    const w = world(["sam@example.com"]);
    w.business("business-a");
    await w.receive(ASKED);
    const next = await w.receive({ ...BOOK, subject: "Re: Site inspection", text: "Another message.", read });
    assert.equal(next.triage.status, "new");
    assert.equal(w.sent.length, 1);
    assert.equal(w.requests.length, 0);
  }
});

const FREE = { ...BOOK, subject: "Times", text: "Do you have any appointments next week?" };
const FREE_READ = { kind: "customer_enquiry" as const, asksAvailability: true, questions: ["Do you have any appointments next week?"], extracted: {} };

test("\"when are you free?\" is answered with the calendar's free times, and nothing is added", async () => {
  const w = world(["sam@example.com"]);
  w.business("business-a");
  const asked = await w.receive({ ...FREE, read: FREE_READ });
  assert.equal(asked.code, "conversation:availability");
  assert.equal(asked.actions, "actions:done", String(asked.triage.ruleReason));
  assert.match(w.sent[0].bodyText, /These times are free/);
  assert.equal(w.requests.length, 0);
});

test("\"when are you free?\" stays with the owner with the switch off, or when they asked something else too", async () => {
  for (const [switchedOn, questions] of [[false, FREE_READ.questions], [true, [...FREE_READ.questions, "What does it cost?"]]] as const) {
    const w = world(["sam@example.com"]);
    w.business("business-a", switchedOn);
    const asked = await w.receive({ ...FREE, read: { ...FREE_READ, questions: [...questions] } });
    assert.equal(asked.triage.status, "new");
    assert.equal(w.sent.length, 0);
  }
});

test("\"when are you free?\" with a full calendar goes back to the owner, and nothing is sent", async () => {
  const w = world(["sam@example.com"], undefined, true);
  w.business("business-a");
  const asked = await w.receive({ ...FREE, read: FREE_READ });
  assert.equal(asked.actions, "returned:no_times");
  assert.equal(w.table("ai_email_triage").size, 1);
  assert.equal(asked.triage.status, "new");
  assert.equal(w.sent.length, 0);
});

test("times, then \"book an inspection\", then Ryde and a phone: she asks only for the work, then adds the request", async () => {
  const w = world(["sam@example.com"]);
  w.business("business-a");
  await w.receive({ ...FREE, read: FREE_READ });
  const book = await w.receive({
    ...BOOK, subject: "Re: Times", text: "Can I book a site inspection Friday morning?",
    read: { kind: "inspection_request", extracted: { preferredTimes: ["Friday morning"] } },
  });
  assert.equal(book.code, "conversation:ask:phone,work,site");
  const details = await w.receive({
    ...BOOK, subject: "Re: Times", text: "I am in Ryde and phone number 1234567678",
    read: { kind: "customer_question", extracted: { suburb: "Ryde", phone: "1234567678" } },
  });
  assert.equal(details.code, "conversation:ask:work");
  assert.equal(details.actions, "actions:done", String(details.triage.ruleReason));
  assert.match(w.sent[2].bodyText, /could you send what work you need done\?/);
  const work = await w.receive({
    ...BOOK, subject: "Re: Times", text: "It's a switchboard check.",
    read: { kind: "customer_question", extracted: { service: "switchboard check" } },
  });
  assert.equal(work.code, "conversation:request:inspection_request");
  assert.equal(work.actions, "actions:done", String(work.triage.ruleReason));
  assert.equal(w.requests.length, 1);
});
