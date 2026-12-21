import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import {
  isCareplusOutboundBodyAllowed,
  isCareplusOutboundPayloadAllowed,
} from "@/lib/integrations/careplus/outbound-policy";
import {
  buildVisitEvidenceEvent,
  checklistTemplateFor,
  emptyEntries,
  evidenceHead,
  evidenceLocksScope,
  evidencePermissions,
  nextRevisionNumber,
  normaliseEntries,
  parseEvidenceHead,
  parseReturnedItems,
  seedEntries,
  submitProblems,
  visitEvidenceBlocker,
  visitEvidenceEventId,
  type ChecklistEntry,
  type EvidenceRevision,
  type EvidenceStatus,
  type EvidenceVisitFacts,
} from "@/lib/ndis/visit-checklist";
import { EVIDENCE_RETURNED_PUSH_TYPE, evidenceReturnedPush } from "@/lib/ndis/evidence-notifications";
import { evidenceSyncState } from "@/lib/ndis/visit-evidence-delivery";
import type { NdisVisitScope } from "@/lib/ndis/visit-scope";

const template = checklistTemplateFor("0120")!;

function scope(overrides: Partial<NdisVisitScope> = {}): NdisVisitScope {
  return {
    serviceScope: "ndis",
    groupCode: "0120",
    scopeVersion: 2,
    status: "scoped",
    reason: null,
    setBy: { uid: "owner-1", name: "Sample Owner", role: "owner" },
    setAt: 1000,
    checkedAt: 1000,
    checkedOn: "scheduler",
    ...overrides,
  };
}

function visit(overrides: Partial<EvidenceVisitFacts> = {}): EvidenceVisitFacts {
  return {
    status: "scheduled",
    scheduledDate: "2026-12-10",
    today: "2026-12-10",
    assignedUid: "worker-1",
    scope: scope(),
    activeCodes: ["0120"],
    ...overrides,
  };
}

function answered(result: ChecklistEntry["result"] = "done"): ChecklistEntry[] {
  return template.items.map((item) => ({
    key: item.key,
    result,
    reason: result === "done" ? "" : "Not needed today",
  }));
}

function revision(n: number, status: EvidenceStatus, overrides: Partial<EvidenceRevision> = {}): EvidenceRevision {
  return {
    jobId: "job-1",
    businessId: "biz-1",
    revision: n,
    status,
    templateId: template.id,
    templateVersion: template.version,
    groupCode: "0120",
    scopeVersion: 2,
    items: answered(),
    author: { uid: "worker-1", name: "Sample Worker", role: "staff" },
    createdAt: 1000,
    updatedAt: 1000,
    submittedAt: status === "draft" ? null : 2000,
    amendmentOf: null,
    amendmentReason: null,
    review: null,
    supersededBy: null,
    supersededAt: null,
    sync: null,
    ...overrides,
  };
}

const worker = { uid: "worker-1", role: "staff" as const };
const admin = { uid: "admin-1", role: "admin" as const };
const owner = { uid: "owner-1", role: "owner" as const };

describe("0120 visit checklist template", () => {
  it("is versioned and has unique task keys", () => {
    assert.equal(template.id, "ndis-0120-household-tasks");
    assert.equal(template.version, 1);
    assert.equal(template.groupCode, "0120");
    const keys = template.items.map((item) => item.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.length >= 5);
    assert.ok(checklistTemplateFor("0107"));
    assert.equal(checklistTemplateFor(null), null);
  });

  it("reads entries in template order and never lets the browser add or rename a task", () => {
    const entries = normaliseEntries(
      [
        { key: "bathroom", result: "not_done", reason: "  Door   locked  " },
        { key: "kitchen", result: "done" },
        { key: "invented", result: "done" },
        { key: "floors", result: "maybe" },
      ],
      template,
    );
    assert.deepEqual(entries.map((entry) => entry.key), template.items.map((item) => item.key));
    assert.equal(entries.find((entry) => entry.key === "bathroom")?.reason, "Door locked");
    assert.equal(entries.find((entry) => entry.key === "floors")?.result, null);
    assert.equal(normaliseEntries("nonsense", template).every((entry) => entry.result === null), true);
  });

  it("needs every task answered, with a reason for Not done and Not applicable", () => {
    assert.equal(submitProblems(emptyEntries(template), template).length, template.items.length);
    assert.deepEqual(submitProblems(answered("done"), template), []);
    assert.deepEqual(submitProblems(answered("not_applicable"), template), []);
    const missingReason = answered().map((entry, index) =>
      index === 0 ? { ...entry, result: "not_done" as const, reason: "" } : entry,
    );
    const problems = submitProblems(missingReason, template);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Give a reason .*Not done/);
  });
});

describe("who can record and review", () => {
  it("lets only the assigned worker record, on or after the visit day", () => {
    const fresh = evidencePermissions(worker, visit(), []);
    assert.ok(fresh.canRecord && fresh.canSubmit);
    assert.equal(fresh.canReview, false);
    const other = evidencePermissions(admin, visit(), []);
    assert.equal(other.canRecord, false);
    assert.match(other.recordBlocker ?? "", /assigned/);
    const future = evidencePermissions(worker, visit({ scheduledDate: "2026-12-11" }), []);
    assert.match(future.recordBlocker ?? "", /day of the visit/);
    // Underway or finished visits can still be recorded.
    assert.ok(evidencePermissions(worker, visit({ status: "completed", scheduledDate: "2026-12-01" }), []).canRecord);
  });

  it("blocks Standard, unreviewed, inactive, missed, cancelled and unscheduled visits", () => {
    const cases: Array<[Partial<EvidenceVisitFacts>, RegExp]> = [
      [{ scope: null }, /Standard Trade/],
      [{ scope: scope({ status: "pending_review", reason: "Check it." }) }, /needs review/],
      [{ activeCodes: [] }, /not active/],
      [{ status: "missed" }, /missed or cancelled/],
      [{ status: "cancelled" }, /missed or cancelled/],
      [{ status: "awaiting" }, /Schedule the visit/],
      [{ scheduledDate: null }, /Schedule the visit/],
    ];
    for (const [overrides, message] of cases) {
      assert.match(visitEvidenceBlocker(visit(overrides)) ?? "", message);
      assert.equal(evidencePermissions(worker, visit(overrides), []).canRecord, false);
    }
    assert.equal(visitEvidenceBlocker(visit()), null);
  });

  it("waits for review after submit, and lets a second authorised person review", () => {
    const revisions = [revision(1, "submitted")];
    const mine = evidencePermissions(worker, visit(), revisions);
    assert.equal(mine.canRecord, false);
    assert.match(mine.recordBlocker ?? "", /Waiting for a supervisor/);
    assert.equal(mine.canReview, false);
    const supervisor = evidencePermissions(admin, visit(), revisions);
    assert.ok(supervisor.canReview);
    assert.equal(supervisor.reviewBlocker, null);
  });

  it("allows owner self-review while blocking admin self-review", () => {
    const revisions = [revision(1, "submitted", { author: { uid: "owner-1", name: "Sample Owner", role: "owner" } })];
    const self = evidencePermissions(owner, visit({ assignedUid: "owner-1" }), revisions);
    assert.equal(self.canReview, true);
    const adminSelf = evidencePermissions({ uid: "owner-1", role: "admin" }, visit(), revisions);
    assert.equal(adminSelf.canReview, false);
    assert.match(adminSelf.reviewBlocker ?? "", /second authorised reviewer/);
  });

  it("re-checks the scope at review time", () => {
    const revisions = [revision(1, "submitted")];
    const inactive = evidencePermissions(admin, visit({ activeCodes: [] }), revisions);
    assert.equal(inactive.canReview, false);
    assert.match(inactive.reviewBlocker ?? "", /not active/);
  });

  it("lets the worker record again after a return, and correct after approval", () => {
    const returned = evidencePermissions(worker, visit(), [revision(1, "returned")]);
    assert.ok(returned.canRecord);
    const approved = [revision(1, "approved")];
    const afterApproval = evidencePermissions(worker, visit(), approved);
    assert.equal(afterApproval.canRecord, false);
    assert.ok(afterApproval.canStartCorrection);
    assert.equal(evidencePermissions(admin, visit(), approved).canStartCorrection, false);
  });

  it("doesn't let a previous worker's draft block the current worker", () => {
    const stale = [revision(1, "draft", { author: { uid: "worker-0", name: null, role: "staff" } })];
    assert.ok(evidencePermissions(worker, visit(), stale).canRecord);
  });

  it("offers a resend only for approved evidence that never reached the outbox", () => {
    const held = [revision(1, "approved", { sync: { eventId: "e", state: "held", reason: "Not linked", at: 1 } })];
    assert.ok(evidencePermissions(admin, visit(), held).canResend);
    assert.ok(evidencePermissions(admin, visit(), [revision(1, "approved")]).canResend);
    const queued = [revision(1, "approved", { sync: { eventId: "e", state: "queued", reason: null, at: 1 } })];
    assert.equal(evidencePermissions(admin, visit(), queued).canResend, false);
    assert.equal(evidencePermissions(worker, visit(), held).canResend, false);
  });
});

describe("revisions are kept", () => {
  it("numbers revisions upward and never reuses one", () => {
    assert.equal(nextRevisionNumber([]), 1);
    assert.equal(nextRevisionNumber([revision(1, "superseded"), revision(3, "returned"), revision(2, "approved")]), 4);
  });

  it("carries answers into the next draft but clears items sent back", () => {
    const returned = revision(1, "returned", {
      review: {
        decision: "returned",
        reviewer: { uid: "admin-1", name: "Sample Admin", role: "admin" },
        at: 3000,
        note: "",
        returnedItems: [{ key: "kitchen", reason: "Which benches?" }],
      },
    });
    const seeded = seedEntries(template, returned);
    assert.equal(seeded.find((entry) => entry.key === "kitchen")?.result, null);
    assert.equal(seeded.find((entry) => entry.key === "bathroom")?.result, "done");
    // An older template version starts fresh rather than mis-mapping answers.
    assert.ok(seedEntries(template, { ...returned, templateVersion: 0 }).every((entry) => entry.result === null));
    assert.ok(seedEntries(template, null).every((entry) => entry.result === null));
  });

  it("needs at least one returned item, each from the checklist with a reason", () => {
    assert.ok(!parseReturnedItems([], template).ok);
    assert.ok(!parseReturnedItems([{ key: "invented", reason: "x" }], template).ok);
    const noReason = parseReturnedItems([{ key: "kitchen", reason: "   " }], template);
    assert.ok(!noReason.ok && /reason/.test(noReason.error));
    const ok = parseReturnedItems(
      [
        { key: "kitchen", reason: "Which benches?" },
        { key: "kitchen", reason: "Again" },
      ],
      template,
    );
    assert.ok(ok.ok);
    assert.deepEqual(ok.value, [{ key: "kitchen", reason: "Which benches?" }]);
  });

  it("freezes the visit's scope once anything has been submitted", () => {
    assert.equal(evidenceLocksScope(null), false);
    assert.equal(evidenceLocksScope(evidenceHead([revision(1, "draft")])), false);
    assert.equal(evidenceLocksScope(evidenceHead([revision(1, "submitted")])), true);
    assert.equal(evidenceLocksScope(evidenceHead([revision(1, "returned"), revision(2, "draft")])), true);
    assert.deepEqual(evidenceHead([revision(1, "superseded"), revision(2, "approved"), revision(3, "draft")]), {
      latestRevision: 3,
      latestStatus: "draft",
      approvedRevision: 2,
    });
  });

  it("reads the job's evidence head safely, and ordinary jobs have none", () => {
    assert.equal(parseEvidenceHead({ latestRevision: 0, latestStatus: "draft" }), null);
    assert.equal(parseEvidenceHead({ latestRevision: 1, latestStatus: "signed" }), null);
    assert.equal(parseEvidenceHead("x"), null);
    const job = mapBookingDoc("job-1", {
      businessId: "biz-1",
      status: "scheduled",
      ndisEvidence: { latestRevision: 2, latestStatus: "submitted", approvedRevision: 1 },
    });
    assert.deepEqual(job.ndisEvidence, { latestRevision: 2, latestStatus: "submitted", approvedRevision: 1 });
    assert.equal(mapBookingDoc("job-2", { businessId: "biz-1", status: "scheduled" }).ndisEvidence, null);
  });
});

describe("CarePlus sync status", () => {
  const approved = revision(2, "approved", { sync: { eventId: visitEvidenceEventId("job-1", 2), state: "queued", reason: null, at: 1 } });
  const outbox = (overrides: Record<string, unknown> = {}) => ({
    status: "sent",
    careplusRecordId: "cp-1",
    receiptSourceRecordId: "job-1",
    receiptSourceRevision: 2,
    lastErrorCode: null,
    ...overrides,
  });

  it("stays separate from the evidence status", () => {
    assert.equal(evidenceSyncState(revision(1, "submitted"), null).state, "not_ready");
    assert.equal(evidenceSyncState(revision(1, "approved"), null).state, "not_ready");
    const held = revision(1, "approved", { sync: { eventId: "e", state: "held", reason: "Not linked", at: 1 } });
    assert.deepEqual(evidenceSyncState(held, null), { state: "paused", detail: "Not linked" });
  });

  it("shows Pending until CarePlus confirms this exact revision", () => {
    assert.equal(evidenceSyncState(approved, null).state, "queued");
    assert.equal(evidenceSyncState(approved, outbox({ status: "pending", careplusRecordId: null })).state, "queued");
    assert.equal(evidenceSyncState(approved, outbox({ status: "awaiting_receipt" })).state, "queued");
    assert.equal(evidenceSyncState(approved, outbox()).state, "received");
    // A superseded revision keeps its own receipt.
    assert.equal(evidenceSyncState({ ...approved, status: "superseded" }, outbox()).state, "received");
  });

  it("never shows Received for a receipt about another revision or visit", () => {
    assert.equal(evidenceSyncState(approved, outbox({ receiptSourceRevision: 1 })).state, "failed");
    assert.equal(evidenceSyncState(approved, outbox({ receiptSourceRecordId: "job-9" })).state, "failed");
    assert.equal(evidenceSyncState(approved, outbox({ status: "failed", lastErrorCode: "rejected" })).state, "failed");
  });
});

describe("approved evidence event", () => {
  const approved = revision(2, "approved", {
    amendmentOf: 1,
    amendmentReason: "Laundry was done after all.",
    items: answered().map((entry) =>
      entry.key === "laundry" ? { key: "laundry", result: "not_done", reason: "Machine broken" } : entry,
    ),
    review: {
      decision: "approved",
      reviewer: { uid: "admin-1", name: "Sample Admin", role: "admin" },
      at: Date.parse("2026-12-10T05:00:00.000Z"),
      note: "",
      returnedItems: [],
    },
  });
  const build = (rev: EvidenceRevision = approved) =>
    buildVisitEvidenceEvent({
      businessId: "biz-1",
      revision: rev,
      template,
      visitDate: "2026-12-10",
      supersedesRevision: 1,
      careplusStaffId: "",
      careplusParticipantId: "",
    });

  it("has a stable ID per visit and revision and passes the outbound policy", () => {
    const event = build();
    assert.equal(event.eventId, "bms-ndis-visit-job-1-r2");
    assert.equal(event.eventId, build().eventId);
    assert.equal(event.source.recordId, "job-1");
    assert.equal(event.record.revision, 2);
    assert.equal(event.record.supersedesRevision, 1);
    assert.equal(event.record.items.length, template.items.length);
    assert.equal(event.record.items.find((item) => item.key === "laundry")?.reason, "Machine broken");
    assert.ok(isCareplusOutboundPayloadAllowed(event));
    assert.ok(isCareplusOutboundBodyAllowed(JSON.stringify(event), "visit.evidence.approved"));
  });

  it("is minimal: names only, never an email, customer details or notes", () => {
    const event = build({
      ...approved,
      author: { uid: "worker-1", name: "worker@example.test", role: "staff" },
      review: { ...approved.review!, reviewer: { uid: "admin-1", name: null, role: "admin" } },
    });
    assert.equal(event.record.workerName, "Worker");
    assert.equal(event.record.reviewerName, "Supervisor");
    const text = JSON.stringify(event);
    assert.doesNotMatch(text, /@/);
    assert.doesNotMatch(text, /address|phone|customerName|note/i);
  });

  it("is refused by the outbound policy if tampered with", () => {
    const event = build();
    assert.equal(isCareplusOutboundPayloadAllowed({ ...event, eventId: "bms-ndis-visit-job-1-r3" }), false);
    assert.equal(isCareplusOutboundPayloadAllowed({ ...event, record: { ...event.record, revision: 3 } }), false);
    assert.equal(
      isCareplusOutboundPayloadAllowed({ ...event, record: { ...event.record, items: event.record.items.slice(1) } }),
      false,
    );
    assert.equal(isCareplusOutboundPayloadAllowed({ ...event, source: { ...event.source, jobId: "job-2" } }), false);
    assert.equal(isCareplusOutboundBodyAllowed(JSON.stringify(event), "job.completed"), false);
  });
});

describe("returned evidence push", () => {
  it("goes to the assigned worker and opens the job", () => {
    const push = evidenceReturnedPush({ jobId: "job-7", workerUid: "w1", reviewerUid: "o1" });
    assert.ok(push);
    assert.equal(push.uid, "w1");
    assert.deepEqual(push.data, {
      type: EVIDENCE_RETURNED_PUSH_TYPE,
      bookingId: "job-7",
      audience: "staff",
      targetUid: "w1",
    });
  });

  it("names no participant, task, answer or reason", () => {
    const push = evidenceReturnedPush({ jobId: "job-7", workerUid: "w1", reviewerUid: "o1" })!;
    const shown = `${push.title} ${push.body}`;
    for (const item of template.items) assert.ok(!shown.includes(item.label));
    assert.doesNotMatch(shown, /job-7|w1|o1|done|not applicable|reason/i);
  });

  it("is not sent without an assigned worker, or to the person who returned it", () => {
    assert.equal(evidenceReturnedPush({ jobId: "job-7", workerUid: null, reviewerUid: "o1" }), null);
    assert.equal(evidenceReturnedPush({ jobId: "job-7", workerUid: "  ", reviewerUid: "o1" }), null);
    assert.equal(evidenceReturnedPush({ jobId: "job-7", workerUid: "o1", reviewerUid: "o1" }), null);
  });
});
