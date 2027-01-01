import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { AI_USAGE_COLLECTION } from "@/lib/ai/usage/collections";
import { aiSandboxEnabled, getAiSandboxStripe } from "@/lib/stripe/ai-sandbox-config";
import { getAiLiveStripe } from "@/lib/stripe/ai-live-config";
import { getStripe } from "@/lib/stripe/client";
import { getSubscriptionPlanById, buildTenantSubscriptionFields } from "@/lib/subscription-plans/server";
import { offerType } from "@/lib/subscription-plans/offers";
import { countBusinessStaff } from "@/lib/subscription-plans/tenant-subscription";
import { consumeRateLimits } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
const fail = (error: string, status = 409) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  const input = await request.json().catch(() => null);
  if (typeof input?.planId !== "string" || !/^[^/]{1,128}$/.test(input.planId)) return fail("Choose a software plan.", 400);
  if (!await consumeRateLimits([{ key: `ai-cancel:${auth.uid}`, limit: 6, windowMs: 60000 }])) return fail("Wait before retrying.", 429);
  const ref = adminDb.collection(AI_USAGE_COLLECTION).doc(auth.businessId);
  try {
    const [businessDoc, accountDoc, plan, staff] = await Promise.all([
      adminDb.collection("businesses").doc(auth.businessId).get(), ref.get(),
      getSubscriptionPlanById(input.planId), countBusinessStaff(auth.businessId),
    ]);
    const business = businessDoc.data();
    const account = accountDoc.data();
    if (!business || business.ownerUid !== auth.uid) return fail("Business owner access required.", 403);
    if (!plan || !plan.active || plan.hidden || offerType(plan) === "ai_agent") return fail("Choose an available software plan.");
    if (plan.staff >= 0 && staff > plan.staff) return fail(`This plan allows ${plan.staff} staff. Your team currently has ${staff}.`);
    const live = Boolean(account?.liveBilling?.subscriptionId && account.liveBilling.status === "active");
    const id = live ? account?.liveBilling?.subscriptionId : account?.sandboxBilling?.subscriptionId;
    if (!id) return fail("No paid AI subscription was found.");
    if (!live && !aiSandboxEnabled(auth.businessId)) return fail("AI test payments are not available for this business.", 403);
    const stripe = live ? getAiLiveStripe() : getAiSandboxStripe();
    const sub = await stripe.subscriptions.retrieve(id);
    if (sub.livemode !== live || sub.metadata.businessId !== auth.businessId || sub.metadata.ownerUid !== auth.uid || sub.metadata.type !== (live ? "ai_live" : "ai_sandbox")) return fail("AI subscription ownership mismatch.", 403);
    const item = sub.items.data[0];
    const end = item?.current_period_end;
    if (!end || sub.items.data.length !== 1 || sub.status !== "active" || account?.packageEnrollment?.period.end !== end * 1000) return fail("Refresh after your paid period has been verified.");
    const existing = business.softwareUpgrade?.subscriptionId ? { id: business.softwareUpgrade.subscriptionId, planId: business.softwareUpgrade.planId } :
      business.stripeSubscriptionId && business.stripeSubscriptionId !== id ? { id: business.stripeSubscriptionId, planId: business.planId } : null;
    if (existing) {
      if (existing.planId !== plan.id) return fail("Select your existing paid software plan to continue without a second subscription.");
      const software = await getStripe().subscriptions.retrieve(existing.id);
      if (software.metadata.businessId !== auth.businessId || software.status !== "active" || software.cancel_at_period_end) return fail("Your existing software subscription must be active.");
    }
    const fields = buildTenantSubscriptionFields(plan);
    const key = `transition-${id}-${end}`;
    const state = { subscriptionId: id, planId: plan.id, name: plan.name, effectiveAt: end * 1000,
      existingId: existing?.id ?? null, plan: fields.business.plan, cents: Math.round(plan.price * 100), staff: plan.staff, days: plan.validityDays };
    const previous = await adminDb.runTransaction(async tx => {
      const prior = (await tx.get(ref)).data()?.cancellation;
      if (prior?.subscriptionId === id && prior.planId && prior.planId !== plan.id) throw new Error("A different switch has already been requested.");
      if (prior?.subscriptionId === id && prior.planId) return prior;
      tx.update(ref, { cancellation: { ...state, status: "preparing" } });
      return { ...state, status: "preparing" };
    });
    if (previous.status !== "scheduled") {
      if (existing) {
        await stripe.subscriptions.update(id, { cancel_at_period_end: true }, { idempotencyKey: key });
      } else {
        const product = await stripe.products.create({ name: previous.name }, { idempotencyKey: key + "-product" });
        const schedule = await stripe.subscriptionSchedules.create({ from_subscription: id }, { idempotencyKey: key + "-schedule" });
        await stripe.subscriptionSchedules.update(schedule.id, {
          end_behavior: "release", proration_behavior: "none", phases: [
            { start_date: schedule.phases[0].start_date, end_date: end, items: [{ price: item.price.id, quantity: 1 }], proration_behavior: "none" },
            { start_date: end, metadata: { type: "software_continuation", businessId: auth.businessId, ownerUid: auth.uid }, items: [{ quantity: 1, price_data: {
              product: product.id, currency: "aud", unit_amount: previous.cents, recurring: { interval: "day", interval_count: previous.days },
            } }], proration_behavior: "none" },
          ],
        }, { idempotencyKey: key + "-phases" });
      }
      await ref.update({ "cancellation.status": "scheduled" });
    }
    return Response.json({ ok: true, effectiveAt: end * 1000 });
  } catch { return fail("Could not confirm the switch. Retry the same software plan.", 503); }
}
