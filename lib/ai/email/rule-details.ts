import "server-only";

import { Timestamp, type DocumentData } from "firebase-admin/firestore";

import type { ActionDeps } from "./actions/context";
import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import { detailsPrefill, parseCardDetails, type ConfirmedDetails } from "./details";
import { suggestFreeSessions } from "./free-sessions";
import { chooseOffered } from "./time-choice";
import { EMAIL_SETTINGS_COLLECTION } from "./settings";
import type { EmailActionKind, EmailTriageResult } from "./types";
import type { InspectionRequestInput } from "@/lib/inspection/types";

/**
 * The details for a learned rule that saves a customer or adds a site inspection or job request.
 *
 * On a card the owner confirms them. Under an approved rule (the owner gave the same answer many times
 * and approved it) Sophie fills them in herself, from what she read in the email, and the first free
 * session in the calendar as the visit day. They go through exactly the same checks as the owner's
 * (parseCardDetails). Anything missing or doubtful sends the email back to the owner as a card; nothing
 * is guessed:
 *  - a name, a phone number and (for a request) the work, as written in the email;
 *  - a sender we can trust: a known customer, or an email that passed the mail provider's authentication;
 *  - a free session in the next two weeks;
 *  - at most RULE_DETAILS_DAILY_CAP a day, so a burst of junk can't fill the calendar.
 * A request is still only PENDING: the owner confirms the visit, as with every request.
 */
export const RULE_DETAILS_DAILY_CAP = 20;

const TRUSTED = new Set(["verified_sender", "verified_thread", "contact_match"]);
const REQUEST_KINDS: readonly EmailActionKind[] = ["create_inspection", "create_job_request"];

export type RuleDetails =
  | { ok: true; details: ConfirmedDetails; requestInput: InspectionRequestInput | null }
  | { ok: false; reason: string };

export async function buildRuleDetails(
  deps: Pick<ActionDeps, "timeZone" | "businessHours" | "sessionDays">,
  input: { businessId: string; triage: DocumentData; kinds: readonly EmailActionKind[] },
  now = Date.now(),
): Promise<RuleDetails> {
  const { triage, kinds } = input;
  const sender = (triage.sender ?? {}) as { name?: unknown; address?: unknown };
  const address = typeof sender.address === "string" ? sender.address.trim() : "";
  const result = (triage.result ?? null) as EmailTriageResult | null;
  if (!address || !result) return { ok: false, reason: "I couldn't read who this is from, so I'm asking you." };
  if (!TRUSTED.has(String(triage.identity ?? "")) && triage.authResult !== "pass") {
    return { ok: false, reason: "I couldn't be sure this email really came from them, so I'm asking you." };
  }

  const prefill = detailsPrefill({
    sender: { name: typeof sender.name === "string" ? sender.name : null, address },
    subject: String(triage.subject ?? ""),
    result,
  });
  const timeZone = await deps.timeZone(input.businessId);
  if (kinds.some((kind) => REQUEST_KINDS.includes(kind))) {
    if (!deps.sessionDays) return { ok: false, reason: "I couldn't check your calendar, so I'm asking you." };
    // Wider than three, so a day the customer named later in the fortnight is found (only if it's free).
    const free = await suggestFreeSessions({ timeZone: deps.timeZone, businessHours: deps.businessHours, sessionDays: deps.sessionDays }, input.businessId, now, 28);
    if (free.length === 0) return { ok: false, reason: "Your calendar has no free time in the next two weeks, so I'm asking you." };
    // "Wednesday morning suits": that free session first, so the request and the reply both lead with it.
    const named = chooseOffered((result.extracted.preferredTimes ?? []).join(". "), free);
    const first = named ?? free[0];
    prefill.preferredSlots = [{ date: first.date, timeRange: first.timeRange }];
  }
  const parsed = parseCardDetails(prefill, { kinds, email: address, timeZone });
  if (!parsed.ok) return { ok: false, reason: `The email doesn't give me everything I need (${parsed.error.replace(/\.$/, "").toLowerCase()}), so I'm asking you.` };
  return { ok: true, details: parsed.details, requestInput: parsed.requestInput };
}

/**
 * Saves the details on the rule's decision, counting it against today's limit, in one transaction. False
 * when today's limit is reached (nothing is written). A retry of the same decision never counts twice.
 */
export async function claimRuleDetails(
  deps: Pick<ActionDeps, "db">,
  input: { businessId: string; triageId: string; details: ConfirmedDetails; requestInput: InspectionRequestInput | null },
  now = Date.now(),
): Promise<boolean> {
  const db = deps.db;
  const decisionRef = db.collection(EMAIL_DECISIONS_COLLECTION).doc(input.triageId);
  const settingsRef = db.collection(EMAIL_SETTINGS_COLLECTION).doc(input.businessId);
  const day = new Date(now).toISOString().slice(0, 10);
  return db.runTransaction(async (tx) => {
    const [decision, settings] = [await tx.get(decisionRef), await tx.get(settingsRef)];
    if (decision.data()?.details) return true;
    const used = settings.data()?.ruleDetailsDay === day ? Number(settings.data()?.ruleDetailsCount) || 0 : 0;
    if (used >= RULE_DETAILS_DAILY_CAP) return false;
    tx.set(decisionRef, { details: input.details, requestInput: input.requestInput, detailsBy: "sophie", detailsAt: Timestamp.fromMillis(now) }, { merge: true });
    tx.set(settingsRef, { ruleDetailsDay: day, ruleDetailsCount: used + 1 }, { merge: true });
    return true;
  });
}
