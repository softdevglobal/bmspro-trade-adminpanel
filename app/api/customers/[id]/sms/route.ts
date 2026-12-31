import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { CUSTOMER_COLLECTION } from "@/lib/customer/types";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { logAuditEvent } from "@/lib/audit/server";

export const runtime = "nodejs";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(id)) return NextResponse.json({ ok: false, error: "Contact not found." }, { status: 404 });
  const body = await request.json().catch(() => null) as { status?: unknown; evidence?: unknown; consentDate?: unknown } | null;
  const status = body?.status;
  const evidence = typeof body?.evidence === "string" ? body.evidence.trim().slice(0, 500) : "";
  const consentDate = typeof body?.consentDate === "string" ? body.consentDate.trim() : "";
  if (status !== "unknown" && status !== "granted" && status !== "denied") {
    return NextResponse.json({ ok: false, error: "Choose a valid consent status." }, { status: 400 });
  }
  if (status === "granted" && !isValidConsentDate(consentDate)) {
    return NextResponse.json({ ok: false, error: "Choose the date the customer agreed to commercial SMS." }, { status: 400 });
  }
  if (status === "granted" && evidence.length < 10) {
    return NextResponse.json({ ok: false, error: "Describe how this person agreed to commercial SMS (at least 10 characters)." }, { status: 400 });
  }
  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.get("registeredBusinessId") !== auth.businessId) {
    return NextResponse.json({ ok: false, error: "Contact not found." }, { status: 404 });
  }
  await ref.update({ smsConsent: status, smsConsentDate: status === "granted" ? consentDate : null, smsConsentEvidence: status === "granted" ? evidence : "", smsSuppressed: status === "denied", smsConsentUpdatedAt: FieldValue.serverTimestamp(), smsConsentUpdatedBy: auth.uid });
  await logAuditEvent({ businessId: auth.businessId, category: "customer", action: "customer.sms_consent_updated", actor: { uid: auth.uid, role: "owner", name: null, email: auth.email ?? null }, source: "admin_panel", summary: `Customer SMS consent set to ${status}`, targetId: id, metadata: { status } });
  return NextResponse.json({ ok: true });
}

function isValidConsentDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
