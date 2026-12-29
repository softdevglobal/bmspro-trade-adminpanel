import "server-only";
import { randomUUID } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { AI_SUBSCRIPTION_PLANS_COLLECTION } from "@/lib/subscription-plans/types";
import { AI_USAGE_COLLECTION } from "./collections";
import { countReads } from "@/lib/server-timing";
import { usagePeriod } from "./calculation";
import { aiPackageFromPlan, renewAiPackage, selectAiPackage, type AiPackageEnrollment } from "./packages";

type Account = Record<string, unknown> & { packageEnrollment?: AiPackageEnrollment };
export class AiPackageError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

function history(tx: Transaction, ref: DocumentReference, action: string, enrollment: AiPackageEnrollment | null, actor: string, now: number) {
  tx.create(ref.collection("package_history").doc(randomUUID()), { action, enrollment, actor, at: now });
}

/** Reads only; callers must finish all transaction reads before committing this result. */
async function advance(db: Firestore, tx: Transaction, enrollment: AiPackageEnrollment, now: number) {
  if (now < enrollment.period.end) return enrollment;
  const current = (await tx.get(db.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).doc(enrollment.package.id))).data();
  const pending = enrollment.pending
    ? (await tx.get(db.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).doc(enrollment.pending.id))).data()
    : null;
  const availablePending = pending && enrollment.pending ? aiPackageFromPlan(enrollment.pending.id, pending) : null;
  // Archiving a catalogue entry prevents new selection but does not revoke an
  // existing business's allowance. Catalogue edits apply only at renewal.
  const availableCurrent = current ? aiPackageFromPlan(enrollment.package.id, current) : null;
  return renewAiPackage(enrollment, availablePending ?? availableCurrent ?? enrollment.package, now);
}

function commitRenewal(tx: Transaction, ref: DocumentReference, old: AiPackageEnrollment, next: AiPackageEnrollment, override: unknown, now: number) {
  tx.set(ref.collection("periods").doc(String(old.period.start)), { ...old, adminOverrideMinutes: override ?? null, closedAt: now });
  history(tx, ref, "renewed", next, "system", now);
}

/** Lazy, atomic renewal on reads/selection. No cron or billing-system changes. */
export async function getAiPackageAccount(db: Firestore, businessId: string, now: number): Promise<Account> {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId);
  const initial = (await ref.get()).data() as Account | undefined;
  countReads(1);
  if (initial?.sandboxBilling || initial?.liveBilling || initial?.enrolledVia !== "onboarding_subscription" || !initial?.packageEnrollment || now < initial.packageEnrollment.period.end) return initial ?? {};
  return db.runTransaction(async tx => {
    const account = (await tx.get(ref)).data() as Account | undefined ?? {};
    if (account.sandboxBilling || account.liveBilling || account.enrolledVia !== "onboarding_subscription") return account;
    const old = account.packageEnrollment;
    if (!old || now < old.period.end) return account;
    const next = await advance(db, tx, old, now);
    commitRenewal(tx, ref, old, next, account.allowanceMinutes, now);
    tx.set(ref, { packageEnrollment: next, updatedAt: now }, { merge: true });
    return { ...account, packageEnrollment: next };
  });
}

/** The chosen onboarding subscription already contains the software bundle;
 * initialize its AI allowance once rather than asking the owner to buy/select
 * another software package. Live permissions remain separate. */
export async function initializeOnboardingAiPackage(db: Firestore, businessId: string, now: number) {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId);
  await db.runTransaction(async tx => {
    const account = (await tx.get(ref)).data() as Account | undefined;
    if (account?.packageEnrollment) return;
    const business = (await tx.get(db.collection("businesses").doc(businessId))).data();
    const raw = business?.plan;
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return;
    const pkg = aiPackageFromPlan(raw.id, raw);
    if (!pkg || !business) return;
    const enrollment = selectAiPackage(null, pkg, usagePeriod(business, now)).enrollment;
    tx.set(ref, { packageEnrollment: enrollment, enrolledVia: "onboarding_subscription", updatedAt: now }, { merge: true });
    history(tx, ref, "onboarding_activated", enrollment, "system", now);
  });
}

export async function activateAiPackage(db: Firestore, businessId: string, ownerUid: string, packageId: string, now = Date.now(), expected?: { minutes: number; validityDays: number }) {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId);
  return db.runTransaction(async tx => {
    const business = (await tx.get(db.collection("businesses").doc(businessId))).data();
    if (!business || business.ownerUid !== ownerUid) throw new AiPackageError("Business owner access required.", 403);
    const account = ((await tx.get(ref)).data() ?? {}) as Account;
    if (account.sandboxBilling) throw new AiPackageError("Manage this AI sandbox subscription through Stripe.", 409);
    const plan = (await tx.get(db.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).doc(packageId))).data();
    const target = plan ? aiPackageFromPlan(packageId, plan) : null;
    if (!target) throw new AiPackageError("This AI package is no longer available. Refresh and choose another.", 409);
    if (expected && (expected.minutes !== target.minutes || expected.validityDays !== target.validityDays)) throw new AiPackageError("This AI package changed since you opened the page. Refresh and review its allowance before activating.", 409);
    const old = account.packageEnrollment ?? null;
    const current = old ? await advance(db, tx, old, now) : null;
    const selected = selectAiPackage(current, target, usagePeriod(business, now));
    if (old && current && old.period.start !== current.period.start) commitRenewal(tx, ref, old, current, account.allowanceMinutes, now);
    if (selected.outcome !== "unchanged") history(tx, ref, selected.outcome, selected.enrollment, ownerUid, now);
    tx.set(ref, { packageEnrollment: selected.enrollment, updatedAt: now }, { merge: true });
    return { outcome: selected.outcome, enrollment: selected.enrollment };
  });
}

export async function cancelPendingAiPackage(db: Firestore, businessId: string, ownerUid: string, now = Date.now()) {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId);
  return db.runTransaction(async tx => {
    const business = (await tx.get(db.collection("businesses").doc(businessId))).data();
    if (!business || business.ownerUid !== ownerUid) throw new AiPackageError("Business owner access required.", 403);
    const account = ((await tx.get(ref)).data() ?? {}) as Account;
    if (account.sandboxBilling) throw new AiPackageError("Manage this AI sandbox subscription through Stripe.", 409);
    const old = account.packageEnrollment;
    if (!old) return "unchanged";
    const current = await advance(db, tx, old, now);
    if (old.period.start !== current.period.start) {
      commitRenewal(tx, ref, old, current, account.allowanceMinutes, now);
      tx.set(ref, { packageEnrollment: current, updatedAt: now }, { merge: true });
      return "renewed";
    }
    if (!current.pending) return "unchanged";
    const next = { ...current, pending: null };
    tx.set(ref, { packageEnrollment: next, updatedAt: now }, { merge: true });
    history(tx, ref, "pending_cancelled", next, ownerUid, now);
    return "cancelled";
  });
}
