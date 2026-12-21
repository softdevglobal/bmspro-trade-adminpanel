import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isCareplusOutboundPayloadAllowed } from "@/lib/integrations/careplus/outbound-policy";
import {
  buildVisitEvidenceEvent,
  checklistTemplateFor,
  visitEvidenceEventId,
  type ChecklistEntry,
  type EvidenceRevision,
  type EvidenceStatus,
} from "@/lib/ndis/visit-checklist";
import {
  canSendEvidenceAgain,
  deliveryFailure,
  evidenceBodyMatchesRevision,
  evidenceDelivery,
  evidenceEventTarget,
  evidenceSyncState,
  visitEvidenceSendProblem,
  type EvidenceSendFacts,
  type OutboxFacts,
} from "@/lib/ndis/visit-evidence-delivery";
import { mapEvidenceOutboxFacts } from "@/lib/ndis/visit-evidence-records";
import type { NdisVisitScope } from "@/lib/ndis/visit-scope";

/** Fictional data only. */
const template = checklistTemplateFor("0120")!;

function answered(): ChecklistEntry[] {
  return template.items.map((item) =>
    item.key === "laundry"
      ? { key: item.key, result: "not_done", reason: "Machine broken" }
      : { key: item.key, result: "done", reason: "" },
  );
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
    submittedAt: 2000,
    amendmentOf: null,
    amendmentReason: null,
    review:
      status === "approved" || status === "superseded"
        ? { decision: "approved", reviewer: { uid: "admin-1", name: "Sample Admin", role: "admin" }, at: 3000, note: "", returnedItems: [] }
        : null,
    supersededBy: null,
    supersededAt: null,
    sync: null,
    ...overrides,
  };
}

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

function event(rev: EvidenceRevision) {
  return buildVisitEvidenceEvent({
    businessId: "biz-1",
    revision: rev,
    template,
    visitDate: "2026-12-10",
    supersedesRevision: null,
    careplusStaffId: "",
    careplusParticipantId: "",
  });
}

function facts(overrides: Partial<EvidenceSendFacts> = {}): EvidenceSendFacts {
  return {
    businessId: "biz-1",
    revision: revision(1, "approved"),
    visit: { businessId: "biz-1", status: "completed", scope: scope() },
    activeCodes: ["0120"],
    ...overrides,
  };
}

const queuedSync = { eventId: visitEvidenceEventId("job-1", 1), state: "queued" as const, reason: null, at: 1 };

function outbox(overrides: Partial<NonNullable<OutboxFacts>> = {}): NonNullable<OutboxFacts> {
  return {
    status: "sent",
    careplusRecordId: "cprec-7f3a9c21d4",
    receiptSourceRecordId: "job-1",
    receiptSourceRevision: 1,
    lastErrorCode: "Approved visit evidence stored for provider review.",
    lastErrorKind: null,
    lastStatus: 201,
    processingStatus: "pending_review",
    corrections: [],
    attempts: 1,
    nextAttemptAt: null,
    sentAt: Date.parse("2026-12-10T05:01:00.000Z"),
    ...overrides,
  };
}

describe("only approved, in-scope evidence is sent", () => {
  const approved = revision(1, "approved");
  const body = event(approved);

  it("lets an approved revision for an Active, scoped visit through", () => {
    assert.equal(visitEvidenceSendProblem(body, facts()), null);
    assert.deepEqual(evidenceEventTarget(body), { jobId: "job-1", revision: 1 });
    assert.ok(isCareplusOutboundPayloadAllowed(body));
  });

  it("still sends an approved revision that a later approval superseded", () => {
    const superseded = revision(1, "superseded", { supersededBy: 2, supersededAt: 4000 });
    assert.equal(visitEvidenceSendProblem(body, facts({ revision: superseded })), null);
  });

  it("never sends evidence that isn't approved", () => {
    for (const status of ["draft", "submitted", "returned"] as const) {
      assert.equal(visitEvidenceSendProblem(body, facts({ revision: revision(1, status) }))?.code, "evidence_not_approved");
    }
    // Superseded without an approval on record is not approved evidence.
    const odd = revision(1, "superseded", { review: null });
    assert.equal(visitEvidenceSendProblem(body, facts({ revision: odd }))?.code, "evidence_not_approved");
  });

  it("refuses a revision Trade can't find, or one from another business or visit", () => {
    assert.equal(visitEvidenceSendProblem(body, facts({ revision: null }))?.code, "evidence_not_found");
    assert.equal(
      visitEvidenceSendProblem(body, facts({ revision: revision(1, "approved", { businessId: "biz-2" }) }))?.code,
      "evidence_not_found",
    );
    assert.equal(
      visitEvidenceSendProblem(body, facts({ revision: revision(1, "approved", { jobId: "job-2" }) }))?.code,
      "evidence_not_found",
    );
    assert.equal(visitEvidenceSendProblem({ ...body, businessId: "biz-2" }, facts())?.code, "evidence_changed");
    assert.equal(visitEvidenceSendProblem({ eventType: "incident.captured" }, facts())?.code, "evidence_changed");
    assert.equal(visitEvidenceSendProblem(null, facts())?.code, "evidence_changed");
  });

  it("refuses a queued body that differs from what was approved", () => {
    const items = body.record.items;
    const changed = (record: Record<string, unknown>) => ({ ...body, record: { ...body.record, ...record } });
    const flipped = items.map((item) => (item.key === "laundry" ? { ...item, result: "done", reason: "" } : item));
    assert.equal(visitEvidenceSendProblem(changed({ items: flipped }), facts())?.code, "evidence_changed");
    assert.equal(visitEvidenceSendProblem(changed({ items: items.slice(1) }), facts())?.code, "evidence_changed");
    assert.equal(
      visitEvidenceSendProblem(changed({ items: [...items, { key: "medication", label: "Medication", result: "done", reason: "" }] }), facts())?.code,
      "evidence_changed",
    );
    assert.equal(visitEvidenceSendProblem(changed({ scopeVersion: 3 }), facts())?.code, "evidence_changed");
    assert.equal(visitEvidenceSendProblem(changed({ groupCode: "0107" }), facts())?.code, "evidence_changed");
    assert.equal(visitEvidenceSendProblem({ ...body, eventId: "bms-ndis-visit-job-1-r9" }, facts())?.code, "evidence_changed");
    assert.equal(evidenceBodyMatchesRevision(body, approved), true);
    // An unanswered task is never approved evidence, even if the body agrees.
    const blank = revision(1, "approved", { items: answered().map((entry, i) => (i === 0 ? { ...entry, result: null } : entry)) });
    assert.equal(evidenceBodyMatchesRevision(event(blank), blank), false);
  });

  it("refuses a visit that is gone, closed or no longer in scope", () => {
    assert.equal(visitEvidenceSendProblem(body, facts({ visit: null }))?.code, "visit_not_found");
    assert.equal(
      visitEvidenceSendProblem(body, facts({ visit: { businessId: "biz-2", status: "completed", scope: scope() } }))?.code,
      "visit_not_found",
    );
    for (const status of ["cancelled", "missed"]) {
      const problem = visitEvidenceSendProblem(body, facts({ visit: { businessId: "biz-1", status, scope: scope() } }));
      assert.equal(problem?.code, "visit_closed");
      assert.match(problem!.message, new RegExp(status));
    }
    const standard = scope({ serviceScope: "standard", groupCode: null, status: "standard" });
    assert.equal(
      visitEvidenceSendProblem(body, facts({ visit: { businessId: "biz-1", status: "completed", scope: standard } }))?.code,
      "visit_out_of_scope",
    );
    assert.equal(
      visitEvidenceSendProblem(body, facts({ visit: { businessId: "biz-1", status: "completed", scope: scope({ groupCode: "0107" }) } }))?.code,
      "visit_out_of_scope",
    );
    const review = visitEvidenceSendProblem(
      body,
      facts({ visit: { businessId: "biz-1", status: "completed", scope: scope({ status: "pending_review" }) } }),
    );
    assert.equal(review?.code, "visit_out_of_scope");
    assert.match(review!.message, /needs review/);
  });

  it("holds evidence while its group isn't Active, and says so in plain words", () => {
    const problem = visitEvidenceSendProblem(body, facts({ activeCodes: [] }));
    assert.equal(problem?.code, "group_not_active");
    assert.match(problem!.message, /0120/);
    assert.match(problem!.message, /Send it again once it's active/);
  });
});

describe("the CarePlus receipt", () => {
  const approved = revision(1, "approved", { sync: queuedSync });

  it("is shown only when it names this visit and this exact revision", () => {
    const delivery = evidenceDelivery(approved, outbox());
    assert.equal(delivery.state, "received");
    assert.equal(delivery.label, "Received");
    assert.deepEqual(delivery.receipt, {
      careplusRecordId: "cprec-7f3a9c21d4",
      status: "pending_review",
      statusLabel: "Stored for provider review",
      receivedAt: Date.parse("2026-12-10T05:01:00.000Z"),
    });
    assert.equal(delivery.problem, null);
    assert.equal(delivery.canSendAgain, false);
    assert.equal(evidenceDelivery(approved, outbox({ processingStatus: "applied" })).receipt?.statusLabel, "Applied in CarePlus");
  });

  it("never counts a receipt for another revision or visit", () => {
    for (const other of [outbox({ receiptSourceRevision: 2 }), outbox({ receiptSourceRecordId: "job-9" }), outbox({ careplusRecordId: null })]) {
      const delivery = evidenceDelivery(approved, other);
      assert.equal(delivery.state, "failed");
      assert.equal(delivery.receipt, null);
      assert.equal(delivery.problem?.title, "Receipt doesn't match");
      // Sending the same body again can't fix a mismatched receipt.
      assert.equal(delivery.canSendAgain, false);
    }
  });

  it("shows a CarePlus rejection with CarePlus's reasons", () => {
    const delivery = evidenceDelivery(
      approved,
      outbox({ processingStatus: "rejected", careplusRecordId: null, corrections: [{ field: "record", message: "Visit date is outside the plan." }] }),
    );
    assert.equal(delivery.state, "failed");
    assert.equal(delivery.problem?.title, "CarePlus rejected it");
    assert.equal(delivery.problem?.detail, "Visit date is outside the plan.");
    assert.equal(delivery.canSendAgain, false);
  });

  it("reads the stored outbox entry, with no setting names or raw codes", () => {
    const facts = mapEvidenceOutboxFacts({
      status: "retry",
      attempts: 2,
      lastStatus: 503,
      lastErrorKind: "unreachable",
      lastErrorCode: "Could not reach CarePlus. Check that CarePlus is running and BMS_CAREPLUS_RECORDS_ENDPOINT points to it.",
      nextAttemptAt: { toMillis: () => 9000 },
      corrections: [{ message: "x" }, null, "bad"],
    });
    assert.equal(facts.attempts, 2);
    assert.equal(facts.nextAttemptAt, 9000);
    assert.deepEqual(facts.corrections, [{ field: "record", message: "x" }]);
    const delivery = evidenceDelivery(approved, facts);
    assert.equal(delivery.state, "retrying");
    assert.equal(delivery.problem?.title, "Couldn't reach CarePlus");
    assert.equal(delivery.problem?.retryAt, 9000);
    assert.equal(delivery.problem?.attempts, 2);
    assert.doesNotMatch(JSON.stringify(delivery), /BMS_CAREPLUS|unreachable/);
    assert.equal(delivery.canSendAgain, false);
  });
});

describe("delivery problems", () => {
  const approved = revision(1, "approved", { sync: queuedSync });

  it("shows CarePlus's own reason when it refuses the evidence", () => {
    const refused = outbox({
      status: "failed",
      lastStatus: 422,
      lastErrorKind: "http_422",
      lastErrorCode: "NDIS 0120 isn't one of this provider's registration groups in CarePlus, so the evidence wasn't stored.",
      careplusRecordId: null,
      processingStatus: null,
    });
    const delivery = evidenceDelivery(approved, refused);
    assert.equal(delivery.state, "failed");
    assert.equal(delivery.label, "Not delivered");
    assert.equal(delivery.problem?.title, "CarePlus refused it");
    assert.match(delivery.problem!.detail, /registration groups/);
    assert.equal(delivery.canSendAgain, true);
    assert.equal(canSendEvidenceAgain(true, approved, refused), true);
    assert.equal(canSendEvidenceAgain(false, approved, refused), false);
    // Only the current approval is queued again; a superseded one keeps its trail.
    assert.equal(canSendEvidenceAgain(true, { ...approved, status: "superseded" }, refused), false);
  });

  it("explains each kind of failure in plain words", () => {
    const failure = (overrides: Partial<NonNullable<OutboxFacts>>) => deliveryFailure(outbox({ status: "failed", ...overrides }));
    assert.equal(failure({ lastErrorKind: "timeout", lastStatus: 408 }).title, "CarePlus didn't answer in time");
    assert.equal(failure({ lastErrorKind: null, lastErrorCode: "network_error", lastStatus: null }).title, "Couldn't reach CarePlus");
    assert.equal(failure({ lastErrorKind: "secret_missing", lastStatus: 503 }).title, "Connection not set up");
    assert.equal(failure({ lastErrorKind: "http_401", lastStatus: 401, lastErrorCode: "Invalid signature." }).title, "CarePlus refused the connection");
    assert.equal(failure({ lastErrorKind: "rate_limited", lastStatus: 429 }).title, "CarePlus is busy");
    assert.equal(failure({ lastErrorKind: "http_500", lastStatus: 500 }).title, "CarePlus had a problem");
    assert.equal(failure({ lastErrorKind: null, lastStatus: null, lastErrorCode: "trade_sync_paused" }).title, "Sending is paused");
    assert.equal(failure({ lastErrorKind: "group_not_active", lastErrorCode: "Held for a reason." }).title, "Held in Trade");
    assert.ok(failure({ lastErrorKind: null, lastStatus: null, lastErrorCode: "x".repeat(900) }).detail.length <= 300);
  });

  it("shows evidence held in Trade with the reason, and lets a supervisor send it again", () => {
    const held = revision(1, "approved", {
      sync: { eventId: queuedSync.eventId, state: "held", reason: "NDIS 0120 Household tasks isn't active for your workspace right now.", at: 1 },
    });
    const delivery = evidenceDelivery(held, outbox({ status: "failed", lastErrorKind: "group_not_active" }));
    assert.equal(delivery.state, "held");
    assert.equal(delivery.problem?.title, "Held in Trade");
    assert.match(delivery.detail, /isn't active/);
    assert.equal(delivery.canSendAgain, true);
    // Interrupted before it reached the outbox.
    assert.equal(evidenceDelivery(revision(1, "approved"), null).canSendAgain, true);
    // Queued again from the outbox list and delivered: the receipt wins over the old hold.
    assert.equal(evidenceDelivery(held, outbox()).state, "received");
    assert.equal(evidenceDelivery(held, outbox({ status: "pending" })).state, "queued");
  });

  it("keeps the short status older app versions read", () => {
    assert.equal(evidenceSyncState(approved, outbox({ status: "retry", lastErrorKind: "timeout" })).state, "queued");
    assert.equal(evidenceSyncState(approved, outbox({ status: "awaiting_receipt" })).state, "queued");
    assert.equal(evidenceSyncState(approved, outbox({ status: "failed" })).state, "failed");
    assert.equal(evidenceSyncState(approved, outbox()).state, "received");
    assert.match(evidenceSyncState(approved, outbox({ status: "retry", lastErrorKind: "timeout" })).detail, /try again/);
  });

  it("says nothing goes until a supervisor approves", () => {
    const delivery = evidenceDelivery(revision(1, "submitted"), null);
    assert.equal(delivery.state, "not_ready");
    assert.equal(delivery.problem, null);
    assert.equal(delivery.canSendAgain, false);
  });
});
