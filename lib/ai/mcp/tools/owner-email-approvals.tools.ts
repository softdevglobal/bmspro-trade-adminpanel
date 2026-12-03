import "server-only";

import { z } from "zod";

import { writeAgentEvent } from "@/lib/ai/agent/events";
import { actionLabel, defaultActions, PICKABLE_EXAMPLES } from "@/lib/ai/email/action-list";
import { describeReturnVisitPolicy } from "@/lib/ai/email/complaints/return-visit-policy";
import { approveReturnVisitPolicy, getPolicies, withdrawReturnVisitPolicy } from "@/lib/ai/email/complaints/policies";
import { needsDetails } from "@/lib/ai/email/details";
import { decideGroup } from "@/lib/ai/email/groups";
import { addCustomKind, kindChoices } from "@/lib/ai/email/kinds";
import { emailKindLabel } from "@/lib/ai/email/labels";
import { createEmailMemory } from "@/lib/ai/email/memory";
import { decideTemplate, listReplyTemplates } from "@/lib/ai/email/reply-learning";
import { approveRule, declineRule, listRules, offerRuleAfterDecision, ruleView } from "@/lib/ai/email/rules";
import { EMAIL_SUMMARIES_COLLECTION } from "@/lib/ai/email/summary";
import type { EmailAction, EmailKind } from "@/lib/ai/email/types";
import {
  groupReadBack, ownerEmailApprovalsEnabled, policyReadBack, ruleReadBack, templateReadBack, VOICE_APPROVALS_OFF,
} from "@/lib/ai/email/voice-approvals";
import type { VoiceResult } from "@/lib/ai/owner-call/owner-team";
import type { Firestore } from "firebase-admin/firestore";

import type { ActionOwner } from "./owner-actions.tools";

/**
 * The server tools for approving by voice (lib/ai/email/voice-approvals.ts). They call the same
 * functions as the app's routes. Anything that gives Sophie more to do is only prepared here, with the
 * version the owner heard; declining or withdrawing only makes her do less, so it happens at once.
 */

const OFF: VoiceResult = { status: "REFUSED", message: VOICE_APPROVALS_OFF };
const refuse = (status: string, message: string): { ok: false; result: VoiceResult } => ({ ok: false, result: { status, message } });

type NewKindGroup = { label: string; count: number; triageIds: string[] };

async function groups(db: Firestore, businessId: string): Promise<NewKindGroup[]> {
  const snap = await db.collection(EMAIL_SUMMARIES_COLLECTION).where("businessId", "==", businessId).orderBy("createdAt", "desc").limit(1).get();
  return (snap.docs[0]?.data()?.summary?.newKinds ?? []) as NewKindGroup[];
}

/** What is waiting for the owner's approval, for get_email_activity. */
export async function approvalOffers(db: Firestore, businessId: string) {
  const [rules, templates, policies, newKinds, choices] = await Promise.all([
    listRules(db, businessId), listReplyTemplates(db, businessId), getPolicies(db, businessId), groups(db, businessId), kindChoices(db, businessId),
  ]);
  return {
    rules: rules.map(ruleView).filter((rule) => rule.status === "offered" && rule.level !== "off")
      .map((rule) => ({ id: rule.id, version: rule.version, rule: rule.sentence, why: rule.reason })),
    replyTemplates: templates.filter((template) => template.status === "offered")
      .map((template) => ({ id: template.id, version: template.version, title: template.title, body: template.body })),
    returnVisitRule: policies.returnVisit
      ? { version: policies.returnVisit.version, rule: policies.returnVisitText, approved: policies.approved !== null } : null,
    howShouldIHandle: newKinds.map((group, index) => ({ group: index + 1, emails: group.label, count: group.triageIds.length })),
    emailTypes: [...choices.kinds].filter((kind) => kind !== "private" && kind !== "system" && kind !== "unknown"),
  };
}

const args = z.object({
  what: z.enum(["rule", "template", "return_visit_rule", "group"]),
  decision: z.enum(["approve", "decline"]).optional(),
  id: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  version: z.number().int().min(1).optional(),
  group: z.number().int().min(1).max(50).optional(),
  kind: z.string().max(80).optional(),
  newKind: z.object({ name: z.string().min(2).max(40), description: z.string().min(5).max(160) }).optional(),
  actions: z.array(z.string().max(40)).min(1).max(6).optional(),
});

export type PreparedEmailApproval =
  | { what: "rule"; id: string; version: number }
  | { what: "template"; id: string; version: number }
  | { what: "return_visit_rule"; version: number }
  | { what: "group"; triageIds: string[]; kind?: string; newKind?: { name: string; description: string }; actions: EmailAction[] };

/** A pending change to store, or a final result (refused, or done at once because it only does less). */
export async function prepareEmailApproval(
  owner: ActionOwner, raw: unknown, db: Firestore,
): Promise<{ ok: true; payload: PreparedEmailApproval; summary: string } | { ok: false; result: VoiceResult }> {
  if (!ownerEmailApprovalsEnabled()) return { ok: false, result: OFF };
  const parsed = args.safeParse(raw);
  if (!parsed.success) return refuse("REJECTED", "Give what (rule, template, return_visit_rule or group) and what get_email_activity returned for it. One at a time.");
  const input = parsed.data;
  const { businessId, uid } = owner;
  const decision = input.decision ?? "approve";

  if (input.what === "rule" || input.what === "template") {
    if (!input.id || !input.version) return refuse("REJECTED", "Give the id and version from get_email_activity.");
    if (input.what === "rule") {
      if (decision === "decline") {
        const declined = await declineRule(db, { businessId, ruleId: input.id, version: input.version });
        return declined.ok ? refuse("DONE", "Declined: Sophie keeps asking.") : refuse("REJECTED", declined.error);
      }
      const rule = (await listRules(db, businessId)).map(ruleView).find((item) => item.id === input.id);
      if (!rule || rule.status !== "offered" || rule.version !== input.version) return refuse("REJECTED", "That rule isn't waiting as you heard it. List the offers again.");
      return { ok: true, payload: { what: "rule", id: rule.id, version: rule.version }, summary: ruleReadBack(rule) };
    }
    if (decision === "decline") {
      const declined = await decideTemplate(db, { businessId, id: input.id, version: input.version, action: "decline", actorUid: uid });
      return declined.ok ? refuse("DONE", "Declined: she won't ask about that reply again.") : refuse("REJECTED", declined.error);
    }
    const template = (await listReplyTemplates(db, businessId)).find((item) => item.id === input.id);
    if (!template || template.status !== "offered" || template.version !== input.version) return refuse("REJECTED", "That reply isn't waiting as you heard it. List the offers again.");
    return { ok: true, payload: { what: "template", id: template.id, version: template.version }, summary: templateReadBack(template.title, template.body) };
  }

  if (input.what === "return_visit_rule") {
    const policies = await getPolicies(db, businessId);
    if (!policies.returnVisit) return refuse("REJECTED", "There's no return-visit rule yet. Draft one with prepare_return_visit_policy.");
    if (decision === "decline") {
      await withdrawReturnVisitPolicy(db, businessId);
      return refuse("DONE", "Withdrawn: Sophie stops offering return visits until a rule is approved.");
    }
    if (policies.approved) return refuse("REJECTED", "That rule is already approved.");
    if (input.version && input.version !== policies.returnVisit.version) return refuse("REJECTED", "The rule changed. List the offers again.");
    return { ok: true, payload: { what: "return_visit_rule", version: policies.returnVisit.version }, summary: policyReadBack(describeReturnVisitPolicy(policies.returnVisit)) };
  }

  const group = input.group ? (await groups(db, businessId))[input.group - 1] : undefined;
  if (!group) return refuse("REJECTED", "Give the group number from get_email_activity.");
  if (!input.kind === !input.newKind) return refuse("NEEDS_INFO", "What are they? One of the emailTypes (kind), or a new type with a name and description.");
  const { kinds, defaults } = await kindChoices(db, businessId);
  if (input.kind && (!kinds.has(input.kind) || input.kind === "private" || input.kind === "system")) return refuse("NEEDS_INFO", "That type isn't on the list.");
  const picked = input.actions?.map((name) => PICKABLE_EXAMPLES.find((action) => action.kind === name));
  if (picked?.some((action) => !action)) return refuse("NEEDS_INFO", `Choose actions from: ${PICKABLE_EXAMPLES.map((action) => action.kind).join(", ")}.`);
  if (input.newKind && !picked) return refuse("NEEDS_INFO", "What should Sophie do with a new type? Give actions.");
  const actions = (picked as EmailAction[] | undefined) ?? defaults.get(input.kind!) ?? defaultActions(input.kind as EmailKind);
  if (!actions.length) return refuse("NEEDS_INFO", "What should Sophie do with them? Give actions.");
  if (needsDetails(actions.map((action) => action.kind))) return refuse("REJECTED", "Saving customers and adding requests are done one email at a time, from its card.");
  return {
    ok: true,
    payload: { what: "group", triageIds: group.triageIds, ...(input.newKind ? { newKind: input.newKind } : { kind: input.kind }), actions },
    summary: groupReadBack({
      label: group.label, count: group.triageIds.length, kindLabel: input.newKind?.name ?? emailKindLabel(input.kind as EmailKind),
      actions: actions.map(actionLabel), newKind: input.newKind,
    }),
  };
}

export async function confirmEmailApproval(owner: ActionOwner, payload: PreparedEmailApproval, db: Firestore): Promise<VoiceResult> {
  if (!ownerEmailApprovalsEnabled()) return OFF;
  const { businessId, uid: actorUid } = owner;
  const done = (message: string): VoiceResult => ({ status: "DONE", kind: "email_approval", message: `${message} Tell the owner.` });
  const failed = (message: string): VoiceResult => ({ status: "FAILED", message: `${message} Nothing was changed.` });

  if (payload.what === "rule") {
    const result = await approveRule(db, { businessId, ruleId: payload.id, version: payload.version, actorUid });
    return result.ok ? done("Approved: Sophie does this herself from now on.") : failed(result.error);
  }
  if (payload.what === "template") {
    const result = await decideTemplate(db, { businessId, id: payload.id, version: payload.version, action: "approve", actorUid });
    return result.ok ? done("Saved that reply as a template.") : failed(result.error);
  }
  if (payload.what === "return_visit_rule") {
    const result = await approveReturnVisitPolicy(db, { businessId, version: payload.version, actorUid });
    return result.ok ? done("Approved the return-visit rule.") : failed(result.error);
  }
  // The same steps as POST /api/ai/email/groups.
  let kind = payload.kind;
  if (payload.newKind) {
    const added = await addCustomKind(db, businessId, { ...payload.newKind, actions: payload.actions }, actorUid);
    if (!added.ok) return failed(added.error);
    kind = added.kind.kind;
  }
  const { kinds, defaults } = await kindChoices(db, businessId);
  const result = await decideGroup(db, { businessId, triageIds: payload.triageIds, actorUid, kind, actions: payload.actions, kinds, defaults, memory: createEmailMemory(db) });
  if (!result.ok) return failed(result.error);
  for (const triageId of result.pending) await writeAgentEvent(db, { businessId, type: "email.decided", entityId: triageId });
  if (result.last) await offerRuleAfterDecision(db, result.last).catch(() => null);
  return done(`Saved for ${result.decided} email${result.decided === 1 ? "" : "s"}${result.skipped ? `; ${result.skipped} had already been answered` : ""}.`);
}
