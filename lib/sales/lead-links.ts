import "server-only";

import { FieldValue, Timestamp } from "firebase-admin/firestore";

import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";
import { adminDb } from "@/lib/firebase/admin";

import { SALES_EVENT_KEYS } from "./product-events";

/**
 * Links between Sales leads (in Command Center) and Trade businesses. The link lives on the business as
 * `salesLeadRef`. One lead has at most one business, and one business at most one lead. Only a super
 * admin can link by hand; a sign-up link sets it on the new business (lib/onboarding/server.ts).
 */
export class LeadLinkError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export type LinkedBusiness = {
  id: string;
  businessName: string;
  status: string;
  billingStatus: string;
  linkSource: "signup_link" | "manual" | "unknown";
  linkedAt: string | null;
  /** What Trade has sent to Sales for this link: sent, or queued for retry. */
  events: Partial<Record<"trial" | "paid" | "active", "sent" | "queued">>;
};

const BUSINESS_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const businesses = () => adminDb.collection("businesses");
const text = (value: unknown) => (typeof value === "string" ? value : "");

export function isBusinessId(value: unknown): value is string {
  return typeof value === "string" && BUSINESS_ID_PATTERN.test(value);
}

function summary(id: string, data: Record<string, unknown>): LinkedBusiness {
  const events: LinkedBusiness["events"] = {};
  const recorded = (data.salesEvents ?? {}) as Record<string, { status?: unknown } | undefined>;
  for (const key of Object.values(SALES_EVENT_KEYS)) {
    const status = recorded[key]?.status;
    if (status === "sent" || status === "queued") events[key] = status;
  }
  const source = data.salesLeadLinkSource;
  return {
    id,
    businessName: text(data.businessName) || "Unnamed business",
    status: text(data.status),
    billingStatus: text(data.billing_status),
    linkSource: source === "signup_link" || source === "manual" ? source : "unknown",
    linkedAt: data.salesLeadLinkedAt instanceof Timestamp ? data.salesLeadLinkedAt.toDate().toISOString() : null,
    events,
  };
}

export async function findLinkedBusiness(leadId: string): Promise<LinkedBusiness | null> {
  const snap = await businesses().where("salesLeadRef", "==", leadId).limit(1).get();
  const doc = snap.docs[0];
  return doc ? summary(doc.id, doc.data()) : null;
}

/**
 * Confirms the lead exists in Command Center, as the signed-in super admin (their own token), so a link can
 * only point at a lead they can see.
 */
export async function assertLeadExists(leadId: string, authorization: string): Promise<void> {
  let response: Response;
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    response = await fetch(`${base}/sales/trade/leads/${leadId}/timeline`, {
      method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000), headers: { Authorization: authorization },
    });
  } catch {
    throw new LeadLinkError(503, "SALES_UNAVAILABLE", "Cannot reach Command Center to check the lead. Try again.");
  }
  if (response.ok) return;
  const body = response.headers.get("content-type")?.includes("application/json") ? await response.json().catch(() => null) as { code?: unknown } | null : null;
  if (response.status === 404 && typeof body?.code === "string") throw new LeadLinkError(404, "LEAD_NOT_FOUND", "That lead no longer exists in Sales.");
  if (response.status === 401 || response.status === 403) throw new LeadLinkError(403, "SALES_FORBIDDEN", "Your account cannot open this lead in Sales.");
  throw new LeadLinkError(503, "SALES_UNAVAILABLE", "Command Center could not check the lead. Try again.");
}

/**
 * Links a business to a lead. Linking the same pair again changes nothing. With `replace`, a business linked
 * to another lead moves to this one (a super admin confirmed it, for example from an unmatched sales event);
 * the old lead keeps the stages it already reached, because a lead never moves back.
 */
export async function linkLeadToBusiness(
  leadId: string, businessId: string, actorUid: string, options: { replace?: boolean } = {},
): Promise<{ changed: boolean; replacedLeadRef: string | null; business: LinkedBusiness }> {
  const ref = businesses().doc(businessId);
  return adminDb.runTransaction(async (tx) => {
    const [snap, linked] = await Promise.all([tx.get(ref), tx.get(businesses().where("salesLeadRef", "==", leadId).limit(2))]);
    if (!snap.exists) throw new LeadLinkError(404, "BUSINESS_NOT_FOUND", "No Trade business has that id.");
    const data = snap.data() ?? {};
    if (linked.docs.some(doc => doc.id !== businessId)) throw new LeadLinkError(409, "LEAD_ALREADY_LINKED", "This lead is already linked to another business. Unlink it first.");
    if (data.salesLeadRef === leadId) return { changed: false, replacedLeadRef: null, business: summary(snap.id, data) };
    const previous = typeof data.salesLeadRef === "string" && data.salesLeadRef ? data.salesLeadRef : null;
    if (previous && !options.replace) {
      throw new LeadLinkError(409, "BUSINESS_ALREADY_LINKED", "This business is already linked to another lead. Unlink it there first, or confirm to move it to this lead.");
    }
    const now = Timestamp.now();
    // A new link starts with no events sent: the event ids include the lead, so the catch-up sends them fresh.
    tx.update(ref, { salesLeadRef: leadId, salesLeadLinkSource: "manual", salesLeadLinkedAt: now, salesLeadLinkedBy: actorUid, salesEvents: FieldValue.delete() });
    return { changed: true, replacedLeadRef: previous, business: summary(snap.id, { ...data, salesLeadRef: leadId, salesLeadLinkSource: "manual", salesLeadLinkedAt: now, salesEvents: {} }) };
  });
}

/** Removes the lead's link. Events already sent stay in Sales: a lead never moves back. */
export async function unlinkLead(leadId: string): Promise<boolean> {
  const snap = await businesses().where("salesLeadRef", "==", leadId).limit(5).get();
  if (snap.empty) return false;
  const batch = adminDb.batch();
  for (const doc of snap.docs) {
    batch.update(doc.ref, {
      salesLeadRef: FieldValue.delete(), salesLeadLinkSource: FieldValue.delete(), salesLeadLinkedAt: FieldValue.delete(),
      salesLeadLinkedBy: FieldValue.delete(), salesEvents: FieldValue.delete(),
    });
  }
  await batch.commit();
  return true;
}

/**
 * Businesses a super admin can pick from: the newest 200, filtered by name. Returns ids, names and states
 * only: never owner details.
 */
export async function searchBusinessesForLink(search: string): Promise<{ id: string; businessName: string; status: string; linked: boolean }[]> {
  const needle = search.trim().toLowerCase();
  if (isBusinessId(search.trim())) {
    const direct = await businesses().doc(search.trim()).get();
    if (direct.exists) {
      const data = direct.data() ?? {};
      return [{ id: direct.id, businessName: text(data.businessName) || "Unnamed business", status: text(data.status), linked: !!text(data.salesLeadRef) }];
    }
  }
  const snap = await businesses().orderBy("createdAt", "desc").limit(200).get();
  return snap.docs
    .map(doc => ({ id: doc.id, data: doc.data() }))
    .filter(({ data }) => !needle || text(data.businessName).toLowerCase().includes(needle))
    .slice(0, 20)
    .map(({ id, data }) => ({ id, businessName: text(data.businessName) || "Unnamed business", status: text(data.status), linked: !!text(data.salesLeadRef) }));
}

/** Names of Trade businesses for the unmatched sales events list, and whether each is linked to a lead. */
export async function businessesById(ids: string[]): Promise<Map<string, { businessName: string; linkedLeadRef: string | null }>> {
  const unique = [...new Set(ids.filter(isBusinessId))].slice(0, 100);
  const found = new Map<string, { businessName: string; linkedLeadRef: string | null }>();
  if (!unique.length) return found;
  const snaps = await adminDb.getAll(...unique.map(id => businesses().doc(id)));
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const data = snap.data() ?? {};
    found.set(snap.id, { businessName: text(data.businessName) || "Unnamed business", linkedLeadRef: text(data.salesLeadRef) || null });
  }
  return found;
}
