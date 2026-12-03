import assert from "node:assert/strict";
import test from "node:test";

import { Timestamp } from "firebase-admin/firestore";

import type { ActionDeps } from "../lib/ai/email/actions/context";
import { complaintButtonAllowed } from "../lib/ai/email/complaints/buttons";
import { moveCase, openComplaintCase, type CaseStatus } from "../lib/ai/email/complaints/cases";
import {
  confirmComplaintAction, emailQuickAction, getEmailComplaint, prepareComplaintAction, prepareEmailUndo, withoutContacts,
  type SophieDeps,
} from "../lib/ai/mcp/tools/owner-sophie-email.tools";
import { prepareEmailAnswer } from "../lib/ai/mcp/tools/owner-email-questions.tools";
import { fakeFirestore, type Row } from "./fake-firestore";

/** The owner's voice tools for complaints, undo and the extra card answers (docs/owner-voice-sophie-email.md). */

const NOW = Date.UTC(2026, 10, 26, 1, 0);
const OWNER = { businessId: "business-a", uid: "owner-a", timezone: "Australia/Melbourne", authorization: "Bearer test" };
const ID = (n: number) => n.toString(16).padStart(40, "0");

async function world(t: test.TestContext, status: CaseStatus = "waiting_owner") {
  const saved = { ...process.env };
  Object.assign(process.env, { AI_AGENT_ENABLED: "true", AI_EMAIL_TRIAGE_ENABLED: "true", AI_EMAIL_COMPLAINTS_ENABLED: "true" });
  t.after(() => { process.env = saved; });
  const { db, table } = fakeFirestore();
  const opened = await openComplaintCase(db, {
    businessId: "business-a", triageId: ID(7), customerEmail: "priya@customer.example", customerName: "Priya Shah", jobId: null, jobNote: null, threadId: "t1",
    type: "late_arrival", summary: "Came late. Call 0412 345 678 or priya@customer.example.", status, replyBy: NOW + 86_400_000, facts: [],
  }, NOW);
  const deps: SophieDeps = {
    db,
    actions: async () => ({ db, complaintJobs: async () => [] }) as unknown as ActionDeps,
    allowEmail: async () => false,
  };
  return { db, table, deps, caseId: opened.id };
}

test("case text is spoken without addresses or phone numbers, and dates stay", () => {
  assert.equal(withoutContacts("Ring 0412 345 678 or +61 412 345 678, a@b.com.au"), "Ring (phone number) or (phone number), (email address)");
  assert.equal(withoutContacts("Booked 2026-12-03 at 10:00"), "Booked 2026-12-03 at 10:00");
});

test("the buttons match the page: nothing before it reaches the owner, only close once a revisit is booked", () => {
  assert.deepEqual(["resolve", "close", "acknowledge", "reopen"].map((button) => complaintButtonAllowed("open", button as "close")), [false, false, false, false]);
  assert.equal(complaintButtonAllowed("revisit_booked", "resolve"), false);
  assert.equal(complaintButtonAllowed("revisit_booked", "close"), true);
  assert.equal(complaintButtonAllowed("follow_up", "follow_up"), true);
  assert.equal(complaintButtonAllowed("waiting_owner", "follow_up"), false);
});

test("a case is read without contact details, and never another business's", async (t) => {
  const w = await world(t);
  const result = await getEmailComplaint(OWNER, { caseId: w.caseId }, w.deps);
  assert.equal(result.status, "OK");
  const spoken = JSON.stringify(result);
  assert.ok(!/@|0412/.test(spoken), spoken);
  assert.equal((await getEmailComplaint({ ...OWNER, businessId: "business-b" }, { caseId: w.caseId }, w.deps)).status, "NOT_FOUND");
});

test("resolving is read back first, then closes the case with the note", async (t) => {
  const w = await world(t);
  const prepared = await prepareComplaintAction(OWNER, { caseId: w.caseId, action: "resolve", note: "I rang them" }, w.deps);
  assert.ok(prepared.ok);
  assert.match(prepared.summary, /Priya Shah.*resolved.*can't be reopened.*I rang them/);
  assert.equal((await getEmailComplaint(OWNER, { closed: true }, w.deps)).total, 0, "preparing changes nothing");
  const done = await confirmComplaintAction(OWNER, prepared.payload, w.deps);
  assert.equal(done.status, "DONE");
  assert.equal((await getEmailComplaint(OWNER, { closed: true }, w.deps)).total, 1);
});

test("a case that changed after the read-back is left alone", async (t) => {
  const w = await world(t);
  const prepared = await prepareComplaintAction(OWNER, { caseId: w.caseId, action: "close" }, w.deps);
  assert.ok(prepared.ok);
  await moveCase(w.db, { businessId: "business-a", caseId: w.caseId, to: "waiting_customer", event: "Offered times.", by: "owner-a" }, NOW);
  assert.equal((await confirmComplaintAction(OWNER, prepared.payload, w.deps)).status, "STALE");
});

test("buttons the page doesn't show are refused, and emails stop at the voice limit", async (t) => {
  const w = await world(t);
  const refused = async (args: Row) => { const result = await prepareComplaintAction(OWNER, { caseId: w.caseId, ...args }, w.deps); return result.ok ? null : result.result.status; };
  assert.equal(await refused({ action: "follow_up" }), "REJECTED");
  assert.equal(await refused({ action: "reopen" }), "REJECTED");
  assert.equal(await refused({ action: "offer", times: [{ date: "2026-12-10", startTime: "09:00" }] }), "NEEDS_INFO", "only the owner can say it's their work");
  assert.equal(await refused({ action: "book", date: "2026-12-10", startTime: "09:00" }), "REJECTED", "nothing was offered");
  assert.equal(await refused({ action: "link", jobId: "j9" }), "REJECTED");
  const sent = await confirmComplaintAction(OWNER, { caseId: w.caseId, action: "follow_up", status: "waiting_owner" }, w.deps);
  assert.equal(sent.status, "LIMIT_REACHED");
});

test("seen is only for an overdue case, and undo needs something that can be undone", async (t) => {
  const w = await world(t);
  assert.equal((await emailQuickAction(OWNER, { action: "acknowledge", caseId: w.caseId }, w.deps)).status, "REJECTED");
  const overdue = await world(t, "escalated");
  assert.equal((await emailQuickAction(OWNER, { action: "acknowledge", caseId: overdue.caseId }, overdue.deps)).status, "DONE");
  assert.equal((await prepareEmailUndo(OWNER, { triageId: ID(1), action: "move_folder" }, w.deps)).ok, false);
});

test("a card can be marked private, or answered with other actions that need no details", async (t) => {
  const w = await world(t);
  w.table("ai_email_triage").set(ID(1), {
    businessId: "business-a", connectionId: "c", messageId: "m", status: "new", precheck: "none", shadow: false,
    sender: { name: "Deals Co", address: "deals@supplier.example" }, subject: "Sale", urgency: "info", identity: "none",
    result: { kind: "promotion", confidence: 0.9, summary: "Sale.", urgency: "info", customerIntent: null, complaintType: null, friendlyType: null, jobRef: null, extracted: {}, flags: [] },
    codeFlags: [], createdAt: Timestamp.fromMillis(NOW),
  });
  const ask = (args: Row) => prepareEmailAnswer(OWNER, { triageId: ID(1), ...args }, w.db);
  const secret = await ask({ choice: "mark_private" });
  assert.ok(secret.ok && /never read their email again/.test(secret.summary));
  const other = await ask({ choice: "other_actions", actions: ["mark_read"] });
  assert.ok(other.ok && /Then only: Mark it as read/.test(other.summary));
  const needsScreen = await ask({ choice: "other_actions", actions: ["save_customer"] });
  assert.equal(needsScreen.ok, false);
  assert.equal(w.table("ai_email_decisions").size, 0, "preparing changes nothing");
});

// ---- Browser tools: a stand-in page, and the real yes check -------------------------------------

async function page(t: test.TestContext, status: CaseStatus = "waiting_owner") {
  const { emailsBoardVoice } = await import("../lib/ai/owner-call/owner-email");
  const voice = await import("../lib/ai/owner-call/owner-sophie-email");
  const { newTeamGate } = await import("../lib/ai/owner-call/owner-team-runner");
  const done: string[] = [];
  let note = "";
  const ok = (what: string) => { done.push(what); return Promise.resolve({ ok: true, message: what }); };
  t.after(emailsBoardVoice.register({
    state: () => ({ ready: true, enabled: true, tab: "sophie" }) as never, setTab() {}, showLog: () => false, moreLog: () => false, reloadLog() {},
  }));
  t.after(voice.complaintsVoice.register({
    cases: () => [{ id: ID(1), typeLabel: "Late arrival", customerName: "Priya Shah", summary: "Late.", status, replyBy: NOW, jobNote: null, facts: [], timeline: [], createdAt: NOW, staffQuestion: null }],
    note: () => note, setNote: (_id, value) => { note = value; },
    finish: (_id, action) => ok(action), askIfFixed: () => ok("follow_up"),
  }));
  t.after(voice.returnVisitVoice.register(ID(1), {
    state: () => ({ open: true, busy: false, ready: true, ourWork: false, chosen: ["2026-12-10|09:00"], offered: [], policyApproved: true, policyText: "Rule", noCharge: true,
      slots: [{ date: "2026-12-10", startTime: "09:00", label: "Thursday 9 am" }], noSlotsReason: null, compensation: [], jobs: [] }),
    open() {}, setOurWork() {}, setChosen() {}, offer: () => ok("offer"), book: () => ok("book"), link: () => ok("link"),
  }));
  const gate = newTeamGate();
  const context = { getToken: async () => "t", goTo() {}, gate, signal: new AbortController().signal };
  const run = (args: Row) => voice.runOwnerSophieEmailTool(voice.EMAIL_COMPLAINT_STEP_TOOL, JSON.stringify(args), context);
  const reply = (text: string) => { gate.turns += 1; gate.latestReply = text; };
  await run({ action: "list" });
  return { run, reply, done, voice };
}

test("on screen: nothing happens until the owner answers yes", async (t) => {
  const p = await page(t);
  assert.equal((await p.run({ action: "resolve", number: 1 })).status, "REVIEW");
  assert.equal((await p.run({ action: "confirm" })).status, "NOT_CONFIRMED", "no answer yet");
  p.reply("no, wait");
  assert.equal((await p.run({ action: "confirm" })).status, "NOT_CONFIRMED");
  p.reply("yes");
  assert.equal((await p.run({ action: "confirm" })).status, "DONE");
  assert.deepEqual(p.done, ["resolve"]);
  assert.equal((await p.run({ action: "confirm" })).status, "NOTHING_TO_CONFIRM", "applied once");
});

test("on screen: a note changed after the read-back cancels the yes", async (t) => {
  const p = await page(t);
  await p.run({ action: "close", number: 1 });
  p.voice.complaintsVoice.current()!.setNote(ID(1), "typed by hand afterwards");
  p.reply("yes");
  assert.equal((await p.run({ action: "confirm" })).status, "NOT_REVIEWED");
  assert.deepEqual(p.done, []);
});

test("on screen: only the page's buttons, and no offer until the owner says it is their work", async (t) => {
  const p = await page(t);
  assert.equal((await p.run({ action: "follow_up", number: 1 })).status, "REJECTED");
  assert.equal((await p.run({ action: "offer", number: 1 })).status, "NEEDS_INFO");
  assert.equal((await p.run({ action: "resolve", number: 4 })).status, "NO_SUCH_CASE");
  assert.deepEqual(p.done, []);
});

test("there is no voice resume and no voice rule approval", async () => {
  const { ownerSophieEmailSessionTools } = await import("../lib/ai/owner-call/owner-sophie-email");
  const actions = ownerSophieEmailSessionTools().flatMap((tool) => tool.parameters.properties.action.enum as readonly string[]);
  assert.ok(!actions.some((action) => /resume|approve/.test(action)), actions.join(","));
});

// ---- Approving by voice: off unless switched on, read back word for word ------------------------

test("approvals: the switch, the page guard, and reply edits on the real draft", async () => {
  const v = await import("../lib/ai/email/voice-approvals");
  assert.equal(v.ownerEmailApprovalsEnabled({}), false);
  const byVoice = new Request("http://localhost", { headers: { "x-bms-voice": "1" } });
  assert.equal(v.voiceApprovalBlocked(byVoice, {}), true);
  assert.equal(v.voiceApprovalBlocked(byVoice, { AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED: "true" }), false);
  assert.equal(v.voiceApprovalBlocked(new Request("http://localhost"), {}), false, "the owner's own buttons are not affected");
  const draft = "Hi Sam, we can help.\nCall 0412 345 678.\nReply STOP.";
  assert.deepEqual(v.applyReplyEdit(draft, "we'd love to help", "we can help"), { ok: true, body: "Hi Sam, we'd love to help.\nCall 0412 345 678.\nReply STOP." });
  assert.equal(v.applyReplyEdit(draft, "Call (phone number) today please").ok, false, "a hidden number never reaches a customer");
  assert.equal(v.applyReplyEdit(draft, "x", "not there").ok, false);
  assert.equal(v.applyReplyEdit("again again", "x", "again").ok, false, "ambiguous");
  assert.match(v.ruleReadBack({ sentence: "S.", minConfidence: 0.9, reviewDays: 90, actions: [{ action: { kind: "reply" } }] }), /emails customers automatically.*can't be unsent/);
});

test("approvals: nothing is offered or applied while the switch is off", async (t) => {
  const { prepareEmailApproval, confirmEmailApproval } = await import("../lib/ai/mcp/tools/owner-email-approvals.tools");
  const { ownerVoiceToolList } = await import("../lib/ai/owner-call/tools");
  const { ownerSophieEmailSessionTools } = await import("../lib/ai/owner-call/owner-sophie-email");
  const saved = { ...process.env };
  delete process.env.AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED;
  t.after(() => { process.env = saved; });
  const { db } = fakeFirestore();
  const off = await prepareEmailApproval(OWNER, { what: "return_visit_rule" }, db);
  assert.ok(!off.ok && off.result.status === "REFUSED");
  assert.equal((await confirmEmailApproval(OWNER, { what: "return_visit_rule", version: 1 }, db)).status, "REFUSED");
  assert.ok(!ownerVoiceToolList({ knowledge: false, emailAutomation: true }).some((tool) => tool.name === "prepare_email_approval"));
  assert.ok(ownerVoiceToolList({ knowledge: false, emailAutomation: true, emailApprovals: true }).some((tool) => tool.name === "prepare_email_approval"));
  const on = ownerSophieEmailSessionTools(true)[0].parameters.properties.action.enum as readonly string[];
  for (const action of ["offers", "approve", "decline", "group_answer", "edit_reply"]) assert.ok(on.includes(action), action);
  assert.ok(!on.includes("resume"));
});

test("approvals: the return-visit rule is read back, approved only at that version, withdrawn at once", async (t) => {
  const { prepareEmailApproval, confirmEmailApproval } = await import("../lib/ai/mcp/tools/owner-email-approvals.tools");
  const { saveReturnVisitPolicy, getPolicies } = await import("../lib/ai/email/complaints/policies");
  const saved = { ...process.env };
  process.env.AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED = "true";
  t.after(() => { process.env = saved; });
  const { db } = fakeFirestore();
  const policy = { window: { kind: "business_days", days: 3 }, appliesTo: ["late_arrival"], noCharge: true, weeklyLimit: 3 };
  await saveReturnVisitPolicy(db, { businessId: "business-a", policy, actorUid: "owner-a" }, NOW);
  const first = await prepareEmailApproval(OWNER, { what: "return_visit_rule" }, db);
  assert.ok(first.ok);
  assert.match(first.summary, /^Approve this return-visit rule:/);
  assert.equal((await getPolicies(db, "business-a")).approved, null, "preparing approves nothing");
  await saveReturnVisitPolicy(db, { businessId: "business-a", policy: { ...policy, weeklyLimit: 5 }, actorUid: "owner-a" }, NOW + 1);
  assert.equal((await confirmEmailApproval(OWNER, first.payload, db)).status, "FAILED", "the rule changed after the read-back");
  const second = await prepareEmailApproval(OWNER, { what: "return_visit_rule" }, db);
  assert.ok(second.ok);
  assert.equal((await confirmEmailApproval(OWNER, second.payload, db)).status, "DONE");
  assert.notEqual((await getPolicies(db, "business-a")).approved, null);
  const withdrawn = await prepareEmailApproval(OWNER, { what: "return_visit_rule", decision: "decline" }, db);
  assert.ok(!withdrawn.ok && withdrawn.result.status === "DONE", "doing less needs no yes");
  assert.equal((await getPolicies(db, "business-a")).approved, null);
});

test("approvals: a changed reply is read back in full and sent as written", async (t) => {
  const { prepareEmailAnswer: prepare } = await import("../lib/ai/mcp/tools/owner-email-questions.tools");
  const saved = { ...process.env };
  process.env.AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED = "true";
  t.after(() => { process.env = saved; });
  const { db, table } = fakeFirestore();
  table("ai_email_triage").set(ID(1), {
    businessId: "business-a", connectionId: "c", messageId: "m", status: "new", precheck: "none", shadow: false,
    sender: { name: "Jo", address: "jo@customer.example" }, subject: "Quote", urgency: "info", identity: "none",
    result: { kind: "quote_request", confidence: 0.9, summary: "Quote.", urgency: "info", customerIntent: null, complaintType: null, friendlyType: null, jobRef: null, extracted: {}, flags: [] },
    codeFlags: [], createdAt: Timestamp.fromMillis(NOW),
  });
  const render = async () => ({ subject: "Re: Quote", body: "Hi Jo, we have your request.\nCall 0412 345 678.\nReply STOP." });
  const result = await prepare(OWNER, { triageId: ID(1), choice: "do_this", replaceThis: "we have your request", replyText: "we'll quote you by Friday" }, db, render);
  assert.ok(result.ok, JSON.stringify(result));
  assert.match(result.summary, /Email Jo exactly this: "Hi Jo, we'll quote you by Friday\.\nCall 0412 345 678\.\nReply STOP\."/);
  assert.equal(result.payload.editedReply?.body.includes("0412 345 678"), true);
});

test("approvals: a whole new reply keeps the sign-off, and an edit is refused at confirm with the switch off", async (t) => {
  const { applyReplyEdit } = await import("../lib/ai/email/voice-approvals");
  const { confirmEmailAnswer } = await import("../lib/ai/mcp/tools/owner-email-questions.tools");
  const draft = "Hi Jo,\n\nWe have it.\n\nThanks,\nSophie\nSpark Co";
  assert.equal(applyReplyEdit(draft, "Hi Jo, see you Friday.").ok, false, "sign-off dropped");
  assert.equal(applyReplyEdit(draft, "Hi Jo, see you Friday.\n\nSpark Co").ok, true);
  const saved = { ...process.env };
  delete process.env.AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED;
  t.after(() => { process.env = saved; });
  const { db, table } = fakeFirestore();
  const result = await confirmEmailAnswer(OWNER, { triageId: ID(1), choice: "do_this", editedReply: { template: "x", body: "Written by voice." } }, db);
  assert.equal(result.status, "REFUSED");
  assert.equal(table("ai_email_decisions").size, 0);
});

