import "server-only";

import type Stripe from "stripe";

import { getStripe } from "@/lib/stripe/client";

/**
 * Stripe raises the next renewal invoice at the period end and charges it about an hour later.
 * One day of slack keeps the dashboard open while that payment is collected.
 */
export const RENEWAL_SLACK_MS = 24 * 60 * 60 * 1000;

/** Access end for a paid subscription invoice: the end of the period it pays for, plus slack. */
export function periodEndFromInvoice(invoice: Stripe.Invoice): number | null {
  const ends = (invoice.lines?.data ?? [])
    .map((line) => line.period?.end)
    .filter((end): end is number => typeof end === "number" && Number.isFinite(end));
  return ends.length ? Math.max(...ends) * 1000 + RENEWAL_SLACK_MS : null;
}

/** Access end for a subscription from Stripe's current period, plus slack. Null when it cannot be read. */
export async function subscriptionPeriodEndMs(
  subscriptionId: string,
): Promise<number | null> {
  try {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    const ends = subscription.items.data
      .map((item) => item.current_period_end)
      .filter((end): end is number => typeof end === "number" && Number.isFinite(end));
    return ends.length ? Math.max(...ends) * 1000 + RENEWAL_SLACK_MS : null;
  } catch {
    return null;
  }
}

/** Statuses of a subscription that is still open but not being paid. */
const UNPAID_STATUSES: ReadonlySet<Stripe.Subscription.Status> = new Set([
  "past_due",
  "unpaid",
  "incomplete",
]);

/**
 * After "Pay & renew" starts a new subscription, the old unpaid one would keep retrying its
 * failed invoice and charge the customer twice. Cancel it (Stripe then stops collecting its
 * open invoices). A paid, active old subscription is left alone and only logged.
 */
export async function cancelReplacedUnpaidSubscription(input: {
  businessId: string;
  previousSubscriptionId: string | null;
  currentSubscriptionId: string;
}): Promise<void> {
  const previous = input.previousSubscriptionId?.trim();
  if (!previous || previous === input.currentSubscriptionId) return;
  try {
    const stripe = getStripe();
    const old = await stripe.subscriptions.retrieve(previous);
    if (UNPAID_STATUSES.has(old.status)) {
      await stripe.subscriptions.cancel(previous);
      console.info("[stripe] canceled the replaced unpaid subscription", {
        businessId: input.businessId,
      });
    } else if (old.status === "active" || old.status === "trialing") {
      console.warn("[stripe] business has two live subscriptions; check for double billing", {
        businessId: input.businessId,
      });
    }
  } catch (error) {
    console.error("[stripe] could not check the replaced subscription", {
      businessId: input.businessId,
      reason: error instanceof Error ? error.name : "unknown",
    });
  }
}

/** Another live subscription of the same customer for this business, if one exists. */
export async function findReplacementSubscription(input: {
  businessId: string;
  customerId: string | null;
  endedSubscriptionId: string;
}): Promise<string | null> {
  if (!input.customerId) return null;
  const list = await getStripe().subscriptions.list({
    customer: input.customerId,
    status: "active",
    limit: 10,
  });
  const replacement = list.data.find(
    (subscription) =>
      subscription.id !== input.endedSubscriptionId &&
      subscription.metadata?.businessId === input.businessId,
  );
  return replacement?.id ?? null;
}
