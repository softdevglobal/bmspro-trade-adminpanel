import { listSubscriptionPlans } from "@/lib/subscription-plans/server";
import { offerType } from "@/lib/subscription-plans/offers";
import { z } from "zod";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { AI_SUBSCRIPTION_PLANS_COLLECTION } from "@/lib/subscription-plans/types";
import { aiPackageFromPlan } from "@/lib/ai/usage/packages";
import { AiPackageError, cancelPendingAiPackage } from "@/lib/ai/usage/package-server";
import { getBusinessUsage } from "@/lib/ai/usage/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { aiLiveEnabled } from "@/lib/stripe/ai-live-config";
import { aiSandboxEnabled } from "@/lib/stripe/ai-sandbox-config";
import { AI_USAGE_COLLECTION } from "@/lib/ai/usage/collections";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  try {
    const [business, catalog] = await Promise.all([
      adminDb.collection("businesses").doc(auth.businessId).get(),
      adminDb.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).select("name", "offerType", "aiMinutes", "billingCycle", "description", "color", "active", "hidden", "price").get(),
    ]);
    if (!business.exists) return json({ ok: false, error: "Business not found." }, 404);
    const packages = catalog.docs.flatMap(doc => { const pkg = aiPackageFromPlan(doc.id, doc.data()); return pkg ? [pkg] : []; })
      .sort((a, b) => a.minutes - b.minutes || a.validityDays - b.validityDays || a.name.localeCompare(b.name));
    // A listed test business on the live site pays with a test card even when live payments are on.
    const testBusiness = process.env.NODE_ENV === "production" && aiSandboxEnabled(auth.businessId);
    const live = aiLiveEnabled() && !testBusiness;
    const sandbox = !live && aiSandboxEnabled(auth.businessId);
    const checkoutAvailable = live || sandbox;
    const account = (await adminDb.collection(AI_USAGE_COLLECTION).doc(auth.businessId).get()).data();
    const prices = checkoutAvailable ? Object.fromEntries(catalog.docs.map(doc => [doc.id, { price: doc.data().price, billingCycle: doc.data().billingCycle }])) : undefined;
    const businessData = business.data() ?? {};
    const existing = businessData.softwareUpgrade?.status === "active" ? businessData.softwareUpgrade.planId
      : businessData.stripeSubscriptionId && businessData.stripeSubscriptionId !== account?.sandboxBilling?.subscriptionId && offerType(businessData.plan ?? {}) !== "ai_agent"
        ? businessData.planId : null;
    const softwareOptions = checkoutAvailable && (account?.liveBilling?.status === "active" || (sandbox && account?.sandboxBilling?.status === "active"))
      ? (await listSubscriptionPlans({ includeInactive: false, includeHidden: false })).filter(plan => offerType(plan) !== "ai_agent" && (!existing || existing === plan.id)).map(plan => ({ id: plan.id, label: plan.name + " · " + plan.priceLabel, existing: Boolean(existing) })) : [];
    return json({ ok: true, packages, softwareOptions, scheduledSwitch: account?.cancellation?.status === "scheduled" ? { name: account.cancellation.name, effectiveAt: account.cancellation.effectiveAt } : null, prices, paymentRequired: !checkoutAvailable, sandbox, billingStatus: (sandbox ? account?.sandboxBilling?.status : account?.liveBilling?.status) ?? null, usage: await getBusinessUsage(adminDb, auth.businessId, business.data()!) });
  } catch {
    return json({ ok: false, error: "Could not load AI packages. Please retry." }, 503);
  }
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("select"), packageId: z.string().min(1).max(128).regex(/^[^/]+$/).refine(id => ![".", ".."].includes(id)), expectedMinutes: z.number().int().min(0).max(10_000_000), expectedValidityDays: z.union([z.literal(7), z.literal(28)]) }).strict(),
  z.object({ action: z.literal("cancel_pending") }).strict(),
]);

export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  try {
    const raw = await request.text();
    if (raw.length > 2048) return json({ ok: false, error: "Invalid package request." }, 400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ ok: false, error: "Invalid package request." }, 400); }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return json({ ok: false, error: "Choose an available package." }, 400);
    if (parsed.data.action === "select") return json({ ok: false, error: "AI package activation requires checkout. Contact support while payment setup is unavailable." }, 409);
    if (!await consumeRateLimits([{ key: `ai-package-select:${auth.uid}`, limit: 12, windowMs: 60_000 }])) return json({ ok: false, error: "Too many package changes. Wait a minute and retry." }, 429);
    const now = Date.now();
    const outcome = await cancelPendingAiPackage(adminDb, auth.businessId, auth.uid, now);
    const business = await adminDb.collection("businesses").doc(auth.businessId).get();
    return json({ ok: true, outcome, usage: await getBusinessUsage(adminDb, auth.businessId, business.data() ?? {}, now) });
  } catch (error) {
    if (error instanceof AiPackageError) return json({ ok: false, error: error.message }, error.status);
    return json({ ok: false, error: "The package change could not be confirmed. Refresh to check your current package before retrying." }, 503);
  }
}
