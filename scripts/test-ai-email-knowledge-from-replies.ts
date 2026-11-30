import assert from "node:assert/strict";
import test from "node:test";

import { answerFromReply, knowledgeFromReplyId, learnKnowledgeFromReply, questionTitle } from "../lib/ai/email/knowledge-from-replies";
import { fakeFirestore, type Row } from "./fake-firestore";

// docs/sophie-email-learning-and-auto-reply.md §7.3 (as built 30 November 2026): the owner's own answer
// to a question Sophie couldn't answer becomes a knowledge draft for the next email.

const BIZ = "business-a";
const OUTBOX = "out-1";
const MESSAGE = "conn-a_m1";
const TRIAGE = "a".repeat(40);
const REPLY = [
  "Hi Sam,",
  "",
  "Yes, we install solar panels for homes in Ryde and Epping. A site visit comes first so we can check the roof.",
  "Call me on 0412 345 678 if you like.",
  "",
  "Cheers,",
  "Dan",
  "",
  "On Mon, 30 Nov 2026 at 10:00, Sam Carter <sam@newlead.example> wrote:",
  "> Do you install solar panels?",
].join("\n");

function setup(overrides: { outbox?: Row; triage?: Row; decision?: Row | null; message?: Row } = {}) {
  const { db, table } = fakeFirestore();
  table("email_outbox").set(OUTBOX, {
    businessId: BIZ, connectionId: "conn-a", kind: "message", intent: "reply", origin: "owner",
    payloadSnapshot: { bodyText: REPLY, thread: { replyToProviderMessageId: "m1" } }, ...overrides.outbox,
  });
  table("email_messages").set(MESSAGE, { businessId: BIZ, fromName: "Sam Carter", fromAddress: "sam@newlead.example", ...overrides.message });
  table("ai_email_triage").set(TRIAGE, {
    businessId: BIZ, messageId: MESSAGE, precheck: "none", codeFlags: [],
    result: { kind: "customer_enquiry", summary: "Sam Carter asks whether the business installs solar panels.", flags: [] },
    groundedDraft: { status: "none", reason: "no_knowledge" }, ...overrides.triage,
  });
  if (overrides.decision !== null) table("ai_email_decisions").set(TRIAGE, { businessId: BIZ, confirmedKind: "customer_enquiry", ...overrides.decision });
  const indexed: string[] = [];
  const run = () => learnKnowledgeFromReply(db, BIZ, OUTBOX, async (id) => { indexed.push(id); });
  return { db, table, indexed, run };
}

test("the owner's own answer becomes a knowledge draft titled with the question, and is indexed", async () => {
  const s = setup();
  assert.equal(await s.run(), "draft_added");
  const draft = s.table("ai_knowledge_sources").get(knowledgeFromReplyId(BIZ, OUTBOX))!;
  assert.equal(draft.status, "draft", "never published by itself");
  assert.equal(draft.kind, "faq");
  assert.equal(draft.source, "email_owner_reply");
  assert.equal(draft.title, "Asks whether the business installs solar panels.");
  assert.ok(String(draft.body).startsWith("Yes, we install solar panels for homes in Ryde and Epping."), String(draft.body));
  assert.ok(!/0412|Sam|Cheers|Dan|wrote:|>/.test(String(draft.body)), `no phone, name, sign-off or quoted email: ${draft.body}`);
  assert.deepEqual(s.indexed, [knowledgeFromReplyId(BIZ, OUTBOX)]);
  assert.equal(s.table("email_outbox").get(OUTBOX)?.knowledgeLearned, true);
  assert.equal(await s.run(), "already_learned", "the same reply is learnt once");
  assert.equal(s.table("ai_knowledge_sources").size, 1);
});

test("only a general question Sophie couldn't answer, from the owner's own reply", async () => {
  const cases: [Parameters<typeof setup>[0], string][] = [
    [{ outbox: { origin: "agent" } }, "not_owner_reply"],
    [{ outbox: { intent: "new" } }, "not_owner_reply"],
    [{ decision: { confirmedKind: "job_request" } }, "not_a_question"],
    [{ decision: null, triage: { result: { kind: "complaint", summary: "Unhappy", flags: [] } } }, "not_a_question"],
    [{ triage: { groundedDraft: { status: "ready", text: "x" } } }, "already_answered"],
    [{ triage: { codeFlags: ["asks_to_change_rules"] } }, "flagged"],
    [{ triage: { precheck: "private" } }, "private"],
    [{ outbox: { businessId: "business-b" } }, "outbox_missing"],
    [{ message: { businessId: "business-b" } }, "no_original"],
  ];
  for (const [overrides, expected] of cases) {
    const s = setup(overrides);
    assert.equal(await s.run(), expected, JSON.stringify(overrides));
    assert.equal(s.table("ai_knowledge_sources").size, 0);
  }
});

test("a reply with no real answer in it adds nothing", async () => {
  const s = setup({ outbox: { payloadSnapshot: { bodyText: "Hi Sam,\n\nThanks!\n\nCheers,\nDan", thread: { replyToProviderMessageId: "m1" } } } });
  assert.equal(await s.run(), "nothing_to_learn");
  assert.equal(s.table("ai_knowledge_sources").size, 0);
});

test("answer and title clean-up", () => {
  assert.equal(answerFromReply("Hi there,\n\nWe don't service Penrith, sorry, only the north-west.\n\nRegards,\nDan", null), "We don't service Penrith, sorry, only the north-west.");
  assert.equal(answerFromReply("Hi Priya,\nok", "Priya Shah"), null, "too short");
  assert.equal(answerFromReply("x".repeat(2000), null), null, "too long");
  assert.ok(!answerFromReply("Priya, yes we do weekend call-outs for emergencies only.", "Priya Shah")!.includes("Priya"));
  assert.equal(questionTitle("Priya Shah asks about weekend call-outs.", "Priya Shah"), "Asks about weekend call-outs.");
  assert.equal(questionTitle("Hi", null), null);
});
