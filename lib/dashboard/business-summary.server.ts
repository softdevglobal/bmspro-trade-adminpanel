import "server-only";

import { adminDb } from "@/lib/firebase/admin";

const JOBS = "jobs";
const INVOICES = "invoices";

async function countForBusiness(collection: string, businessId: string, status: string) {
  const result = await adminDb.collection(collection)
    .where("businessId", "==", businessId)
    .where("status", "==", status)
    .count()
    .get();
  return result.data().count;
}

/** Compact dashboard counts computed by Firestore without transferring source records. */
export async function getBusinessDashboardSummary(businessId: string) {
  const [jobsAwaiting, jobsScheduled, jobsOngoing, jobsCompleted, jobsCancelled,
    invoicesDraft, invoicesSent, invoicesPaid, invoicesCancelled] = await Promise.all([
    countForBusiness(JOBS, businessId, "awaiting"),
    countForBusiness(JOBS, businessId, "scheduled"),
    countForBusiness(JOBS, businessId, "ongoing"),
    countForBusiness(JOBS, businessId, "completed"),
    countForBusiness(JOBS, businessId, "cancelled"),
    countForBusiness(INVOICES, businessId, "draft"),
    countForBusiness(INVOICES, businessId, "sent"),
    countForBusiness(INVOICES, businessId, "paid"),
    countForBusiness(INVOICES, businessId, "cancelled"),
  ]);

  return {
    jobs: { awaiting: jobsAwaiting, scheduled: jobsScheduled, ongoing: jobsOngoing,
      completed: jobsCompleted, cancelled: jobsCancelled },
    invoices: { draft: invoicesDraft, sent: invoicesSent, paid: invoicesPaid,
      cancelled: invoicesCancelled },
    generatedAt: new Date().toISOString(),
  };
}
