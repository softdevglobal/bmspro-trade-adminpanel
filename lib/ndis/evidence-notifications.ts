/** Push type the mobile app opens as the returned visit's job. */
export const EVIDENCE_RETURNED_PUSH_TYPE = "ndis_visit_evidence_returned";

export type EvidenceReturnedPush = {
  uid: string;
  title: string;
  body: string;
  data: Record<string, string>;
};

/**
 * The push to the assigned worker when a supervisor returns their visit
 * record. Lock-screen safe: it names no participant, task, answer or reason;
 * the worker sees what to change in the app after signing in. None when the
 * visit has no assigned worker, or the worker returned it themselves.
 */
export function evidenceReturnedPush(input: {
  jobId: string;
  workerUid: string | null | undefined;
  reviewerUid: string;
}): EvidenceReturnedPush | null {
  const uid = input.workerUid?.trim();
  if (!uid || uid === input.reviewerUid) return null;
  return {
    uid,
    title: "Visit record returned",
    body: "A visit record needs your changes. Open BMS Pro Trade to see what to fix.",
    data: {
      type: EVIDENCE_RETURNED_PUSH_TYPE,
      bookingId: input.jobId,
      audience: "staff",
      targetUid: uid,
    },
  };
}
