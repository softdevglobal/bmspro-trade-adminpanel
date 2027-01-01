import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { z } from "zod";

import { JOBS_COLLECTION } from "@/lib/bookings/types";
import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import { NDIS_PRICE_REGIONS } from "@/lib/care-funding/catalogue-import";
import { CARE_CATALOGUE_VERSIONS_COLLECTION, listCatalogueVersions, resolveCatalogueServiceDate } from "@/lib/care-funding/server";
import { NDIS_FUNDING_ARRANGEMENTS, ndisRegistrationOnDate, validateNdisClaimLines } from "@/lib/care-funding/pricing";
import { adminDb } from "@/lib/firebase/admin";
import { getBusinessProfile } from "@/lib/onboarding/server";
import { generateDocumentPdf } from "@/lib/quotations/pdf";
import type { QuotationDocumentData } from "@/lib/quotations/document";
import { sendInvoiceSentEmail } from "@/lib/email/templates/invoice-sent";
import { buildNdisBulkCsv, NDIS_BULK_CSV_VERSION, parseNdisPaymentSummary, parseNdisPortalResults, type NdisBulkCsvLine } from "@/lib/ndis/claim-csv";
import { decryptNdisIdentifier, encryptNdisIdentifier, ndisClaimsPiiKeyReady } from "@/lib/ndis/claims-pii";
import { claimDeadline, claimRoute, localClaimInstant } from "@/lib/ndis/claims";
import { evidenceRevisionDocId, mapEvidenceRevision, NDIS_VISIT_EVIDENCE_COLLECTION } from "@/lib/ndis/visit-evidence-records";
import { mapNdisSetup, NDIS_SETUPS_COLLECTION, NdisError, resolveNdisActor, type NdisActor } from "@/lib/ndis/server";
import { ndisSchedulingContext } from "@/lib/ndis/visit-scope-server";
import { platformTodayIso, resolvePlatformTimeZone } from "@/lib/platform/timezone";

/** C04 preparation is dark until the provider's finance workflow is approved. */
export const NDIS_CLAIMS_COLLECTION = "ndis_claims";
const claimInput = z.object({
  jobId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  participantNdisNumber: z.string().trim().regex(/^43\d{7,18}$/),
  itemCode: z.string().trim().min(3).max(64),
  funding: z.enum(NDIS_FUNDING_ARRANGEMENTS),
  region: z.enum(NDIS_PRICE_REGIONS),
  agreedRateCents: z.number().int().positive().safe(),
  agreementRef: z.string().trim().min(3).max(120),
  agreementReviewed: z.literal(true),
  payerRef: z.string().trim().min(3).max(120),
  payerName: z.string().trim().max(160).optional().or(z.literal("")),
  payerEmail: z.string().trim().email().max(254).optional().or(z.literal("")),
  invoiceDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  taxCode: z.enum(["P1", "P2", "P5"]),
  taxCents: z.number().int().min(0).safe(),
  taxBasis: z.string().trim().min(10).max(500),
});
export type ClaimInput = z.infer<typeof claimInput>;

export type ClaimStatus = "DRAFT" | "VALIDATED" | "APPROVED" | "EXPORT_PREPARED" | "SUBMISSION_UNKNOWN" | "SUBMITTED" | "PENDING" | "REVIEW" | "REJECTED" | "ACCEPTED" | "PART_PAID" | "PAID" | "RECONCILED";
export type ClaimRecord = Omit<ClaimInput, "participantNdisNumber"> & {
  participantNdisNumberEncrypted: string;
  id: string;
  businessId: string;
  claimRef: string;
  status: ClaimStatus;
  revision: number;
  route: ReturnType<typeof claimRoute>;
  serviceDate: string;
  evidenceRevision: number;
  amountCents: number | null;
  catalogueVersionId: string | null;
  catalogueDigest: string | null;
  validationDigest: string | null;
  approvalDigest?: string | null;
  exportStatus?: "BLOCKED_OFFICIAL_TEMPLATE" | null;
  hold: { code: string; message: string } | null;
  createdAt: number;
  updatedAt: number;
  approvedAt: number | null;
  approvedBy: string | null;
  exportBatchId: string | null;
  portalPaymentRequestNumber: string | null;
  portalClaimNumber: string | null;
  paidAmountCents: number;
  paidAt: string | null;
  invoiceId?: string | null;
  invoiceNo?: string | null;
  invoiceDueDate?: string | null;
  invoiceRecipientEmail?: string | null;
  invoiceIssuedAt?: number | null;
};

export type ClaimSummary = Omit<ClaimRecord, "participantNdisNumberEncrypted"> & { participantIdentityConfigured: boolean };

export type NdisClaimSettings = { registrationNumber: string; providerAbn: string; updatedAt: number | null };

function settingsRef(businessId: string) {
  return adminDb.collection("businesses").doc(businessId).collection("ndis_claim_settings").doc("provider");
}

function claimsRef(businessId: string) {
  return adminDb.collection("businesses").doc(businessId).collection(NDIS_CLAIMS_COLLECTION);
}

function claimId(businessId: string, jobId: string) {
  return createHash("sha256").update(`ndis-standard:${businessId}:${jobId}`).digest("hex");
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function resolveClaimActor(request: Request): Promise<NdisActor> {
  if (process.env.NDIS_CLAIMS_ENABLED !== "true") throw new NdisError(404, "NDIS claims are not available yet.");
  const actor = await resolveNdisActor(request);
  if (!actor.isOwner || !actor.emailVerified) throw new NdisError(403, "A verified business owner is required for claim preparation.");
  const business = await adminDb.collection("businesses").doc(actor.businessId).get();
  if (business.get("ndisClaimsFinanceApproved") !== true) {
    throw new NdisError(403, "A finance approver must enable this business's NDIS claim workflow.");
  }
  return actor;
}

function parseInput(body: unknown): ClaimInput {
  const parsed = claimInput.safeParse(body);
  if (!parsed.success) throw new NdisError(400, "Check the claim details and finance review.");
  if (parsed.data.taxCode !== "P1" && parsed.data.taxCents !== 0) {
    throw new NdisError(400, "GST-free and out-of-scope lines must have zero GST cents.");
  }
  return parsed.data;
}

function storedInput(record: ClaimRecord): ClaimInput {
  let participantNdisNumber = "";
  try { participantNdisNumber = decryptNdisIdentifier(record.participantNdisNumberEncrypted); }
  catch { throw new NdisError(409, "Participant claim details cannot be decrypted. Check the NDIS claims key configuration."); }
  const { participantNdisNumberEncrypted: _encrypted, ...rest } = record;
  return parseInput({ ...rest, participantNdisNumber });
}

export async function getNdisClaimSettings(actor: NdisActor): Promise<NdisClaimSettings | null> {
  const snap = await settingsRef(actor.businessId).get();
  if (!snap.exists) return null;
  return { registrationNumber: String(snap.get("registrationNumber") ?? ""), providerAbn: String(snap.get("providerAbn") ?? ""),
    updatedAt: typeof snap.get("updatedAt") === "number" ? snap.get("updatedAt") : null };
}

export async function getPreparedNdisExport(actor: NdisActor): Promise<{ batchId: string; fileReference: string } | null> {
  const snap = await exportBatchesRef(actor.businessId).orderBy("createdAt", "desc").limit(20).get();
  const batch = snap.docs.map((doc) => doc.data() as ExportBatch).find((row) => row.status === "EXPORT_PREPARED");
  return batch ? { batchId: batch.id, fileReference: batch.fileReference } : null;
}

export async function saveNdisClaimSettings(actor: NdisActor, raw: unknown): Promise<NdisClaimSettings> {
  if (!ndisClaimsPiiKeyReady()) throw new NdisError(503, "Set NDIS_CLAIMS_PII_KEY before saving claim identities.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NdisError(400, "Provider claim settings are required.");
  const input = raw as Record<string, unknown>;
  const registrationNumber = typeof input.registrationNumber === "string" ? input.registrationNumber.trim() : "";
  const providerAbn = typeof input.providerAbn === "string" ? input.providerAbn.trim() : "";
  if (!/^\d{9,30}$/.test(registrationNumber)) throw new NdisError(400, "Enter the provider registration number from the myplace profile, digits only.");
  if (!/^\d{11}$/.test(providerAbn)) throw new NdisError(400, "Enter the provider ABN, digits only.");
  const ref = settingsRef(actor.businessId);
  const now = Date.now();
  await adminDb.runTransaction(async (tx) => {
    const business = await tx.get(adminDb.collection("businesses").doc(actor.businessId));
    if (business.get("ndisClaimsFinanceApproved") !== true) throw new NdisError(403, "Finance approval is required before provider claim settings can be saved.");
    tx.set(ref, { registrationNumber, providerAbn, updatedAt: now, updatedBy: actor.uid });
  });
  return { registrationNumber, providerAbn, updatedAt: now };
}

async function source(actor: NdisActor, input: ClaimInput) {
  const jobRef = adminDb.collection(JOBS_COLLECTION).doc(input.jobId);
  const setupRef = adminDb.collection(NDIS_SETUPS_COLLECTION).doc(actor.businessId);
  const businessRef = adminDb.collection("businesses").doc(actor.businessId);
  const [jobSnap, setupSnap, business, scheduling] = await Promise.all([
    jobRef.get(), setupRef.get(), businessRef.get(),
    ndisSchedulingContext(actor.businessId),
  ]);
  const setup = setupSnap.exists ? mapNdisSetup(actor.businessId, setupSnap.data() ?? {}) : null;
  if (!jobSnap.exists || jobSnap.get("businessId") !== actor.businessId) throw new NdisError(404, "Visit not found.");
  const job = mapBookingDoc(jobSnap.id, jobSnap.data() ?? {});
  if (job.status !== "completed" || !job.customerId || !job.assignedTo?.uid ||
      !job.ndisScope || job.ndisScope.status !== "scoped" || !job.ndisScope.groupCode ||
      !scheduling.options.some((row) => row.code === job.ndisScope?.groupCode)) {
    throw new NdisError(409, "The visit is not completed with an active NDIS scope and identified participant/worker.");
  }
  if (!job.visitStartedAt || !job.visitEndedAt || job.visitEndedAt <= job.visitStartedAt || job.visitEndedAt > Date.now()) {
    throw new NdisError(409, "Actual visit start and end times are required before claiming.");
  }
  const evidenceRevision = job.ndisEvidence?.approvedRevision;
  if (!evidenceRevision) throw new NdisError(409, "An approved visit evidence revision is required.");
  const evidenceRef = adminDb.collection(NDIS_VISIT_EVIDENCE_COLLECTION).doc(evidenceRevisionDocId(input.jobId, evidenceRevision));
  const evidenceSnap = await evidenceRef.get();
  const evidence = evidenceSnap.exists ? mapEvidenceRevision(evidenceSnap.data() ?? {}) : null;
  if (!evidence || evidence.status !== "approved" || evidence.businessId !== actor.businessId ||
      evidence.groupCode !== job.ndisScope.groupCode || evidence.scopeVersion !== job.ndisScope.scopeVersion) {
    throw new NdisError(409, "The approved visit evidence no longer matches this visit's scope.");
  }
  const timeZone = resolvePlatformTimeZone(typeof business.get("timezone") === "string" ? business.get("timezone") : null);
  const start = localClaimInstant(job.visitStartedAt, timeZone);
  const end = localClaimInstant(job.visitEndedAt, timeZone);
  if (!start || !end) throw new NdisError(409, "The business time zone could not be verified.");
  const serviceDate = start.slice(0, 10);
  if (end.slice(0, 10) !== serviceDate) throw new NdisError(409, "A claim line may cover one local delivery day only.");
  const minutes = Math.floor((job.visitEndedAt - job.visitStartedAt) / 60_000);
  if (minutes < 1 || minutes > 1440) throw new NdisError(409, "The actual visit duration is not claimable as one line.");
  const registration = ndisRegistrationOnDate(setup?.careSchemes, job.ndisScope.groupCode, serviceDate);
  return { jobRef, evidenceRef, setupRef, businessRef, job, evidence, setup, serviceDate, start, end, minutes, registration, timeZone };
}

async function calculate(actor: NdisActor, input: ClaimInput) {
  const facts = await source(actor, input);
  const [versions, resolved] = await Promise.all([
    listCatalogueVersions(), resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: facts.serviceDate, code: input.itemCode }),
  ]);
  const row = resolved.ok ? resolved.row : null;
  const catalogueVersion = resolved.ok ? resolved.version : null;
  const lineRef = claimId(actor.businessId, input.jobId);
  const result = validateNdisClaimLines([{
    lineRef, participantRef: facts.job.customerId!, serviceDate: facts.serviceDate,
    itemCode: input.itemCode, approvedGroup: facts.job.ndisScope!.groupCode!, funding: input.funding,
    region: input.region, claimType: "STANDARD", agreedRateCents: input.agreedRateCents,
    agreementRef: input.agreementRef, minutes: facts.minutes, registration: facts.registration,
    agreement: { reviewed: input.agreementReviewed, allows: ["STANDARD"] },
    evidence: { delivery: {
      recordRef: evidenceRevisionDocId(input.jobId, facts.evidence.revision), bookingRef: input.jobId,
      workerRef: facts.job.assignedTo!.uid, status: "delivered",
      window: { start: facts.start, end: facts.end },
    } },
  }], { versions, rowsFor: () => row ? [row] : [] }, { now: localClaimInstant(Date.now(), facts.timeZone) ?? "" })[0];
  if (result.ok && catalogueVersion?.id !== result.version.id) {
    throw new NdisError(409, "The catalogue changed during validation. Try again.");
  }
  if (result.ok && input.taxCents > result.amountCents) {
    throw new NdisError(409, "GST cents cannot exceed the validated support amount.");
  }
  if (result.ok && input.taxCode === "P1") {
    if (result.amountCents % 10 !== 0 || input.taxCents !== result.amountCents / 10) {
      throw new NdisError(409, "P1 is 10% GST. Enter the exact whole-cent GST amount or select the finance-approved GST code.");
    }
  }
  const sourceDigest = digest({ input, businessId: actor.businessId, jobId: input.jobId,
    jobStatus: facts.job.status, scope: facts.job.ndisScope, startedAt: facts.job.visitStartedAt,
    endedAt: facts.job.visitEndedAt, worker: facts.job.assignedTo?.uid, participant: facts.job.customerId,
    evidence: facts.evidence, registration: facts.registration,
    catalogue: result.ok ? result.version : resolved.ok ? resolved.version : null });
  return { facts, result, sourceDigest };
}

export async function saveClaimDraft(actor: NdisActor, body: unknown): Promise<ClaimRecord> {
  const input = parseInput(body);
  if (!ndisClaimsPiiKeyReady()) throw new NdisError(503, "Set NDIS_CLAIMS_PII_KEY before saving participant claim identity.");
  if (input.funding === "plan_managed" && !input.payerEmail) throw new NdisError(400, "A verified plan manager email is required for plan-managed invoices.");
  if ((input.funding === "plan_managed" || input.funding === "self_managed") && !input.invoiceDueDate) throw new NdisError(400, "Set the invoice due date for this payer route.");
  const facts = await source(actor, input);
  const id = claimId(actor.businessId, input.jobId);
  const ref = claimsRef(actor.businessId).doc(id);
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const previous = snap.data() as ClaimRecord | undefined;
    if (previous && !["DRAFT", "VALIDATED", "REJECTED"].includes(previous.status)) {
      throw new NdisError(409, "This claim is already submitted or approved. Use the receipt or portal results import to update it.");
    }
    const now = Date.now();
    const { participantNdisNumber, ...safeInput } = input;
    const record: ClaimRecord = { ...safeInput, participantNdisNumberEncrypted: encryptNdisIdentifier(participantNdisNumber), id, businessId: actor.businessId, claimRef: `NCL-${id.slice(0, 16)}`,
      route: claimRoute(input.funding), status: "DRAFT", revision: (previous?.revision ?? 0) + 1,
      serviceDate: facts.serviceDate, evidenceRevision: facts.evidence.revision,
      amountCents: null, catalogueVersionId: null, catalogueDigest: null, validationDigest: null,
      hold: previous?.status === "REJECTED" ? previous.hold : null, approvalDigest: null, exportStatus: null, exportBatchId: null,
      portalPaymentRequestNumber: null, portalClaimNumber: null, paidAmountCents: 0, paidAt: null,
      createdAt: previous?.createdAt ?? now, updatedAt: now, approvedAt: null, approvedBy: null };
    tx.set(ref, record);
    tx.create(ref.collection("events").doc(`r${record.revision}`), {
      action: "draft.saved", revision: record.revision, actorUid: actor.uid, at: now,
      inputDigest: digest({ ...safeInput, participantNdisNumberDigest: digest(participantNdisNumber) }), sourceJobId: input.jobId,
    });
  });
  return (await ref.get()).data() as ClaimRecord;
}

export async function validateClaimDraft(actor: NdisActor, id: string): Promise<ClaimRecord> {
  const ref = claimsRef(actor.businessId).doc(id);
  const before = (await ref.get()).data() as ClaimRecord | undefined;
  if (!before) throw new NdisError(404, "Claim not found.");
  if (!["DRAFT", "VALIDATED", "REJECTED"].includes(before.status)) throw new NdisError(409, "Submitted or approved claims cannot be revalidated in place.");
  const computed = await calculate(actor, storedInput(before));
  await adminDb.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as ClaimRecord | undefined;
    if (!current || current.revision !== before.revision || !["DRAFT", "VALIDATED", "REJECTED"].includes(current.status)) throw new NdisError(409, "The claim changed. Reload and validate again.");
    const result = computed.result;
    const revision = current.revision + 1;
    tx.update(ref, {
      status: result.ok ? "VALIDATED" : "DRAFT", revision,
      serviceDate: computed.facts.serviceDate, evidenceRevision: computed.facts.evidence.revision,
      amountCents: result.ok ? result.amountCents : null,
      catalogueVersionId: result.ok ? result.version.id : null,
      catalogueDigest: result.ok ? result.version.digest : null,
      validationDigest: result.ok ? computed.sourceDigest : null,
      hold: result.ok ? null : { code: result.code, message: result.message }, updatedAt: Date.now(),
    });
    tx.create(ref.collection("events").doc(`r${revision}`), {
      action: result.ok ? "claim.validated" : "claim.held", revision, actorUid: actor.uid,
      at: Date.now(), sourceDigest: computed.sourceDigest,
      ...(result.ok ? { amountCents: result.amountCents, catalogueDigest: result.version.digest } : { holdCode: result.code }),
    });
  });
  return (await ref.get()).data() as ClaimRecord;
}

export async function approveClaimDraft(actor: NdisActor, id: string, expectedRevision: number): Promise<ClaimRecord> {
  const ref = claimsRef(actor.businessId).doc(id);
  const before = (await ref.get()).data() as ClaimRecord | undefined;
  if (!before) throw new NdisError(404, "Claim not found.");
  if (before.status !== "VALIDATED" || before.revision !== expectedRevision) throw new NdisError(409, "Validate the latest claim revision before approval.");
  const computed = await calculate(actor, storedInput(before));
  const priced = computed.result;
  if (!priced.ok || computed.sourceDigest !== before.validationDigest) {
    throw new NdisError(409, "Visit, evidence, registration or catalogue changed. Validate again.");
  }
  await adminDb.runTransaction(async (tx) => {
    const versionRef = adminDb.collection(CARE_CATALOGUE_VERSIONS_COLLECTION).doc(priced.version.id);
    const [claimSnap, jobSnap, evidenceSnap, setupSnap, businessSnap, versionSnap] = await Promise.all([
      tx.get(ref), tx.get(computed.facts.jobRef), tx.get(computed.facts.evidenceRef),
      tx.get(computed.facts.setupRef), tx.get(computed.facts.businessRef), tx.get(versionRef),
    ]);
    const current = claimSnap.data() as ClaimRecord | undefined;
    const job = jobSnap.exists ? mapBookingDoc(jobSnap.id, jobSnap.data() ?? {}) : null;
    const evidence = evidenceSnap.exists ? mapEvidenceRevision(evidenceSnap.data() ?? {}) : null;
    const setup = setupSnap.exists ? mapNdisSetup(actor.businessId, setupSnap.data() ?? {}) : null;
    if (!current || current.status !== "VALIDATED" || current.revision !== expectedRevision ||
        !job || job.businessId !== actor.businessId || job.status !== "completed" ||
        job.visitStartedAt !== computed.facts.job.visitStartedAt ||
        job.visitEndedAt !== computed.facts.job.visitEndedAt ||
        job.assignedTo?.uid !== computed.facts.job.assignedTo?.uid ||
        job.customerId !== computed.facts.job.customerId ||
        digest(job.ndisScope) !== digest(computed.facts.job.ndisScope) ||
        job.ndisEvidence?.approvedRevision !== computed.facts.evidence.revision ||
        !evidence || digest(evidence) !== digest(computed.facts.evidence) ||
        digest(setup?.careSchemes ?? null) !== digest(computed.facts.setup?.careSchemes ?? null) ||
        businessSnap.get("ndisClaimsFinanceApproved") !== true ||
        resolvePlatformTimeZone(businessSnap.get("timezone")) !== computed.facts.timeZone ||
        versionSnap.get("status") !== "PUBLISHED" ||
        versionSnap.get("digest") !== priced.version.digest ||
        versionSnap.get("approval.digest") !== priced.version.digest ||
        versionSnap.get("effectiveFrom") !== priced.version.effectiveFrom ||
        (versionSnap.get("effectiveTo") ?? null) !== priced.version.effectiveTo) {
      throw new NdisError(409, "The source changed during approval. Validate again.");
    }
    tx.update(ref, { status: "APPROVED", revision: expectedRevision + 1,
      approvedBy: actor.uid, approvedAt: Date.now(), updatedAt: Date.now(),
      approvalDigest: computed.sourceDigest, exportStatus: "BLOCKED_OFFICIAL_TEMPLATE",
      submittedAt: null, paidAt: null, updatedAtServer: FieldValue.serverTimestamp() });
    tx.create(ref.collection("events").doc(`r${expectedRevision + 1}`), {
      action: "claim.approved", revision: expectedRevision + 1, actorUid: actor.uid,
      at: Date.now(), approvalDigest: computed.sourceDigest,
      amountCents: priced.amountCents, payerRoute: current.route,
    });
  });
  return (await ref.get()).data() as ClaimRecord;
}

export async function listClaimDrafts(actor: NdisActor, cursor?: string): Promise<{ claims: Array<ClaimSummary & { deadline: ReturnType<typeof claimDeadline> }>; nextCursor: string | null }> {
  if (cursor && !/^[a-f0-9]{64}$/.test(cursor)) throw new NdisError(400, "Invalid page cursor.");
  let query = claimsRef(actor.businessId).orderBy(FieldPath.documentId()).limit(51);
  if (cursor) query = query.startAfter(cursor);
  const snap = await query.get();
  const docs = snap.docs.slice(0, 50);
  const business = await adminDb.collection("businesses").doc(actor.businessId).get();
  const today = platformTodayIso(new Date(), business.get("timezone"));
  return { claims: docs.map((doc) => {
    const { participantNdisNumberEncrypted, ...claim } = doc.data() as ClaimRecord;
    return { ...claim, participantIdentityConfigured: Boolean(participantNdisNumberEncrypted), deadline: claimDeadline(doc.get("serviceDate"), today) };
  }),
    nextCursor: snap.docs.length > 50 ? docs.at(-1)?.id ?? null : null };
}

type ExportBatch = { id: string; businessId: string; claimIds: string[]; fileName: string; fileReference: string; csvDigest: string; templateVersion: string; status: string; createdAt: number; createdBy: string };
function exportBatchesRef(businessId: string) {
  return adminDb.collection("businesses").doc(businessId).collection("ndis_claim_export_batches");
}

function toNdiaCsvLine(input: ClaimInput, record: ClaimRecord, computed: Awaited<ReturnType<typeof calculate>>, settings: NdisClaimSettings): NdisBulkCsvLine {
  const priced = computed.result;
  if (!priced.ok || priced.unit !== "H") throw new NdisError(409, "The current bulk template requires an hourly service line for this visit.");
  return {
    registrationNumber: settings.registrationNumber,
    ndisNumber: input.participantNdisNumber,
    serviceDate: record.serviceDate,
    itemCode: input.itemCode,
    claimReference: record.claimRef,
    minutes: computed.facts.minutes,
    unitPriceCents: priced.rateCents,
    gstCode: input.taxCode,
    providerAbn: settings.providerAbn,
  };
}

async function buildBatchCsv(actor: NdisActor, batch: ExportBatch): Promise<string> {
  const settingsSnap = await settingsRef(actor.businessId).get();
  const settings: NdisClaimSettings | null = settingsSnap.exists ? {
    registrationNumber: String(settingsSnap.get("registrationNumber") ?? ""),
    providerAbn: String(settingsSnap.get("providerAbn") ?? ""), updatedAt: null,
  } : null;
  if (!settings) throw new NdisError(409, "NDIS provider registration number and ABN are required before export.");
  const rows: NdisBulkCsvLine[] = [];
  for (const id of batch.claimIds) {
    const snap = await claimsRef(actor.businessId).doc(id).get();
    const record = snap.data() as ClaimRecord | undefined;
    if (!record || record.exportBatchId !== batch.id || record.route !== "ndia_portal") throw new NdisError(409, "An export line no longer matches its prepared batch.");
    const input = storedInput(record);
    const computed = await calculate(actor, input);
    if (!computed.result.ok || computed.sourceDigest !== record.approvalDigest) throw new NdisError(409, "A claim source changed after export preparation. Review it in Trade.");
    rows.push(toNdiaCsvLine(input, record, computed, settings));
  }
  const csv = buildNdisBulkCsv(rows);
  if (digest(csv) !== batch.csvDigest) throw new NdisError(409, "The prepared export digest does not match the current claim lines.");
  return csv;
}

export async function prepareNdisBulkExport(actor: NdisActor, rawIds: unknown) {
  if (!ndisClaimsPiiKeyReady()) throw new NdisError(503, "NDIS_CLAIMS_PII_KEY is required to export participant identifiers.");
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 50 || rawIds.some((id) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) || new Set(rawIds).size !== rawIds.length) {
    throw new NdisError(400, "Select between 1 and 50 unique approved claims for this export.");
  }
  const ids = rawIds as string[];
  const settingsDoc = await settingsRef(actor.businessId).get();
  const settings: NdisClaimSettings | null = settingsDoc.exists ? {
    registrationNumber: String(settingsDoc.get("registrationNumber") ?? ""), providerAbn: String(settingsDoc.get("providerAbn") ?? ""), updatedAt: null,
  } : null;
  if (!settings || !/^\d{9,30}$/.test(settings.registrationNumber) || !/^\d{11}$/.test(settings.providerAbn)) {
    throw new NdisError(409, "Configure the NDIA provider registration number and ABN before export.");
  }
  const prepared: Array<{ id: string; ref: FirebaseFirestore.DocumentReference; before: ClaimRecord; input: ClaimInput; computed: Awaited<ReturnType<typeof calculate>> }> = [];
  for (const id of ids) {
    const ref = claimsRef(actor.businessId).doc(id);
    const snap = await ref.get();
    const before = snap.data() as ClaimRecord | undefined;
    if (!before || before.status !== "APPROVED" || before.route !== "ndia_portal" || before.businessId !== actor.businessId) {
      throw new NdisError(409, "Only approved NDIA-managed claims can be exported.");
    }
    const input = storedInput(before);
    const computed = await calculate(actor, input);
    if (!computed.result.ok || computed.sourceDigest !== before.approvalDigest) throw new NdisError(409, "A claim source changed. Validate and approve the claim again.");
    if (computed.result.unit !== "H") throw new NdisError(409, "The current claim export supports hourly service rows only.");
    prepared.push({ id, ref, before, input, computed });
  }
  const today = platformTodayIso(new Date(), prepared[0]?.computed.facts.timeZone);
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  const fileName = `NDIS${today.replaceAll("-", "").slice(2)}${suffix}.csv`;
  const fileReference = fileName.slice(0, -4);
  const csv = buildNdisBulkCsv(prepared.map(({ before, input, computed }) => toNdiaCsvLine(input, before, computed, settings)));
  const batchId = createHash("sha256").update(`${actor.businessId}:${fileName}:${Date.now()}`).digest("hex");
  const batchRef = exportBatchesRef(actor.businessId).doc(batchId);
  const batch: ExportBatch = { id: batchId, businessId: actor.businessId, claimIds: ids, fileName, fileReference,
    csvDigest: digest(csv), templateVersion: NDIS_BULK_CSV_VERSION, status: "EXPORT_PREPARED", createdAt: Date.now(), createdBy: actor.uid };
  await adminDb.runTransaction(async (tx) => {
    const businessSnap = await tx.get(adminDb.collection("businesses").doc(actor.businessId));
    const settingNow = await tx.get(settingsRef(actor.businessId));
    const sourceReads = await Promise.all(prepared.map(async (item) => {
      const facts = item.computed.facts;
      const versionRef = adminDb.collection(CARE_CATALOGUE_VERSIONS_COLLECTION).doc(item.computed.result.ok ? item.computed.result.version.id : "missing");
      return Promise.all([tx.get(item.ref), tx.get(facts.jobRef), tx.get(facts.evidenceRef), tx.get(facts.setupRef), tx.get(versionRef)]);
    }));
    if (businessSnap.get("ndisClaimsFinanceApproved") !== true ||
        settingNow.get("registrationNumber") !== settings.registrationNumber || settingNow.get("providerAbn") !== settings.providerAbn) {
      throw new NdisError(409, "Provider settings or finance approval changed. Reload and prepare the export again.");
    }
    for (let index = 0; index < prepared.length; index += 1) {
      const [claimSnap, jobSnap, evidenceSnap, setupSnap, versionSnap] = sourceReads[index];
      const current = claimSnap.data() as ClaimRecord | undefined;
      const item = prepared[index];
      if (!current || current.status !== "APPROVED" || current.revision !== item.before.revision || current.approvalDigest !== item.before.approvalDigest) {
        throw new NdisError(409, "A claim changed while this export was being prepared.");
      }
      const job = jobSnap.exists ? mapBookingDoc(jobSnap.id, jobSnap.data() ?? {}) : null;
      const evidence = evidenceSnap.exists ? mapEvidenceRevision(evidenceSnap.data() ?? {}) : null;
      const setup = setupSnap.exists ? mapNdisSetup(actor.businessId, setupSnap.data() ?? {}) : null;
      const priced = item.computed.result;
      if (!priced.ok || !job || job.status !== "completed" || job.visitStartedAt !== item.computed.facts.job.visitStartedAt ||
          job.visitEndedAt !== item.computed.facts.job.visitEndedAt || job.customerId !== item.computed.facts.job.customerId ||
          job.assignedTo?.uid !== item.computed.facts.job.assignedTo?.uid || digest(job.ndisScope) !== digest(item.computed.facts.job.ndisScope) ||
          job.ndisEvidence?.approvedRevision !== item.computed.facts.evidence.revision || !evidence || digest(evidence) !== digest(item.computed.facts.evidence) ||
          digest(setup?.careSchemes ?? null) !== digest(item.computed.facts.setup?.careSchemes ?? null) ||
          resolvePlatformTimeZone(businessSnap.get("timezone")) !== item.computed.facts.timeZone ||
          versionSnap.get("status") !== "PUBLISHED" || versionSnap.get("digest") !== priced.version.digest ||
          versionSnap.get("approval.digest") !== priced.version.digest) {
        throw new NdisError(409, "Visit, evidence, registration or catalogue changed while export was prepared.");
      }
    }
    tx.create(batchRef, batch);
    prepared.forEach(({ ref, before }) => tx.update(ref, { status: "EXPORT_PREPARED", revision: before.revision + 1, exportBatchId: batchId,
      exportStatus: "OFFICIAL_GUIDE_FORMAT", updatedAt: Date.now() }));
  });
  return { batch, csv };
}

export async function downloadPreparedNdisBulkExport(actor: NdisActor, batchId: string) {
  if (!/^[a-f0-9]{64}$/.test(batchId)) throw new NdisError(400, "Select a valid export batch.");
  const snap = await exportBatchesRef(actor.businessId).doc(batchId).get();
  const batch = snap.data() as ExportBatch | undefined;
  if (!batch || batch.businessId !== actor.businessId || batch.status !== "EXPORT_PREPARED") throw new NdisError(409, "This export is no longer available for upload. Check its portal result before creating another batch.");
  return { batch, csv: await buildBatchCsv(actor, batch) };
}

export async function markNdisSubmissionUnknown(actor: NdisActor, batchId: string) {
  const { batch } = await downloadPreparedNdisBulkExport(actor, batchId);
  await adminDb.runTransaction(async (tx) => {
    const batchRef = exportBatchesRef(actor.businessId).doc(batch.id);
    const batchSnap = await tx.get(batchRef);
    if (!batchSnap.exists || batchSnap.get("status") !== "EXPORT_PREPARED") throw new NdisError(409, "This batch has already been reconciled.");
    const refs = batch.claimIds.map((id) => claimsRef(actor.businessId).doc(id));
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    snaps.forEach((snap, index) => {
      const row = snap.data() as ClaimRecord | undefined;
      if (!row || row.status !== "EXPORT_PREPARED" || row.exportBatchId !== batch.id) throw new NdisError(409, "An export line changed before submission could be recorded.");
      tx.update(refs[index], { status: "SUBMISSION_UNKNOWN", revision: row.revision + 1, updatedAt: Date.now() });
    });
    tx.update(batchRef, { status: "SUBMISSION_UNKNOWN", updatedAt: Date.now() });
  });
  return { ok: true };
}

export async function markNdisSubmissionConfirmed(actor: NdisActor, batchId: string) {
  const { batch } = await downloadPreparedNdisBulkExport(actor, batchId);
  await adminDb.runTransaction(async (tx) => {
    const batchRef = exportBatchesRef(actor.businessId).doc(batch.id);
    const batchSnap = await tx.get(batchRef);
    if (!batchSnap.exists || batchSnap.get("status") !== "EXPORT_PREPARED") throw new NdisError(409, "This export batch is already recorded.");
    const refs = batch.claimIds.map((id) => claimsRef(actor.businessId).doc(id));
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    snaps.forEach((snap, index) => {
      const row = snap.data() as ClaimRecord | undefined;
      if (!row || row.status !== "EXPORT_PREPARED" || row.exportBatchId !== batch.id) throw new NdisError(409, "An export line changed before portal submission could be recorded.");
      tx.update(refs[index], { status: "SUBMITTED", revision: row.revision + 1, updatedAt: Date.now() });
    });
    tx.update(batchRef, { status: "SUBMITTED", submittedAt: Date.now(), updatedAt: Date.now() });
  });
  return { ok: true };
}

export async function importNdisPortalResults(actor: NdisActor, text: string) {
  if (text.length > 5_000_000) throw new NdisError(413, "Portal results file is too large.");
  let rows;
  try { rows = parseNdisPortalResults(text); } catch (error) { throw new NdisError(400, error instanceof Error ? error.message : "Invalid portal results file."); }
  let matched = 0;
  for (const row of rows) {
    const found = await claimsRef(actor.businessId).where("claimRef", "==", row.claimReference).limit(2).get();
    if (found.size !== 1) continue;
    const ref = found.docs[0].ref;
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const claim = snap.data() as ClaimRecord | undefined;
      if (!claim || !["EXPORT_PREPARED", "SUBMISSION_UNKNOWN", "SUBMITTED", "PENDING", "REVIEW"].includes(claim.status) || !claim.exportBatchId) return;
      const eventRef = ref.collection("events").doc(`portal-${digest(row).slice(0, 20)}`);
      if ((await tx.get(eventRef)).exists) return;
      const batchRef = exportBatchesRef(actor.businessId).doc(claim.exportBatchId);
      const batchSnap = await tx.get(batchRef);
      if (!batchSnap.exists) throw new NdisError(409, "The portal result has no matching export batch.");
      const statusText = row.status.replace(/[_-]+/g, " ").trim();
      const next: ClaimStatus = /^(ERROR|REJECTED)/.test(statusText) ? "REJECTED" : /^(SUCCESSFUL|PENDING PAYMENT|OPEN|PENDING|ACCEPTED)$/.test(statusText) ? "PENDING" : "REVIEW";
      tx.update(ref, { status: next, revision: claim.revision + 1, portalPaymentRequestNumber: row.paymentRequestNumber || claim.portalPaymentRequestNumber,
        portalClaimNumber: row.claimNumber ?? claim.portalClaimNumber,
        hold: next === "REJECTED" ? { code: "PORTAL_REJECTED", message: "Open the request in myplace and review its rejection reason before editing or resubmitting." } : null,
        updatedAt: Date.now() });
      tx.create(eventRef, { action: "portal.result.imported", actorUid: actor.uid,
        at: Date.now(), paymentRequestNumber: row.paymentRequestNumber, portalStatus: statusText, resultingStatus: next });
      tx.update(batchRef, { status: "RESULTS_IMPORTED", updatedAt: Date.now() });
      matched += 1;
    });
  }
  return { rows: rows.length, matched };
}

export async function importNdisPaymentSummary(actor: NdisActor, text: string) {
  if (text.length > 5_000_000) throw new NdisError(413, "Payment summary file is too large.");
  let rows;
  try { rows = parseNdisPaymentSummary(text); } catch (error) { throw new NdisError(400, error instanceof Error ? error.message : "Invalid payment summary file."); }
  let imported = 0;
  for (const row of rows) {
    const found = await claimsRef(actor.businessId).where("portalPaymentRequestNumber", "==", row.paymentRequestNumber).limit(2).get();
    if (found.size !== 1) continue;
    const ref = found.docs[0].ref;
    const receiptId = `paid-${digest(row).slice(0, 32)}`;
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const claim = snap.data() as ClaimRecord | undefined;
      if (!claim || !["PENDING", "REVIEW", "PART_PAID", "PAID"].includes(claim.status)) return;
      const receiptRef = ref.collection("events").doc(receiptId);
      const existingReceipt = await tx.get(receiptRef);
      if (existingReceipt.exists) return;
      const totalPaid = (claim.paidAmountCents ?? 0) + row.amountCents;
      const amountDue = (claim.amountCents ?? 0) + (claim.taxCode === "P1" ? claim.taxCents : 0);
      const overpaid = totalPaid > amountDue;
      const next: ClaimStatus = overpaid ? "REVIEW" : totalPaid >= amountDue ? "PAID" : "PART_PAID";
      tx.create(receiptRef, { action: "payment.receipt.imported", actorUid: actor.uid, at: Date.now(), paymentRequestNumber: row.paymentRequestNumber,
        paidOn: row.paidOn, amountCents: row.amountCents, bankReference: row.bankReference, sourceDigest: digest(row) });
      tx.update(ref, { status: next, revision: claim.revision + 1, paidAmountCents: totalPaid,
        paidAt: totalPaid >= amountDue && !overpaid ? row.paidOn : claim.paidAt,
        hold: overpaid ? { code: "PAYMENT_AMOUNT_MISMATCH", message: "Received amount exceeds the approved claim amount. Finance review is required." } : null,
        updatedAt: Date.now() });
      imported += 1;
    });
  }
  return { rows: rows.length, imported };
}

type NdisPayerInvoice = { id: string; businessId: string; claimId: string; invoiceNo: string; recipientEmail: string; recipientName: string; dueDate: string; totalCents: number; status: "EMAIL_ATTEMPTED"; invoiceSnapshot: QuotationDocumentData; createdAt: number; createdBy: string };

async function payerInvoiceDocument(actor: NdisActor, claim: ClaimRecord, input: ClaimInput): Promise<{ document: QuotationDocumentData; invoice: NdisPayerInvoice }> {
  if (!claim.amountCents || !["plan_manager_invoice", "participant_invoice"].includes(claim.route)) throw new NdisError(409, "Only validated plan-managed or self-managed claims can produce a payer invoice.");
  const computed = await calculate(actor, input);
  if (!computed.result.ok || computed.sourceDigest !== claim.approvalDigest) throw new NdisError(409, "Claim evidence or catalogue data changed. Validate and approve again before invoicing.");
  const profile = await getBusinessProfile(actor.businessId);
  const businessSnap = await adminDb.collection("businesses").doc(actor.businessId).get();
  const participantName = computed.facts.job.customer.fullName || "NDIS participant";
  const planManaged = claim.route === "plan_manager_invoice";
  const recipientEmail = planManaged ? (input.payerEmail ?? "") : computed.facts.job.customer.email;
  const recipientName = planManaged ? (input.payerName?.trim() || input.payerRef) : participantName;
  if (!recipientEmail) throw new NdisError(409, "The invoice recipient has no email address. Update the claim details.");
  const dueDate = input.invoiceDueDate;
  if (!dueDate) throw new NdisError(409, "An invoice due date is required.");
  const amountAud = claim.amountCents / 100;
  const gstAud = claim.taxCents / 100;
  const totalCents = claim.amountCents + claim.taxCents;
  const now = Date.now();
  const document: QuotationDocumentData = {
    quoteNo: claim.claimRef, quoteDate: platformTodayIso(new Date(), computed.facts.timeZone), validUntil: dueDate,
    serviceTitle: `NDIS support ${input.itemCode}`,
    serviceDescription: planManaged ? `Participant: ${participantName}\nPayer reference: ${input.payerRef}` : null,
    customer: { fullName: recipientName, email: recipientEmail, phone: planManaged ? "" : computed.facts.job.customer.phone },
    customerAddress: planManaged ? { street: "", suburb: "", state: "", postcode: "" } : computed.facts.job.address,
    lineItems: [{ code: input.itemCode, name: computed.result.row.name, description: `${claim.serviceDate} · ${computed.result.quantityText}`,
      quantity: computed.facts.minutes / 60, rateAud: computed.result.rateCents / 100, discountPercent: 0,
      gstPercent: input.taxCode === "P1" ? 10 : 0, amountAud }],
    subtotalAud: amountAud, discountAud: 0, gstAud, gstTaxableBaseAud: input.taxCode === "P1" && gstAud > 0 ? gstAud * 10 : 0,
    gstPricing: "exclusive", totalAud: totalCents / 100, deposit: null,
    termsAndConditions: `Please pay by ${dueDate}. Quote invoice ${claim.claimRef} and payer reference ${input.payerRef}.`,
    paymentInstructions: typeof businessSnap.get("bankTransferDetails") === "object" && businessSnap.get("bankTransferDetails") ?
      Object.entries(businessSnap.get("bankTransferDetails") as Record<string, unknown>).filter(([, value]) => typeof value === "string" && value.trim()).map(([key, value]) => `${key}: ${value}`).join("\n") : null,
    notes: `NDIS service date ${claim.serviceDate}. Claim reference ${claim.claimRef}.`,
    business: { businessName: profile?.businessName?.trim() || "Provider", logoUrl: profile?.logoUrl ?? null,
      address: profile?.businessAddress ?? null, email: profile?.businessEmail ?? null, phone: profile?.businessPhone ?? null,
      abn: typeof businessSnap.get("abn") === "string" ? businessSnap.get("abn") as string : null,
      registeredForGst: Boolean(profile?.registeredForGst), gstPercentage: profile?.gstPercentage ?? 10 },
  };
  const invoice: NdisPayerInvoice = { id: claim.id, businessId: actor.businessId, claimId: claim.id, invoiceNo: claim.claimRef,
    recipientEmail, recipientName, dueDate, totalCents, status: "EMAIL_ATTEMPTED", invoiceSnapshot: document, createdAt: now, createdBy: actor.uid };
  return { document, invoice };
}

export async function issueNdisPayerInvoice(actor: NdisActor, id: string) {
  const ref = claimsRef(actor.businessId).doc(id);
  const snap = await ref.get();
  const claim = snap.data() as ClaimRecord | undefined;
  if (!claim || claim.status !== "APPROVED") throw new NdisError(409, "Approve the latest claim before issuing its payer invoice.");
  const input = storedInput(claim);
  const { document, invoice } = await payerInvoiceDocument(actor, claim, input);
  const invoiceRef = adminDb.collection("businesses").doc(actor.businessId).collection("ndis_invoices").doc(id);
  const reserved = await adminDb.runTransaction(async (tx) => {
    const [freshClaim, existing] = await Promise.all([tx.get(ref), tx.get(invoiceRef)]);
    if (existing.exists) return false;
    if (freshClaim.get("status") !== "APPROVED" || freshClaim.get("approvalDigest") !== claim.approvalDigest) throw new NdisError(409, "Claim changed before invoice issue.");
    tx.create(invoiceRef, invoice);
    tx.update(ref, { invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, invoiceDueDate: invoice.dueDate,
      invoiceRecipientEmail: invoice.recipientEmail, invoiceIssuedAt: invoice.createdAt, revision: claim.revision + 1, updatedAt: invoice.createdAt });
    tx.create(ref.collection("events").doc(`invoice-${invoice.id}`), { action: "payer.invoice.issued", actorUid: actor.uid,
      at: invoice.createdAt, invoiceNo: invoice.invoiceNo, recipientEmail: invoice.recipientEmail, amountCents: invoice.totalCents, dueDate: invoice.dueDate });
    return true;
  });
  const pdfBytes = await generateDocumentPdf(document, "invoice");
  if (reserved) {
    await sendInvoiceSentEmail({ customerEmail: invoice.recipientEmail, customerFullName: invoice.recipientName,
      invoiceNo: invoice.invoiceNo, serviceTitle: document.serviceTitle ?? "NDIS support", dueDate: invoice.dueDate,
      totalAud: invoice.totalCents / 100, balanceDueAud: invoice.totalCents / 100, businessName: document.business.businessName,
      logoUrl: document.business.logoUrl, businessId: actor.businessId, pdfBytes, pdfFileName: `${invoice.invoiceNo}.pdf` });
  }
  return { invoiceNo: invoice.invoiceNo, recipientEmail: invoice.recipientEmail, emailed: reserved };
}

export async function downloadNdisPayerInvoice(actor: NdisActor, id: string) {
  const claim = (await claimsRef(actor.businessId).doc(id).get()).data() as ClaimRecord | undefined;
  if (!claim) throw new NdisError(404, "Claim not found.");
  const existingInvoice = await adminDb.collection("businesses").doc(actor.businessId).collection("ndis_invoices").doc(id).get();
  const snapshot = existingInvoice.get("invoiceSnapshot") as QuotationDocumentData | undefined;
  const document = snapshot ?? (await payerInvoiceDocument(actor, claim, storedInput(claim))).document;
  return { invoiceNo: claim.claimRef, pdfBytes: await generateDocumentPdf(document, "invoice") };
}

export async function recordNdisPayerReceipt(actor: NdisActor, id: string, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NdisError(400, "Payment receipt details are required.");
  const body = raw as Record<string, unknown>;
  const amountCents = body.amountCents;
  const paidOn = typeof body.paidOn === "string" ? body.paidOn : "";
  const reference = typeof body.reference === "string" ? body.reference.trim() : "";
  if (typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents < 1 || reference.length < 3 || reference.length > 120 || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
    throw new NdisError(400, "Enter the bank or payer reference, a positive amount, and payment date.");
  }
  const ref = claimsRef(actor.businessId).doc(id);
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const claim = snap.data() as ClaimRecord | undefined;
    if (!claim || !["plan_manager_invoice", "participant_invoice"].includes(claim.route) || !claim.invoiceId) throw new NdisError(409, "Issue the payer invoice before recording its payment.");
    if (!["APPROVED", "PART_PAID", "PAID", "RECONCILED"].includes(claim.status)) throw new NdisError(409, "This claim cannot accept a payer receipt in its current status.");
    const receiptId = `manual-${digest({ amountCents, paidOn, reference }).slice(0, 32)}`;
    const receiptRef = ref.collection("events").doc(receiptId);
    if ((await tx.get(receiptRef)).exists) return;
    const totalPaid = (claim.paidAmountCents ?? 0) + amountCents;
    const dueCents = (claim.amountCents ?? 0) + claim.taxCents;
    const status: ClaimStatus = totalPaid > dueCents ? "REVIEW" : totalPaid >= dueCents ? "PAID" : "PART_PAID";
    tx.create(receiptRef, { action: "payer.receipt.recorded", actorUid: actor.uid, at: Date.now(), paidOn, amountCents, reference });
    tx.update(ref, { status, revision: claim.revision + 1, paidAmountCents: totalPaid, paidAt: status === "PAID" ? paidOn : claim.paidAt,
      hold: status === "REVIEW" ? { code: "PAYMENT_AMOUNT_MISMATCH", message: "Received amount exceeds the invoice. Finance review is required." } : null, updatedAt: Date.now() });
  });
  return { ok: true };
}
