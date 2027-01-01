import type { CareplusOutboxRecord } from "@/lib/integrations/careplus/types";

export function summarizeCareplusOutbox(rows: CareplusOutboxRecord[]): {
  pending: number;
  awaiting: number;
  applied: number;
  rejected: number;
} {
  return rows.reduce(
    (counts, row) => {
      if (row.status === "pending" || row.status === "retry") counts.pending += 1;
      if (
        row.status === "awaiting_receipt" ||
        row.processingStatus === "pending_mapping" ||
        row.processingStatus === "accepted" ||
        row.processingStatus === "received"
      ) {
        counts.awaiting += 1;
      }
      if (
        row.processingStatus === "applied" ||
        row.processingStatus === "pending_review" ||
        row.processingStatus === "processed"
      ) {
        counts.applied += 1;
      }
      if (
        row.status === "failed" ||
        row.processingStatus === "rejected" ||
        row.processingStatus === "correction_required"
      ) {
        counts.rejected += 1;
      }
      return counts;
    },
    { pending: 0, awaiting: 0, applied: 0, rejected: 0 },
  );
}

/**
 * What a screen says under a CarePlus list that is not the whole list
 * (R01 page 30: no silent cap). Null when the server says every record is
 * shown, or an older server sent no answer.
 */
export function careplusOutboxListNote(
  shown: number,
  total: number | null | undefined,
  complete: boolean | null | undefined,
): string | null {
  if (complete !== false) return null;
  const counts = "The counts cover only the records shown.";
  if (typeof total === "number" && total > shown) {
    return `Showing ${shown} of ${total} records. Records that need action are listed first. ${counts}`;
  }
  return `Part of the list could not be read, so some records may be missing. ${counts}`;
}
