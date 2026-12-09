import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/onboarding/server";
import { adminDb } from "@/lib/firebase/admin";
import { AI_USAGE_COLLECTION, getBusinessUsage } from "@/lib/ai/usage/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const validId = z.string().min(1).max(200).regex(/^[^/]+$/);

export async function GET(request: Request) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const cursor = new URL(request.url).searchParams.get("after");
  if (cursor && !validId.safeParse(cursor).success) return json({ ok: false, error: "Invalid cursor." }, 400);
  try {
    const base = adminDb.collection("businesses").orderBy(FieldPath.documentId()).limit(26);
    const page = await (cursor ? base.startAfter(cursor) : base).get();
    const businesses = page.docs.slice(0, 25);
    // Bound concurrency to avoid a burst of per-business ledger reads.
    const rows = [];
    for (let i = 0; i < businesses.length; i += 5) {
      rows.push(...await Promise.all(businesses.slice(i, i + 5).map(doc => getBusinessUsage(adminDb, doc.id, doc.data()))));
    }
    return json({ ok: true, rows, nextCursor: page.size > 25 ? businesses.at(-1)!.id : null });
  } catch {
    return json({ ok: false, error: "Could not load AI usage. Please retry." }, 503);
  }
}

const allowanceInput = z.object({ businessId: validId, allowanceMinutes: z.number().int().min(0).max(10_000_000).nullable() }).strict();
export async function PATCH(request: Request) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const raw = await request.text();
  if (raw.length > 2048) return json({ ok: false, error: "Invalid allowance." }, 400);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ ok: false, error: "Invalid allowance." }, 400); }
  const parsed = allowanceInput.safeParse(body);
  if (!parsed.success) return json({ ok: false, error: "Enter whole minutes between 0 and 10,000,000." }, 400);
  try {
    const { businessId, allowanceMinutes } = parsed.data;
    const account = adminDb.collection(AI_USAGE_COLLECTION).doc(businessId);
    const exists = await adminDb.runTransaction(async tx => {
      const business = await tx.get(adminDb.collection("businesses").doc(businessId));
      const old = await tx.get(account);
      if (!business.exists) return false;
      const change = { allowanceMinutes, updatedBy: auth.uid, updatedAt: FieldValue.serverTimestamp() };
      tx.set(account, change, { merge: true });
      tx.create(account.collection("allowance_history").doc(), { ...change, previousMinutes: old.get("allowanceMinutes") ?? null });
      return true;
    });
    if (!exists) return json({ ok: false, error: "Business not found." }, 404);
    const business = await adminDb.collection("businesses").doc(businessId).get();
    return json({ ok: true, usage: await getBusinessUsage(adminDb, businessId, business.data() ?? {}) });
  } catch {
    return json({ ok: false, error: "Could not save allowance." }, 503);
  }
}
