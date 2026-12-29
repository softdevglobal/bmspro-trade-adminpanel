import {
  logPasswordChanged,
  resolveAuditIdentityForUid,
} from "@/lib/audit/action-logs";
import { adminAuth, adminDb } from "@/lib/firebase/admin";
import { assertBusinessActive } from "@/lib/onboarding/business-status";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

async function requireStaffUser(request: Request) {
  const authHeader = request.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return { ok: false as const, status: 401, error: "Missing authorization header." };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(match[1], true);
    const businessId =
      typeof decoded.businessId === "string" ? decoded.businessId : null;
    const role = decoded.role;

    if (!businessId || role !== "staff") {
      return { ok: false as const, status: 403, error: "Staff access required." };
    }

    const profile = await adminDb.collection("users").doc(decoded.uid).get();
    const data = profile.data();
    if (!profile.exists || data?.businessId !== businessId || data?.role !== "staff" ||
        data?.disabled === true || data?.suspended === true || data?.isActive === false ||
        ["inactive", "disabled", "suspended"].includes(String(data?.status ?? ""))) {
      return { ok: false as const, status: 403, error: "Staff access is unavailable." };
    }
    const businessDenied = await assertBusinessActive(businessId);
    if (businessDenied) return { ok: false as const, status: businessDenied.status, error: businessDenied.error };

    return {
      ok: true as const,
      uid: decoded.uid,
      businessId,
    };
  } catch {
    return { ok: false as const, status: 401, error: "Invalid or expired session." };
  }
}

/** Staff still using the admin-assigned temporary password. */
export async function POST(request: Request) {
  const auth = await requireStaffUser(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  const ref = adminDb.collection("users").doc(auth.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json(
      { ok: false, error: "Staff profile not found." },
      { status: 404 },
    );
  }

  const data = snap.data();
  if (data?.businessId !== auth.businessId || data?.role !== "staff") {
    return NextResponse.json(
      { ok: false, error: "Staff profile not found." },
      { status: 404 },
    );
  }

  await ref.update({
    mustChangePassword: true,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return NextResponse.json({ ok: true, mustChangePassword: true });
}

/** Staff completed their first password change. */
export async function PATCH(request: Request) {
  const auth = await requireStaffUser(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  const ref = adminDb.collection("users").doc(auth.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json(
      { ok: false, error: "Staff profile not found." },
      { status: 404 },
    );
  }

  const data = snap.data();
  if (data?.businessId !== auth.businessId || data?.role !== "staff") {
    return NextResponse.json(
      { ok: false, error: "Staff profile not found." },
      { status: 404 },
    );
  }

  const body = await request.json().catch(() => null);
  if (typeof body?.newPassword !== "string" || body.newPassword.length < 12 || body.newPassword.length > 128) {
    return NextResponse.json({ error: "Provide a new password of 12–128 characters." }, { status: 400 });
  }
  await adminAuth.updateUser(auth.uid, { password: body.newPassword });
  await adminAuth.revokeRefreshTokens(auth.uid);
  await ref.update({
    mustChangePassword: false,
    passwordChangedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const identity = await resolveAuditIdentityForUid(auth.uid);
  await logPasswordChanged({
    uid: auth.uid,
    email: identity.email,
    name: identity.name,
    role: "staff",
    businessId: auth.businessId,
    source: "admin_panel",
    method: "first_login",
  });

  return NextResponse.json({ ok: true, mustChangePassword: false });
}
