import { FieldPath, type QueryDocumentSnapshot } from "firebase-admin/firestore";

import { adminDb } from "@/lib/firebase/admin";
import { claimDeadline } from "@/lib/ndis/claims";
import { notifyBusinessOfNdisClaimDeadline } from "@/lib/notifications/server";
import { platformTodayIso } from "@/lib/platform/timezone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily in-portal reminders for 30, 60, 75, and 85 days, plus day 91 overdue. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  const active = ["DRAFT", "VALIDATED", "APPROVED", "EXPORT_PREPARED", "SUBMISSION_UNKNOWN", "SUBMITTED", "PENDING", "REVIEW", "REJECTED", "ACCEPTED", "PART_PAID"];
  let cursor: QueryDocumentSnapshot | undefined;
  let checked = 0;
  let notified = 0;
  const businessTimeZones = new Map<string, string | null>();
  try {
    while (true) {
      let query = adminDb.collectionGroup("ndis_claims").where("status", "in", active)
        .orderBy(FieldPath.documentId()).limit(200);
      if (cursor) query = query.startAfter(cursor) as typeof query;
      const page = await query.get();
      if (page.empty) break;
      for (const doc of page.docs) {
        cursor = doc;
        const claim = doc.data();
        const businessId = typeof claim.businessId === "string" ? claim.businessId : "";
        const serviceDate = typeof claim.serviceDate === "string" ? claim.serviceDate : "";
        const claimRef = typeof claim.claimRef === "string" ? claim.claimRef : "";
        if (!businessId || !serviceDate || !claimRef || serviceDate < "2026-12-01") continue;
        if (!businessTimeZones.has(businessId)) {
          const business = await adminDb.collection("businesses").doc(businessId).get();
          const timezone = business.get("timezone");
          businessTimeZones.set(businessId, typeof timezone === "string" ? timezone : null);
        }
        const today = platformTodayIso(new Date(), businessTimeZones.get(businessId));
        const deadline = claimDeadline(serviceDate, today);
        if (!deadline) continue;
        checked += 1;
        const thresholds = [30, 60, 75, 85].filter((value) => deadline.daysSinceDelivery >= value);
        if (deadline.overdue) thresholds.push(91);
        for (const threshold of thresholds) {
          if (await notifyBusinessOfNdisClaimDeadline({ businessId, claimId: doc.id, claimRef, serviceDate,
            daysRemaining: deadline.daysRemaining, threshold })) notified += 1;
        }
      }
      if (page.size < 200) break;
    }
    return Response.json({ ok: true, checked, notified });
  } catch (error) {
    console.error("[cron/ndis-claim-deadlines] Scan failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ ok: false, checked, notified }, { status: 500 });
  }
}
