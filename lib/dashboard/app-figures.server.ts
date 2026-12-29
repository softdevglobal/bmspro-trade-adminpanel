import "server-only";

import { adminDb } from "@/lib/firebase/admin";
import { countReads } from "@/lib/server-timing";
import { computeAppDashboardFigures, type AppDashboardFigures } from "@/lib/dashboard/app-figures";

/** The fields the figures use; nothing else (line items, notes, addresses, PDFs) is read out. */
const INVOICE_FIELDS = ["status", "finalPriceAud", "invoiceDate", "serviceTitle", "serviceName", "customRequest", "customer", "customerEmail", "clientEmail", "customerUid", "client"];
const JOB_FIELDS = ["status", "quotation", "assignedTo", "staffId", "staffAuthUid", "serviceTitle", "serviceName", "customRequest", "customer", "customerEmail", "clientEmail", "customerUid", "client"];

/** Team members counted as capacity for utilisation (Trade roles, and the older app's names). */
const TEAM_ROLES = ["owner", "staff", "salon_owner", "salon_staff", "salon_branch_admin"];

/**
 * Only sent invoices and completed jobs are read (the figures count nothing else), by the
 * (businessId, status) indexes. The phone used to download every invoice and the newest 80 jobs.
 */
export async function getAppDashboardFigures(businessId: string, today: string): Promise<AppDashboardFigures> {
  const [invoices, jobs, staffCount] = await Promise.all([
    adminDb.collection("invoices").where("businessId", "==", businessId).where("status", "==", "sent")
      .select(...INVOICE_FIELDS).get(),
    adminDb.collection("jobs").where("businessId", "==", businessId).where("status", "==", "completed")
      .select(...JOB_FIELDS).get(),
    adminDb.collection("users").where("businessId", "==", businessId).where("role", "in", TEAM_ROLES)
      .count().get()
      .then((result) => result.data().count)
      .catch((error: unknown) => {
        console.error("[dashboard] team count failed", error instanceof Error ? error.message : "unknown");
        return 0;
      }),
  ]);
  countReads(Math.max(1, invoices.size + jobs.size));
  return computeAppDashboardFigures({
    invoices: invoices.docs.map((doc) => doc.data() ?? {}),
    jobs: jobs.docs.map((doc) => doc.data() ?? {}),
    staffCount,
    today,
  });
}
