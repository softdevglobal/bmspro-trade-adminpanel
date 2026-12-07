import "server-only";

import { Timestamp } from "firebase-admin/firestore";

import { adminDb } from "@/lib/firebase/admin";

import {
  parseLeadRef, reportSalesEvent, SALES_EVENT_KEYS, salesEventId, salesEventsConfig,
  type SalesEventResult, type SalesEventType,
} from "./product-events";

/**
 * Connects Trade's account and billing moments to the signed sales events in product-events.ts.
 * A business is linked to a Sales lead by `salesLeadRef` (from its sign-up link, or set by a super admin).
 * What was sent is kept on the business under `salesEvents.<trial|paid|active>`, so each event goes once
 * per link. Nothing here ever throws to its caller: activation and the Stripe webhook must not fail because
 * of Sales.
 */
type BusinessData = Record<string, unknown>;

const toDate = (value: unknown): Date | null => (value instanceof Timestamp ? value.toDate() : null);

function alreadyRecorded(data: BusinessData, type: SalesEventType): boolean {
  const events = data.salesEvents;
  return !!events && typeof events === "object" && SALES_EVENT_KEYS[type] in events;
}

async function emit(businessId: string, data: BusinessData, type: SalesEventType, occurredAt: Date): Promise<SalesEventResult | "already_sent" | "not_linked"> {
  const leadRef = parseLeadRef(data.salesLeadRef);
  if (!leadRef) return "not_linked";
  if (alreadyRecorded(data, type)) return "already_sent";
  const result = await reportSalesEvent({ type, businessId, leadRef, occurredAt });
  if (result === "sent" || result === "queued") {
    await adminDb.collection("businesses").doc(businessId).update({
      [`salesEvents.${SALES_EVENT_KEYS[type]}`]: { eventId: salesEventId(type, businessId, leadRef), status: result, at: Timestamp.now() },
    });
  }
  return result;
}

async function readBusiness(businessId: string): Promise<BusinessData | null> {
  const snap = await adminDb.collection("businesses").doc(businessId).get();
  return snap.exists ? (snap.data() ?? {}) : null;
}

const onFreeTrial = (data: BusinessData) => data.hasFreeTrial === true && toDate(data.trial_start) !== null;

/** After an owner activates their account: trial.started, when the business is on a free trial. */
export async function salesEventOnOwnerActivated(businessId: string): Promise<void> {
  if (!salesEventsConfig().enabled) return;
  try {
    const data = await readBusiness(businessId);
    if (data && onFreeTrial(data)) await emit(businessId, data, "trial.started", new Date());
  } catch {
    console.warn("[sales-events] Could not record the trial start");
  }
}

/**
 * After Stripe pays a subscription invoice: the first invoice (subscription_create) means paid, the first
 * renewal (subscription_cycle) means active. Later renewals find `salesEvents.active` and send nothing.
 */
export async function salesEventOnInvoicePaid(businessId: string, billingReason: string | null): Promise<void> {
  const type: SalesEventType | null = billingReason === "subscription_create" ? "subscription.paid" : billingReason === "subscription_cycle" ? "account.active" : null;
  if (!type || !salesEventsConfig().enabled) return;
  try {
    const data = await readBusiness(businessId);
    if (data) await emit(businessId, data, type, new Date());
  } catch {
    console.warn("[sales-events] Could not record a subscription payment", { type });
  }
}

export type CatchUpResult = Record<"trial" | "paid" | "active", SalesEventResult | "already_sent" | "not_linked" | "not_yet">;

/**
 * After a super admin links an existing business to a lead: sends what already happened, in order, from
 * the business and its paid Stripe invoices. Command Center moves a lead forward only, so a late or repeated
 * event changes nothing.
 */
export async function catchUpSalesEvents(businessId: string): Promise<CatchUpResult> {
  const result: CatchUpResult = { trial: "not_yet", paid: "not_yet", active: "not_yet" };
  if (!salesEventsConfig().enabled) return { trial: "disabled", paid: "disabled", active: "disabled" };
  const data = await readBusiness(businessId);
  if (!data) return result;
  const trialStart = toDate(data.trial_start);
  if (onFreeTrial(data) && trialStart && data.emailVerificationPending !== true) {
    result.trial = await emit(businessId, data, "trial.started", trialStart);
  }
  // Only paid invoices are recorded in stripe_processed_invoices (see lib/stripe/webhook-handlers.ts).
  const invoices = await adminDb.collection("stripe_processed_invoices").where("businessId", "==", businessId).limit(100).get();
  const earliest = (reason: string) => invoices.docs
    .filter(doc => doc.data().billingReason === reason)
    .map(doc => toDate(doc.data().processedAt))
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const firstPaid = earliest("subscription_create");
  const hasSubscription = data.billing_status === "active" && typeof data.stripeSubscriptionId === "string" && data.stripeSubscriptionId.length > 0;
  if (firstPaid || hasSubscription) result.paid = await emit(businessId, data, "subscription.paid", firstPaid ?? new Date());
  const firstRenewal = earliest("subscription_cycle");
  if (firstRenewal) result.active = await emit(businessId, data, "account.active", firstRenewal);
  return result;
}
