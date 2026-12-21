import { isVisitEvidenceEventAllowed, VISIT_EVIDENCE_EVENT_TYPE } from "@/lib/ndis/visit-checklist";

/** Temporary outbound scope: explicit CarePlus records and participant onboardings only. */
const RECORD_EVENT_TYPES = new Set([
  "incident.captured",
  "incident.amended",
  "complaint.captured",
  "complaint.amended",
  "risk.captured",
  "risk.amended",
  "action.captured",
  "evidence.attached",
  "staff.credential.submitted",
]);

export const CAREPLUS_TRADE_SYNC_PAUSED = "trade_sync_paused";

export function isCareplusOutboundPayloadAllowed(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (typeof payload.eventType !== "string") return false;
  if (payload.eventType === "compliance.completed" || payload.eventType==="integration.test") {
    const record = payload.record as Record<string,unknown> | undefined;
    const source = payload.source as Record<string,unknown> | undefined;
    return typeof payload.eventId === "string" && /^cp-work-[a-f0-9]{64}$/.test(payload.eventId) &&
      source?.recordId === payload.eventId && (payload.eventType==="integration.test"?record?.signedOff===false && record?.reference==="TEST-ONLY":record?.signedOff === true) && Boolean(record?.providerId);
  }
  if (payload.eventType==='job.completed') return typeof payload.jobId==='string' && !!payload.jobId && payload.eventId==='visit-v1-'+payload.jobId && !!payload.customerId && payload.title==='Completed visit reference' &&
    (payload.staffId === undefined || (typeof payload.staffId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(payload.staffId) && !payload.jobId.startsWith('training-'))) &&
    Object.keys(payload).every(key=>['eventId','eventType','businessId','jobId','title','customerId','occurredAt','staffId'].includes(key));
  // Approved NDIS visit evidence only: strict shape and a stable per-revision ID.
  if (payload.eventType === "ndis.visit.status") return typeof payload.jobId === "string" && !!payload.jobId && typeof payload.groupCode === "string" && /^\d{4}$/.test(payload.groupCode) && ["scheduled", "completed", "missed", "cancelled", "deleted"].includes(String(payload.status)) && [ `ndis-visit-${payload.jobId}-${payload.status}-v2`, `ndis-visit-${payload.jobId}-${payload.status}-v2-${payload.visitDate}` ].includes(String(payload.eventId)) && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.visitDate)) && Number.isFinite(Date.parse(String(payload.occurredAt))) && Object.keys(payload).every(key => ["eventId", "eventType", "businessId", "jobId", "groupCode", "status", "visitDate", "visitTime", "jobTitle", "bookingCode", "occurredAt"].includes(key));
  if (payload.eventType === VISIT_EVIDENCE_EVENT_TYPE) return isVisitEvidenceEventAllowed(payload);
  if (["activity.scheduled", "activity.completed", "activity.amended", "activity.cancelled", "activity.missed"].includes(payload.eventType)) {
    const source = payload.source as Record<string, unknown> | undefined;
    const record = payload.record as Record<string, unknown> | undefined;
    return typeof payload.businessId === 'string' && !!payload.businessId &&
      typeof source?.recordId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(source.recordId) &&
      source.jobId === source.recordId && typeof source.customerId === 'string' && !!source.customerId &&
      typeof source.staffId === 'string' && !!source.staffId && record?.customerId === source.customerId &&
      record?.staffId === source.staffId && Number.isFinite(Date.parse(String(payload.occurredAt)));
  }
  if (RECORD_EVENT_TYPES.has(payload.eventType)) return true;
  if (payload.eventType !== "directory.participant") return false;

  // Ordinary customer directory updates use this event type too. Only the
  // dedicated onboarding builder's identity is allowed through.
  const record = payload.record as Record<string, unknown> | undefined;
  const source = payload.source as Record<string, unknown> | undefined;
  const onboardingId = record?.onboardingId;
  return typeof onboardingId === "string" && Boolean(onboardingId.trim()) &&
    source?.recordId === onboardingId &&
    record?.customerId === `onboarding-${onboardingId}` &&
    payload.eventId === `bms-onboarding-${onboardingId}-r${source?.revision}`;
}

export function isCareplusOutboundBodyAllowed(rawBody: string, eventType?: string): boolean {
  try {
    const payload = JSON.parse(rawBody);
    return (!eventType || payload?.eventType === eventType) &&
      isCareplusOutboundPayloadAllowed(payload);
  } catch {
    return false;
  }
}


import type { CareplusStaffMappingRecord } from './types';
export function verifiedWorker(rows: CareplusStaffMappingRecord[], at:number, uid?:string, mapped?:string){
  const active=rows.filter(r=>r.status==='active');
  const hits=active.filter(r=>uid?r.bmsStaffUid===uid:r.careplusStaffId===mapped);
  const hit=hits[0];
  if(hits.length!==1||!hit.verifiedAt||hit.verifiedAt>at||!hit.verifiedBy||!hit.bmsStaffUid||!hit.careplusStaffId)return undefined;
  if(active.some(r=>r!==hit&&(r.bmsStaffUid===hit.bmsStaffUid||r.careplusStaffId===hit.careplusStaffId)))return undefined;
  return hit.careplusStaffId;
}
