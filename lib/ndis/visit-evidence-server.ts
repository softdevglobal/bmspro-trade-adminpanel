import "server-only";

import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";

import { logAuditEvent } from "@/lib/audit/server";
import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import { BOOKING_STATUS_LABELS, JOBS_COLLECTION, type BookingDetail } from "@/lib/bookings/types";
import { adminDb } from "@/lib/firebase/admin";
import { isCareplusSecretConfigured } from "@/lib/integrations/careplus/config";
import { CAREPLUS_OUTBOX_COLLECTION } from "@/lib/integrations/careplus/constants";
import { careplusOutboxDocFields } from "@/lib/integrations/careplus/enqueue";
import {
  getCareplusIntegration,
  listCareplusCustomerMappings,
  listCareplusStaffMappings,
} from "@/lib/integrations/careplus/mapping";
import { isCareplusOutboundPayloadAllowed } from "@/lib/integrations/careplus/outbound-policy";
import { deliverCareplusOutboxEvent } from "@/lib/integrations/careplus/outbox";
import type { CareplusRecordPayload } from "@/lib/integrations/careplus/types";
import { evidenceReturnedPush } from "@/lib/ndis/evidence-notifications";
import { NdisError, type NdisActor } from "@/lib/ndis/server";
import {
  approvedRevision,
  buildVisitEvidenceEvent,
  checklistTemplateFor,
  cleanAmendmentReason,
  cleanReviewNote,
  evidenceHead,
  evidencePermissions,
  latestRevision,
  nextRevisionNumber,
  normaliseEntries,
  parseReturnedItems,
  seedEntries,
  sortRevisions,
  submitProblems,
  visitEvidenceEventId,
  type ChecklistEntry,
  type ChecklistTemplate,
  type EvidencePermissions,
  type EvidencePerson,
  type EvidenceRevision,
  type EvidenceStatus,
  type EvidenceSyncRecord,
  type EvidenceVisitFacts,
} from "@/lib/ndis/visit-checklist";
import {
  canSendEvidenceAgain,
  evidenceDelivery,
  evidenceSyncState,
  visitEvidenceSendProblem,
  type EvidenceDelivery,
  type OutboxFacts,
} from "@/lib/ndis/visit-evidence-delivery";
import {
  NDIS_VISIT_EVIDENCE_COLLECTION,
  evidenceRevisionDocId,
  mapEvidenceOutboxFacts,
  mapEvidenceRevision,
} from "@/lib/ndis/visit-evidence-records";
import { ndisScopeLabel } from "@/lib/ndis/visit-scope";
import { ndisSchedulingContext } from "@/lib/ndis/visit-scope-server";
import { sendStaffMobilePush } from "@/lib/notifications/push";
import { platformTodayIso } from "@/lib/platform/timezone";

export { NDIS_VISIT_EVIDENCE_COLLECTION, mapEvidenceRevision };

function revisionRef(jobId: string, revision: number) {
  return adminDb.collection(NDIS_VISIT_EVIDENCE_COLLECTION).doc(evidenceRevisionDocId(jobId, revision));
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function personDoc(p: EvidencePerson) {
  return { uid: p.uid, name: p.name, role: p.role };
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

type Loaded = {
  booking: BookingDetail;
  revisions: EvidenceRevision[];
  facts: EvidenceVisitFacts;
  permissions: EvidencePermissions;
};

type Context = {
  activeCodes: string[];
  timeZone: string | null;
  actorName: string | null;
};

async function loadContext(actor: NdisActor): Promise<Context> {
  const [scheduling, business, user] = await Promise.all([
    ndisSchedulingContext(actor.businessId),
    adminDb.collection("businesses").doc(actor.businessId).get(),
    adminDb.collection("users").doc(actor.uid).get(),
  ]);
  return {
    activeCodes: scheduling.options.map((option) => option.code),
    timeZone: str(business.data()?.timezone),
    actorName: str(user.data()?.fullName) ?? actor.email,
  };
}

async function readAll(
  actor: NdisActor,
  jobId: string,
  context: Context,
  tx?: Transaction,
): Promise<Loaded> {
  const jobRef = adminDb.collection(JOBS_COLLECTION).doc(jobId);
  const query = adminDb.collection(NDIS_VISIT_EVIDENCE_COLLECTION).where("jobId", "==", jobId);
  const [jobSnap, revisionSnap] = tx
    ? await Promise.all([tx.get(jobRef), tx.get(query)])
    : await Promise.all([jobRef.get(), query.get()]);
  const data = jobSnap.data();
  if (!jobSnap.exists || !data || data.businessId !== actor.businessId) {
    throw new NdisError(404, "Job not found.");
  }
  const booking = mapBookingDoc(jobSnap.id, data);
  const revisions = revisionSnap.docs
    .map((doc) => doc.data())
    .filter((row) => row.businessId === actor.businessId)
    .map(mapEvidenceRevision)
    .filter((row): row is EvidenceRevision => row !== null);
  const facts: EvidenceVisitFacts = {
    status: booking.status,
    scheduledDate: booking.scheduledSlot?.date ?? null,
    today: platformTodayIso(new Date(), context.timeZone),
    assignedUid: booking.assignedTo?.uid ?? null,
    scope: booking.ndisScope,
    activeCodes: context.activeCodes,
  };
  const permissions = evidencePermissions({ uid: actor.uid, role: actor.role }, facts, revisions);
  return { booking, revisions, facts, permissions };
}

function assertCanSee(actor: NdisActor, loaded: Loaded) {
  if (!loaded.permissions.isWorker && !loaded.permissions.isSupervisor) {
    throw new NdisError(403, "Only the assigned worker, the business owner or an admin can see this visit's evidence.");
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type VisitEvidenceView = {
  visit: {
    id: string;
    status: string;
    statusLabel: string;
    scheduledDate: string | null;
    scopeLabel: string;
    assignedName: string | null;
  };
  template: { id: string; version: number; title: string; items: Array<{ key: string; label: string }> } | null;
  /** syncState and syncDetail stay for app versions that don't read delivery. */
  revisions: Array<EvidenceRevision & { syncState: string; syncDetail: string; delivery: EvidenceDelivery }>;
  /** Entries the worker starts from when there is no open draft. */
  draftSeed: ChecklistEntry[] | null;
  permissions: EvidencePermissions;
};

async function outboxFacts(businessId: string, eventIds: string[]): Promise<Map<string, OutboxFacts>> {
  const map = new Map<string, OutboxFacts>();
  if (!eventIds.length) return map;
  const snaps = await adminDb.getAll(
    ...eventIds.map((id) => adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(id)),
  );
  for (const snap of snaps) {
    const data = snap.data();
    if (!snap.exists || !data || data.businessId !== businessId) continue;
    map.set(snap.id, mapEvidenceOutboxFacts(data));
  }
  return map;
}

export async function getVisitEvidence(actor: NdisActor, jobId: string): Promise<VisitEvidenceView> {
  const context = await loadContext(actor);
  const loaded = await readAll(actor, jobId, context);
  assertCanSee(actor, loaded);
  const { booking, revisions, permissions } = loaded;
  const template = checklistTemplateFor(booking.ndisScope?.groupCode);
  const outbox = await outboxFacts(
    actor.businessId,
    revisions.flatMap((row) => (row.sync ? [row.sync.eventId] : [])),
  );
  const factsFor = (row: EvidenceRevision) => (row.sync ? outbox.get(row.sync.eventId) ?? null : null);
  const latest = latestRevision(revisions);
  const current = approvedRevision(revisions);
  const openDraft = latest?.status === "draft" && latest.author.uid === actor.uid;
  return {
    visit: {
      id: booking.id,
      status: booking.status,
      statusLabel: BOOKING_STATUS_LABELS[booking.status],
      scheduledDate: booking.scheduledSlot?.date ?? null,
      scopeLabel: ndisScopeLabel(booking.ndisScope),
      assignedName: booking.assignedTo?.name ?? null,
    },
    template: template
      ? { id: template.id, version: template.version, title: template.title, items: template.items.map((item) => ({ ...item })) }
      : null,
    revisions: sortRevisions(revisions).map((row) => {
      const sync = evidenceSyncState(row, factsFor(row));
      return { ...row, syncState: sync.state, syncDetail: sync.detail, delivery: evidenceDelivery(row, factsFor(row)) };
    }),
    draftSeed:
      template && permissions.canRecord && !openDraft
        ? seedEntries(template, latest && latest.status !== "draft" ? latest : null)
        : null,
    permissions: {
      ...permissions,
      // Also when CarePlus refused it or Trade gave up, not only when it never left.
      canResend: Boolean(current) && canSendEvidenceAgain(permissions.isSupervisor, current!, factsFor(current!)),
    },
  };
}

// ---------------------------------------------------------------------------
// Worker actions
// ---------------------------------------------------------------------------

function headPatch(revisions: EvidenceRevision[]) {
  return { ndisEvidence: evidenceHead(revisions), updatedAt: FieldValue.serverTimestamp() };
}

function withRevision(revisions: EvidenceRevision[], next: EvidenceRevision): EvidenceRevision[] {
  return [...revisions.filter((row) => row.revision !== next.revision), next];
}

async function audit(
  actor: NdisActor,
  name: string | null,
  jobId: string,
  action: string,
  summary: string,
  metadata: Record<string, unknown>,
) {
  await logAuditEvent({
    businessId: actor.businessId,
    category: "booking",
    action,
    actor: { uid: actor.uid, role: actor.role, name, email: actor.email },
    source: actor.role === "staff" ? "mobile_app" : "admin_panel",
    summary,
    targetId: jobId,
    targetLabel: null,
    metadata,
  });
}

/**
 * Saves the assigned worker's draft (autosave) or submits it for review. A
 * submitted revision is frozen with its scope version; it never changes again.
 */
export async function recordVisitEvidence(
  actor: NdisActor,
  jobId: string,
  rawItems: unknown,
  submit: boolean,
): Promise<VisitEvidenceView> {
  const context = await loadContext(actor);
  const outcome = await adminDb.runTransaction(async (tx) => {
    const loaded = await readAll(actor, jobId, context, tx);
    const { booking, revisions, permissions } = loaded;
    if (!permissions.isWorker) throw new NdisError(403, permissions.recordBlocker ?? "Not your visit.");
    if (!permissions.canRecord) throw new NdisError(409, permissions.recordBlocker ?? "This visit can't take evidence.");
    const template = checklistTemplateFor(booking.ndisScope?.groupCode)!;
    const items = normaliseEntries(rawItems, template);
    if (submit) {
      const problems = submitProblems(items, template);
      if (problems.length) throw new NdisError(400, problems.slice(0, 3).join(" "));
    }
    const latest = latestRevision(revisions);
    const reuse = latest?.status === "draft" && latest.author.uid === actor.uid ? latest : null;
    const now = Date.now();
    const status: EvidenceStatus = submit ? "submitted" : "draft";
    const next: EvidenceRevision = reuse
      ? { ...reuse, items, status, updatedAt: now, submittedAt: submit ? now : null, scopeVersion: booking.ndisScope?.scopeVersion ?? 0 }
      : {
          jobId,
          businessId: actor.businessId,
          revision: nextRevisionNumber(revisions),
          status,
          templateId: template.id,
          templateVersion: template.version,
          groupCode: template.groupCode,
          scopeVersion: booking.ndisScope?.scopeVersion ?? 0,
          items,
          author: { uid: actor.uid, name: context.actorName, role: actor.role },
          createdAt: now,
          updatedAt: now,
          submittedAt: submit ? now : null,
          amendmentOf: null,
          amendmentReason: null,
          review: null,
          supersededBy: null,
          supersededAt: null,
          sync: null,
        };
    const ref = revisionRef(jobId, next.revision);
    const doc = {
      jobId,
      businessId: actor.businessId,
      revision: next.revision,
      status,
      templateId: next.templateId,
      templateVersion: next.templateVersion,
      groupCode: next.groupCode,
      scopeVersion: next.scopeVersion,
      items: items.map((entry) => ({ ...entry })),
      author: personDoc(next.author),
      amendmentOf: next.amendmentOf,
      amendmentReason: next.amendmentReason,
      review: null,
      supersededBy: null,
      supersededAt: null,
      sync: null,
      updatedAt: FieldValue.serverTimestamp(),
      submittedAt: submit ? FieldValue.serverTimestamp() : null,
    };
    if (reuse) tx.update(ref, doc);
    else tx.create(ref, { ...doc, createdAt: FieldValue.serverTimestamp() });
    tx.update(adminDb.collection(JOBS_COLLECTION).doc(jobId), headPatch(withRevision(revisions, next)));
    return { revision: next.revision, created: !reuse };
  });
  if (submit) {
    await audit(actor, context.actorName, jobId, "booking.ndis_evidence_submitted",
      `NDIS visit evidence revision ${outcome.revision} submitted for review`, { revision: outcome.revision });
  }
  return getVisitEvidence(actor, jobId);
}

/** The worker starts revision N+1 to correct an approved revision, with a reason. */
export async function startEvidenceCorrection(
  actor: NdisActor,
  jobId: string,
  rawReason: unknown,
): Promise<VisitEvidenceView> {
  const reason = cleanAmendmentReason(rawReason);
  if (!reason) throw new NdisError(400, "Say what needs correcting.");
  const context = await loadContext(actor);
  const outcome = await adminDb.runTransaction(async (tx) => {
    const { booking, revisions, permissions } = await readAll(actor, jobId, context, tx);
    if (!permissions.canStartCorrection) {
      throw new NdisError(409, "Only the assigned worker can correct an approved visit.");
    }
    const approved = approvedRevision(revisions)!;
    const template = checklistTemplateFor(booking.ndisScope?.groupCode)!;
    const now = Date.now();
    const next: EvidenceRevision = {
      ...approved,
      revision: nextRevisionNumber(revisions),
      status: "draft",
      templateId: template.id,
      templateVersion: template.version,
      scopeVersion: booking.ndisScope?.scopeVersion ?? 0,
      items: seedEntries(template, approved),
      author: { uid: actor.uid, name: context.actorName, role: actor.role },
      createdAt: now,
      updatedAt: now,
      submittedAt: null,
      amendmentOf: approved.revision,
      amendmentReason: reason,
      review: null,
      supersededBy: null,
      supersededAt: null,
      sync: null,
    };
    tx.create(revisionRef(jobId, next.revision), {
      jobId,
      businessId: actor.businessId,
      revision: next.revision,
      status: "draft",
      templateId: next.templateId,
      templateVersion: next.templateVersion,
      groupCode: next.groupCode,
      scopeVersion: next.scopeVersion,
      items: next.items.map((entry) => ({ ...entry })),
      author: personDoc(next.author),
      amendmentOf: approved.revision,
      amendmentReason: reason,
      review: null,
      supersededBy: null,
      supersededAt: null,
      sync: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      submittedAt: null,
    });
    tx.update(adminDb.collection(JOBS_COLLECTION).doc(jobId), headPatch(withRevision(revisions, next)));
    return { revision: next.revision, of: approved.revision };
  });
  await audit(actor, context.actorName, jobId, "booking.ndis_evidence_correction_started",
    `Correction revision ${outcome.revision} started for approved revision ${outcome.of}`, { ...outcome, reason });
  return getVisitEvidence(actor, jobId);
}

// ---------------------------------------------------------------------------
// Supervisor actions
// ---------------------------------------------------------------------------

/** Blocks non-owner self-review; owners may review their own business evidence. */
async function guardSelfReview(actor: NdisActor, name: string | null, loaded: Loaded) {
  const latest = latestRevision(loaded.revisions);
  if (actor.role !== "owner" && loaded.permissions.isSupervisor && latest?.status === "submitted" && latest.author.uid === actor.uid) {
    await audit(actor, name, loaded.booking.id, "booking.ndis_evidence_self_review_blocked",
      `Self-review of revision ${latest.revision} blocked; a second reviewer is required`, { revision: latest.revision });
    throw new NdisError(403, loaded.permissions.reviewBlocker ?? "A second authorised reviewer is required.");
  }
}

function assertReviewable(
  loaded: Loaded,
  revision: number,
  forApproval: boolean,
): { latest: EvidenceRevision; template: ChecklistTemplate } {
  const { permissions, revisions, booking } = loaded;
  const latest = latestRevision(revisions);
  if (!permissions.canReview) {
    throw new NdisError(permissions.isSupervisor ? 409 : 403, permissions.reviewBlocker ?? "You can't review this visit.");
  }
  if (!latest || latest.revision !== revision || latest.status !== "submitted") {
    throw new NdisError(409, "That revision is no longer the one waiting for review. Reload and check the latest.");
  }
  if (forApproval && (booking.ndisScope?.scopeVersion ?? 0) !== latest.scopeVersion) {
    throw new NdisError(
      409,
      `This visit's scope changed after revision ${latest.revision} was submitted. Return it so the worker records it again under the current scope.`,
    );
  }
  return { latest, template: checklistTemplateFor(latest.groupCode)! };
}

/** Sends a submitted revision back with a reason per item. The revision is kept as Returned. */
export async function returnVisitEvidence(
  actor: NdisActor,
  jobId: string,
  revision: number,
  rawItems: unknown,
  rawNote: unknown,
): Promise<VisitEvidenceView> {
  const context = await loadContext(actor);
  const note = cleanReviewNote(rawNote);
  await guardSelfReview(actor, context.actorName, await readAll(actor, jobId, context));
  const outcome = await adminDb.runTransaction(async (tx) => {
    const loaded = await readAll(actor, jobId, context, tx);
    const { latest, template } = assertReviewable(loaded, revision, false);
    const parsed = parseReturnedItems(rawItems, template);
    if (!parsed.ok) throw new NdisError(parsed.status, parsed.error);
    const at = Date.now();
    const review = {
      decision: "returned" as const,
      reviewer: { uid: actor.uid, name: context.actorName, role: actor.role },
      at,
      note,
      returnedItems: parsed.value,
    };
    tx.update(revisionRef(jobId, latest.revision), {
      status: "returned",
      review: { ...review, reviewer: personDoc(review.reviewer) },
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(
      adminDb.collection(JOBS_COLLECTION).doc(jobId),
      headPatch(withRevision(loaded.revisions, { ...latest, status: "returned", review })),
    );
    return {
      revision: latest.revision,
      items: parsed.value.map((row) => row.key),
      workerUid: loaded.booking.assignedTo?.uid ?? null,
    };
  });
  const { workerUid, ...returned } = outcome;
  await audit(actor, context.actorName, jobId, "booking.ndis_evidence_returned",
    `NDIS visit evidence revision ${outcome.revision} returned to the worker`, returned);
  // Best effort: a failed push never undoes the return (sendStaffMobilePush logs it).
  const push = evidenceReturnedPush({ jobId, workerUid, reviewerUid: actor.uid });
  if (push) await sendStaffMobilePush(push);
  return getVisitEvidence(actor, jobId);
}

type Delivery = { ok: true } | { ok: false; reason: string };

async function deliveryReadiness(businessId: string): Promise<Delivery> {
  const mapping = await getCareplusIntegration(businessId);
  if (!mapping || mapping.status !== "active") {
    return { ok: false, reason: "The CarePlus connection isn't active, so nothing was sent." };
  }
  if (!isCareplusSecretConfigured(businessId)) {
    return { ok: false, reason: "The CarePlus connection isn't configured on this server, so nothing was sent." };
  }
  return { ok: true };
}

async function careplusIds(businessId: string, staffUid: string, customerId: string | null) {
  const [staff, customers] = await Promise.all([
    listCareplusStaffMappings(businessId),
    customerId ? listCareplusCustomerMappings(businessId) : Promise.resolve([]),
  ]);
  const staffId = staff.find((row) => row.status === "active" && row.bmsStaffUid === staffUid)?.careplusStaffId ?? "";
  // A participant reference only from a verified, active mapping. Never the Trade customer ID.
  const participant = customers.filter(
    (row) => row.status === "active" && row.verifiedAt && row.bmsCustomerId === customerId,
  );
  return { staffId, participantId: participant.length === 1 ? participant[0].careplusParticipantId : "" };
}

type ExistingOutbox = { status: string; rawBody: string; facts: NonNullable<OutboxFacts> } | null;

async function readOutbox(tx: Transaction, businessId: string, eventId: string): Promise<ExistingOutbox> {
  const snap = await tx.get(adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId));
  const data = snap.data();
  if (!snap.exists || !data) return null;
  if (data.businessId !== businessId) throw new NdisError(409, "This visit's delivery record belongs to another business.");
  return {
    status: typeof data.status === "string" ? data.status : "",
    rawBody: typeof data.rawBody === "string" ? data.rawBody : "",
    facts: mapEvidenceOutboxFacts(data),
  };
}

function parseBody(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

/**
 * Writes the outbox entry, or the reason it's held, in the same transaction
 * as the approval, so an approved revision is never silently unsent. Only
 * approved, in-scope evidence is queued; the outbox checks it again before
 * every send. A stopped delivery is queued again under the same event ID and
 * the same body, so CarePlus never gets a duplicate.
 */
function planDelivery(
  tx: Transaction,
  input: {
    businessId: string;
    booking: BookingDetail;
    revision: EvidenceRevision;
    supersedes: number | null;
    readiness: Delivery;
    ids: { staffId: string; participantId: string };
    existing: ExistingOutbox;
    activeCodes: readonly string[];
  },
): EvidenceSyncRecord {
  const eventId = visitEvidenceEventId(input.booking.id, input.revision.revision);
  const at = Date.now();
  if (!input.readiness.ok) return { eventId, state: "held", reason: input.readiness.reason, at };
  const template = checklistTemplateFor(input.revision.groupCode)!;
  const event = input.existing
    ? parseBody(input.existing.rawBody)
    : (buildVisitEvidenceEvent({
        businessId: input.businessId,
        revision: input.revision,
        template,
        visitDate: input.booking.scheduledSlot?.date ?? "",
        supersedesRevision: input.supersedes,
        careplusStaffId: input.ids.staffId,
        careplusParticipantId: input.ids.participantId,
      }) as unknown as CareplusRecordPayload);
  const problem = visitEvidenceSendProblem(event, {
    businessId: input.businessId,
    revision: input.revision,
    visit: { businessId: input.booking.businessId, status: input.booking.status, scope: input.booking.ndisScope },
    activeCodes: input.activeCodes,
  });
  if (problem) return { eventId, state: "held", reason: problem.message, at };
  if (!isCareplusOutboundPayloadAllowed(event)) {
    return { eventId, state: "held", reason: "The evidence didn't pass the outbound check, so nothing was sent.", at };
  }
  const ref = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId);
  if (!input.existing) {
    tx.create(ref, careplusOutboxDocFields(event as CareplusRecordPayload, input.booking.id, "system"));
  } else if (input.existing.status === "failed") {
    tx.update(ref, {
      status: "pending",
      attempts: 0,
      lastErrorCode: null,
      lastErrorKind: null,
      nextAttemptAt: Timestamp.fromMillis(at),
    });
  }
  return { eventId, state: "queued", reason: null, at };
}

async function deliverSoon(eventId: string) {
  try {
    await deliverCareplusOutboxEvent(eventId, { ignoreBackoff: true });
  } catch (error) {
    // The outbox cron retries pending events.
    console.error("[ndis] evidence delivery deferred", error instanceof Error ? error.name : "error");
  }
}

/**
 * Approves the exact submitted revision. The scope is checked again first.
 * An earlier approved revision becomes Superseded, never deleted, and the
 * approved evidence is queued for CarePlus in the same transaction.
 */
export async function approveVisitEvidence(
  actor: NdisActor,
  jobId: string,
  revision: number,
): Promise<VisitEvidenceView> {
  const context = await loadContext(actor);
  const readiness = await deliveryReadiness(actor.businessId);
  const pre = await readAll(actor, jobId, context);
  await guardSelfReview(actor, context.actorName, pre);
  const ids = await careplusIds(
    actor.businessId,
    latestRevision(pre.revisions)?.author.uid ?? "",
    pre.booking.customerId,
  );
  const outcome = await adminDb.runTransaction(async (tx) => {
    const loaded = await readAll(actor, jobId, context, tx);
    const { latest } = assertReviewable(loaded, revision, true);
    const previous = approvedRevision(loaded.revisions);
    const existing = await readOutbox(tx, actor.businessId, visitEvidenceEventId(jobId, latest.revision));
    const at = Date.now();
    const review = {
      decision: "approved" as const,
      reviewer: { uid: actor.uid, name: context.actorName, role: actor.role },
      at,
      note: "",
      returnedItems: [],
    };
    const approved: EvidenceRevision = { ...latest, status: "approved", review };
    const sync = planDelivery(tx, {
      businessId: actor.businessId,
      booking: loaded.booking,
      revision: approved,
      supersedes: previous?.revision ?? null,
      readiness,
      ids,
      existing,
      activeCodes: context.activeCodes,
    });
    tx.update(revisionRef(jobId, latest.revision), {
      status: "approved",
      review: { ...review, reviewer: personDoc(review.reviewer) },
      sync: { ...sync },
      updatedAt: FieldValue.serverTimestamp(),
    });
    let revisions = withRevision(loaded.revisions, { ...approved, sync });
    if (previous) {
      tx.update(revisionRef(jobId, previous.revision), {
        status: "superseded",
        supersededBy: latest.revision,
        supersededAt: at,
        updatedAt: FieldValue.serverTimestamp(),
      });
      revisions = withRevision(revisions, { ...previous, status: "superseded", supersededBy: latest.revision, supersededAt: at });
    }
    tx.update(adminDb.collection(JOBS_COLLECTION).doc(jobId), headPatch(revisions));
    return { revision: latest.revision, supersedes: previous?.revision ?? null, sync };
  });
  await audit(actor, context.actorName, jobId, "booking.ndis_evidence_approved",
    outcome.supersedes
      ? `NDIS visit evidence revision ${outcome.revision} approved; revision ${outcome.supersedes} superseded`
      : `NDIS visit evidence revision ${outcome.revision} approved`,
    { revision: outcome.revision, supersedes: outcome.supersedes, sync: outcome.sync.state, ownerSelfApproval: actor.role === "owner" && latestRevision(pre.revisions)?.author.uid === actor.uid });
  if (outcome.sync.state === "queued") await deliverSoon(outcome.sync.eventId);
  return getVisitEvidence(actor, jobId);
}

/**
 * Queues the current approved revision again when it was held, interrupted,
 * refused by CarePlus or given up on. Everything is checked again first, and
 * the event ID and body stay the same, so it is never a duplicate.
 */
export async function resendVisitEvidence(actor: NdisActor, jobId: string): Promise<VisitEvidenceView> {
  const context = await loadContext(actor);
  const readiness = await deliveryReadiness(actor.businessId);
  const pre = await readAll(actor, jobId, context);
  const target = approvedRevision(pre.revisions);
  if (!pre.permissions.isSupervisor) {
    throw new NdisError(403, "Only the business owner or an admin can send visit evidence again.");
  }
  if (!target) throw new NdisError(409, "Nothing is waiting to be sent.");
  const ids = await careplusIds(actor.businessId, target.author.uid, pre.booking.customerId);
  const outcome = await adminDb.runTransaction(async (tx) => {
    const loaded = await readAll(actor, jobId, context, tx);
    const current = approvedRevision(loaded.revisions);
    if (!current || current.revision !== target.revision) {
      throw new NdisError(409, "This visit changed. Reload and try again.");
    }
    const eventId = visitEvidenceEventId(jobId, current.revision);
    const existing = await readOutbox(tx, actor.businessId, eventId);
    if (!canSendEvidenceAgain(true, current, existing?.facts ?? null)) {
      throw new NdisError(409, "Nothing is waiting to be sent.");
    }
    const superseded = sortRevisions(loaded.revisions).find(
      (row) => row.status === "superseded" && row.supersededBy === current.revision,
    );
    const sync = planDelivery(tx, {
      businessId: actor.businessId,
      booking: loaded.booking,
      revision: current,
      supersedes: superseded?.revision ?? null,
      readiness,
      ids,
      existing,
      activeCodes: context.activeCodes,
    });
    tx.update(revisionRef(jobId, current.revision), { sync: { ...sync }, updatedAt: FieldValue.serverTimestamp() });
    return { revision: current.revision, sync };
  });
  await audit(actor, context.actorName, jobId, "booking.ndis_evidence_resent",
    `NDIS visit evidence revision ${outcome.revision}: ${outcome.sync.state === "queued" ? "queued for CarePlus" : `still held: ${outcome.sync.reason}`}`,
    { revision: outcome.revision, sync: outcome.sync.state });
  if (outcome.sync.state === "queued") await deliverSoon(outcome.sync.eventId);
  return getVisitEvidence(actor, jobId);
}
