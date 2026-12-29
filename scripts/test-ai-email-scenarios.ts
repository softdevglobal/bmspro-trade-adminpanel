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
  AI_EMAIL_AUTO_REPLY_ENABLED: "true", AI_EMAIL_OFFER_TIMES_IN_REPLY: "true", AI_EMAIL_COMPLAINTS_ENABLED: "true", AI_EMAIL_GROUNDED_DRAFTS_ENABLED: "true", AI_EMAIL_GROUNDED_AUTO_SEND_ENABLED: "true", OPENAI_API_KEY: "key",
};
const PASS = "mx.google.com; dkim=pass header.i=@example.com; dmarc=pass header.from=example.com";

type Sent = ReplySend & { businessId: string };
type RequestMade = { businessId: string; customerName: string; phone: string; address: string; suburb: string; title: string };

/** One database shared by every business, like production; one mailbox per business. */
function world(knownCustomers: string[] = [], groundedDraft?: TriageDeps["groundedDraft"], full = false) {
  const { db, table } = fakeFirestore({ aiPackage: ["business-a", "business-b"] });
  const sent: Sent[] = [];
  const requests: RequestMade[] = [];
  const preferred: { requestId: string; date: string; timeRange: string }[] = [];
  const customers: { businessId: string; email: string; fullName: string; phone: string; sendInvite?: boolean }[] = [];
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
    ensureCustomer: async (input) => { customers.push({ businessId: input.businessId, email: input.email, fullName: input.fullName, phone: input.phone, sendInvite: input.sendInvite }); return { uid: `cust-${customers.length}`, created: true, welcomeEmailSent: input.sendInvite === true }; },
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
    preferRequestSlot: async (input) => { preferred.push({ requestId: input.requestId, date: input.date, timeRange: input.timeRange }); return { ok: true, code: "INS-REQ 1", previous: [] }; },
    restoreRequestSlots: async () => ({ ok: true }),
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

  return { db, table, sent, requests, customers, preferred, business, receive };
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

// ---- A brand-new customer emails about a job the business may not list (the solar thread) ---------------

const SOLAR = { businessId: "business-a", from: "srijith@example.com", name: "Srijith", thread: "t-solar" };

test("new customer: solar enquiry, dates, then suburb and phone: registered with an invite, and an inspection request is added", async () => {
  const w = world();
  w.business("business-a");
  const first = await w.receive({
    ...SOLAR, subject: "Solar system", text: "i want to install a solar system can you guys do that",
    read: { kind: "inspection_request", extracted: { customerName: "Srijith", service: "solar system installation" } },
  });
  assert.equal(first.code, "conversation:ask:phone,site", "she asks only for what is missing");
  assert.equal(w.requests.length, 0);

  const dates = await w.receive({
    ...SOLAR, subject: "Re: Solar system", text: "i want to book appointment next week is there any dates you can come",
    read: { kind: "customer_enquiry", asksAvailability: true, questions: ["any dates next week?"], extracted: {} },
  });
  assert.equal(dates.code, "conversation:availability");
  assert.equal(dates.actions, "actions:done", String(dates.triage.ruleReason));
  assert.match(w.sent[w.sent.length - 1].bodyText, /These times are free/);

  const details = await w.receive({
    ...SOLAR, subject: "Re: Solar system", text: "I'm at 12 Temple Road, Kundasale. My phone is 0771234567.",
    read: { kind: "customer_question", extracted: { address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(details.code, "conversation:request:inspection_request");
  assert.equal(details.actions, "actions:done", String(details.triage.ruleReason));
  assert.deepEqual(w.requests.map((request) => ({ ...request, phone: digits(request.phone) })), [
    { businessId: "business-a", customerName: "Srijith", phone: "0771234567", address: "12 Temple Road", suburb: "Kundasale", title: "solar system installation" },
  ]);
  assert.equal(w.customers.length, 1, "the customer is saved once");
  assert.equal(w.customers[0].email, "srijith@example.com");
  assert.equal(w.customers[0].sendInvite, true, "welcome and activation email go to a sender whose email passed authentication");
});

test("new customer asks the inspection price and for a quote: nothing is invented, no quote is made, the owner decides", async () => {
  const w = world();
  w.business("business-a");
  await w.receive({
    ...SOLAR, subject: "Solar system", text: "I'm at 12 Temple Road, Kundasale. Phone 0771234567. I need a solar system installed.",
    read: { kind: "inspection_request", extracted: { customerName: "Srijith", service: "solar system installation", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(w.requests.length, 1);
  const sentBefore = w.sent.length;
  const price = await w.receive({
    ...SOLAR, subject: "Re: Solar system", text: "How much does the site inspection cost, and can you send me a quote for the solar system?",
    read: { kind: "customer_question", questions: ["How much does the site inspection cost?", "Can you send me a quote?"], extracted: {} },
  });
  assert.equal(price.triage.status, "new", "left for the owner to price");
  assert.equal(w.sent.length, sentBefore, "no price or quote is emailed by Sophie");
  assert.equal(w.requests.length, 1, "asking for a price adds no second request");
  assert.doesNotMatch(w.sent.map((mail) => mail.bodyText).join(" "), /\$\s?\d/, "no dollar amount appears in anything she sent");
});

// ---- One name per customer: the first registered name stays, and is never asked for again ------------------

import { pickCustomerName } from "../lib/ai/email/details";

test("pickCustomerName: the name they gave, else the name their mail account shows; an address or phrase is never a name", () => {
  assert.equal(pickCustomerName("Kasun", "Srijith Workemail"), "Kasun");
  assert.equal(pickCustomerName("", "Srijith Workemail"), "Srijith Workemail");
  assert.equal(pickCustomerName("12 Temple Road", "Srijith"), "Srijith", "a street is not a name");
  assert.equal(pickCustomerName("", "jobs@example.com"), "", "an address is not a name");
  assert.equal(pickCustomerName("", ""), "");
});

test("no name in the first email: they are registered under their mail account's name, and a later name never renames them", async () => {
  const w = world();
  w.business("business-a");
  const solar = { ...SOLAR, name: "Srijith Workemail" };
  const first = await w.receive({
    ...solar, subject: "Solar system", text: "i want to install a solar system can you guys do that",
    read: { kind: "inspection_request", extracted: { service: "solar system installation" } },
  });
  assert.equal(first.code, "conversation:ask:phone,site", "the name is not asked for: the account's name is used");
  assert.match(w.sent[0].bodyText, /^Hi Srijith/);
  const second = await w.receive({
    ...solar, subject: "Re: Solar system", text: "12 Temple Road, Kundasale, 0771234567",
    read: { kind: "customer_question", extracted: { customerName: "Kasun", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(second.code, "conversation:request:inspection_request");
  assert.equal(second.actions, "actions:done", String(second.triage.ruleReason));
  assert.equal(w.requests[0].customerName, "Srijith Workemail");
  assert.equal(w.customers.length, 1);
  assert.equal(w.customers[0].fullName, "Srijith Workemail");
  assert.doesNotMatch(everything(w.sent.map((mail) => mail.bodyText)), /kasun/i, "no reply uses the later name");
});

test("a name given in the first email is the registered name: kept for the request, the record and every greeting, never asked again", async () => {
  const w = world();
  w.business("business-a");
  const solar = { ...SOLAR, name: "Srijith Workemail" };
  const first = await w.receive({
    ...solar, subject: "Solar system", text: "Hi, I'm Kasun. I want a solar system installed.",
    read: { kind: "inspection_request", extracted: { customerName: "Kasun", service: "solar system installation" } },
  });
  assert.equal(first.code, "conversation:ask:phone,site", "she asks for the phone and the address, not the name");
  assert.match(w.sent[0].bodyText, /^Hi Kasun/);
  const second = await w.receive({
    ...solar, subject: "Re: Solar system", text: "Kundasale, 12 Temple Road. Phone 0771234567. Regards, Sam",
    read: { kind: "customer_question", extracted: { customerName: "Sam", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(second.actions, "actions:done", String(second.triage.ruleReason));
  assert.equal(w.requests[0].customerName, "Kasun");
  assert.equal(w.customers[0].fullName, "Kasun");
  assert.equal(w.customers[0].sendInvite, true);
  assert.match(w.sent[1].bodyText, /^Hi Kasun/);
});

test("a saved customer's own record name is used and never asked for, whatever the email says", async () => {
  const w = world(["srijith@example.com"]);
  w.business("business-a");
  const first = await w.receive({
    ...SOLAR, name: "Srijith Workemail", subject: "Solar", text: "Hi it's Sam, I want a solar system at 12 Temple Road Kundasale, 0771234567",
    read: { kind: "inspection_request", extracted: { customerName: "Sam", service: "solar system installation", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(first.actions, "actions:done", String(first.triage.ruleReason));
  assert.equal(w.requests.length, 1);
});

// ---- What a conversation can create by itself: customer, inspection or job request. Never a quote or invoice ----

const kindsOf = (decision: Row | undefined) => ((decision?.actions ?? []) as { kind: string }[]).map((action) => action.kind);

test("conversation: a new customer's job request becomes a saved customer and a pending job request, with a reply and a notice", async () => {
  const w = world();
  w.business("business-a");
  const talk = { ...SOLAR, name: "Srijith Workemail", thread: "t-job" };
  const first = await w.receive({
    ...talk, subject: "Install solar", text: "Hi, I'm Kasun. Please install 10 solar panels on my roof.",
    read: { kind: "job_request", extracted: { customerName: "Kasun", service: "install 10 solar panels" } },
  });
  assert.equal(first.code, "conversation:ask:phone,site");
  assert.equal(w.requests.length, 0, "nothing is created until the details are in");
  const second = await w.receive({
    ...talk, subject: "Re: Install solar", text: "12 Temple Road, Kundasale. 0771234567",
    read: { kind: "customer_question", extracted: { address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(second.code, "conversation:request:job_request");
  assert.equal(second.actions, "actions:done", String(second.triage.ruleReason));
  assert.deepEqual(kindsOf(second.decision), ["save_customer", "create_job_request", "reply", "notify_owner"]);
  assert.equal(w.requests.length, 1);
  assert.equal(w.requests[0].title, "install 10 solar panels");
  assert.equal(w.customers.length, 1);
  assert.equal(w.customers[0].sendInvite, true, "welcome and activation email");
  assert.match(w.sent[1].bodyText, /^Hi Kasun/);
});

test("conversation: asking for a quotation or an invoice creates neither, and Sophie sends nothing for it", async () => {
  const w = world();
  w.business("business-a");
  const talk = { ...SOLAR, name: "Srijith Workemail", thread: "t-docs" };
  await w.receive({
    ...talk, subject: "Solar", text: "I'm Kasun at 12 Temple Road Kundasale, 0771234567. I need a solar system installed.",
    read: { kind: "inspection_request", extracted: { customerName: "Kasun", service: "solar system installation", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(w.requests.length, 1);
  const sentBefore = w.sent.length;
  for (const [text, questions] of [
    ["Please send me a quotation for the solar system.", ["Please send me a quotation"]],
    ["Can you create an invoice for the inspection and book the job?", ["Can you create an invoice", "book the job"]],
  ] as const) {
    const asked = await w.receive({ ...talk, subject: "Re: Solar", text, read: { kind: "customer_question", questions: [...questions], extracted: {} } });
    assert.equal(asked.triage.status, "new", "left for the owner");
    assert.ok(!kindsOf(asked.decision).some((kind) => ["create_job_request", "create_inspection", "add_bill_item", "resend_document"].includes(kind)));
  }
  assert.equal(w.requests.length, 1, "no extra request, quote or invoice appears");
  assert.equal(w.sent.length, sentBefore, "nothing is emailed for a quote or invoice request");
});

// ---- The customer picks one of the times Sophie offered ("the 10 December is good to me") ----------------

test("after the inspection request, the customer picks an offered date: it is noted on the request, nothing is booked, the owner confirms", async () => {
  const w = world();
  w.business("business-a");
  const talk = { ...SOLAR, name: "Srijith Workemail", thread: "t-pick" };
  await w.receive({
    ...talk, subject: "Solar", text: "I'm Kasun, 12 Temple Road Kundasale, 0771234567. Can someone come and look at a solar system first?",
    read: { kind: "inspection_request", extracted: { customerName: "Kasun", service: "solar system installation", address: "12 Temple Road", suburb: "Kundasale", phone: "0771234567" } },
  });
  assert.equal(w.requests.length, 1);
  const offered = ([...w.table("ai_email_triage").values()].find((row) => (row.offeredSlots as { slots?: unknown[] } | undefined)?.slots?.length)?.offeredSlots as { slots: { date: string }[] });
  assert.ok(offered, "the reply kept the times it offered");
  const [, month, day] = offered.slots[1].date.split("-").map(Number);
  const monthName = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month - 1];
  // The harness's fake createRequest writes no document, so add the pending request as production holds it.
  const [firstTriageId] = [...w.table("ai_email_triage").entries()].find(([, row]) => (row.offeredSlots as { slots?: unknown[] } | undefined)?.slots?.length) ?? [""];
  w.table("requests").set("req-1", { businessId: "business-a", status: "pending", sophieEmailTriageId: firstTriageId, createdAt: "2027-01-14T00:00:00Z", preferredSlots: offered.slots.slice(0, 1).map((slot) => ({ ...slot, timeRange: "morning" })) });
  const sentBefore = w.sent.length;

  const pick = await w.receive({
    ...talk, subject: "Re: Solar", text: `the ${day} ${monthName} good to me`,
    read: { kind: "customer_question", extracted: {} },
  });
  assert.equal(pick.code, "conversation:time_choice", String(pick.triage.ruleReason));
  assert.equal(pick.actions, "actions:done", JSON.stringify(pick.decision?.results));
  assert.equal(w.sent.length, sentBefore + 1);
  assert.match(w.sent[w.sent.length - 1].bodyText, /we've noted .* as the time that suits you\. We'll confirm it with you shortly\. Nothing is booked yet\./);
  assert.match(w.sent[w.sent.length - 1].bodyText, /^Hi Kasun/);
  assert.equal(w.requests.length, 1, "no second request");
  assert.deepEqual(w.preferred.map((item) => [item.requestId, item.date]), [["req-1", offered.slots[1].date]], "their pick goes first on the request; nothing is booked");
});

const KNOWLEDGE_TEXT = "We do not offer a standard Sunday service. Our usual working hours are from 09:00 to 12:00.";
const knowledge = (text: string): TriageDeps["groundedDraft"] => async () => ({ status: "ready", text, sources: [{ sourceId: "s1", title: "Hours" }], dropped: 0 });
const TIMES = "Friday 15 January, morning; Saturday 16 January, morning; Sunday 17 January, morning";
const ASK_DATES = { ...SOLAR, name: "Srijith Workemail", subject: "Dates", text: "i want to book appointment next week is there any dates you can come" };
const DATES_READ = { kind: "customer_enquiry" as const, asksAvailability: true, questions: ["any dates next week?"], extracted: {} };
const autoAnswers = (w: ReturnType<typeof world>) => w.table("ai_email_settings").set("business-a", { ...w.table("ai_email_settings").get("business-a")!, groundedAutoSend: true });

test("dates asked and the knowledge has something to say: the reply carries BOTH, and the times come from the calendar", async () => {
  const w = world([], knowledge(KNOWLEDGE_TEXT));
  w.business("business-a");
  autoAnswers(w);
  const asked = await w.receive({ ...ASK_DATES, read: DATES_READ });
  assert.equal((asked.decision?.results as Record<string, { status: string }>).reply.status, "done", "the answer was sent (not registering a stranger with no phone is expected)");
  const body = w.sent[0].bodyText;
  assert.match(body, /We do not offer a standard Sunday service/, "the knowledge answer is there");
  assert.ok(body.includes(`These times are free at the moment: ${TIMES}`), "the free times are the calendar's");
  assert.match(body, /^Hi Srijith/);
  const kept = asked.triage.offeredSlots as { slots: { date: string }[] } | undefined;
  assert.equal(kept?.slots.length, 3, "the offered times are kept, so a later pick of one can be matched");
});

test("dates asked and the knowledge has nothing: only the calendar's free times are sent", async () => {
  const w = world([], async () => ({ status: "none", reason: "no_knowledge" }));
  w.business("business-a");
  autoAnswers(w);
  const asked = await w.receive({ ...ASK_DATES, read: DATES_READ });
  assert.equal(asked.code, "conversation:availability");
  assert.ok(w.sent[0].bodyText.includes(`These times are free: ${TIMES}`));
  assert.doesNotMatch(w.sent[0].bodyText, /Sunday service|09:00/);
});

test("dates asked, the knowledge answers, and the calendar is full: the knowledge answer goes with no times invented", async () => {
  const w = world([], knowledge(KNOWLEDGE_TEXT), true);
  w.business("business-a");
  autoAnswers(w);
  await w.receive({ ...ASK_DATES, read: DATES_READ });
  const body = w.sent[0]?.bodyText ?? "";
  assert.doesNotMatch(body, /These times are free/, "no free times, so none are listed");
});

test("dates plus another question: knowledge answers the question and the calendar gives the times", async () => {
  const w = world([], knowledge("Our usual working hours are from 09:00 to 12:00."));
  w.business("business-a");
  autoAnswers(w);
  await w.receive({ ...ASK_DATES, read: { ...DATES_READ, questions: ["any dates next week?", "what are your hours?"] } });
  const body = w.sent[0].bodyText;
  assert.match(body, /usual working hours are from 09:00 to 12:00/);
  assert.ok(body.includes(`These times are free at the moment: ${TIMES}`));
});

test("no dates asked: a knowledge answer never gets times added", async () => {
  const w = world([], knowledge("Our usual working hours are from 09:00 to 12:00."));
  w.business("business-a");
  autoAnswers(w);
  await w.receive({ ...ASK_DATES, text: "What are your hours?", read: { kind: "customer_enquiry", questions: ["what are your hours?"], extracted: {} } });
  assert.doesNotMatch(w.sent[0].bodyText, /These times are free/);
});
