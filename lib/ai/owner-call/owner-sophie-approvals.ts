/**
 * The browser side of approving by voice (lib/ai/email/voice-approvals.ts), used by email_sophie_step.
 * It uses the same requests as the buttons, with the voice header, so the server refuses them while the
 * switch is off. Anything that gives Sophie more to do is read back and waits for the owner's yes.
 */
import { actionLabel, defaultActions } from "@/lib/ai/email/action-list";
import { needsDetails } from "@/lib/ai/email/details";
import type { RuleView } from "@/lib/ai/email/rules";
import type { EmailAction, EmailKind } from "@/lib/ai/email/types";
import { groupReadBack, policyReadBack, ruleReadBack, templateReadBack, VOICE_HEADER } from "@/lib/ai/email/voice-approvals";

import type { VoiceResult } from "./owner-team";

export const APPROVAL_ACTIONS = ["offers", "approve", "decline", "group_answer"] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

type Done = { ok: boolean; message: string };
export type ApprovalHelpers = {
  getToken: () => Promise<string>;
  /** Reads the offers on the open Sophie tab again. */
  refresh: () => void;
  review: (summary: string, signature: () => string, run: () => Promise<Done>) => VoiceResult;
  kinds: { value: string; label: string }[];
  actions: { action: EmailAction; label: string }[];
};

type Offer = { type: "rule"; rule: RuleView } | { type: "template"; template: { id: string; version: number; title: string; body: string } }
  | { type: "return_visit_rule"; version: number; text: string; approved: boolean };

/** What was last read out, so a number means the same thing until the offers are read again. */
let shown: Offer[] = [];
let shownGroups: { label: string; triageIds: string[] }[] = [];

async function request<T>(helpers: ApprovalHelpers, path: string, method = "GET", body?: unknown): Promise<{ ok: boolean; data: T & { error?: string } }> {
  const response = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${await helpers.getToken()}`, "Content-Type": "application/json", [VOICE_HEADER]: "1" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  return { ok: response.ok, data: await response.json().catch(() => ({})) as T & { error?: string } };
}

async function send(helpers: ApprovalHelpers, path: string, method: string, body: unknown, success: string): Promise<Done> {
  const result = await request<object>(helpers, path, method, body);
  helpers.refresh();
  return { ok: result.ok, message: result.ok ? success : result.data.error ?? "That didn't work." };
}

/** A change made at once: say plainly when it did not work. */
const finished = (result: Done): VoiceResult => ({ status: result.ok ? "DONE" : "FAILED", message: result.message });

async function offers(helpers: ApprovalHelpers): Promise<VoiceResult> {
  const [rules, templates, policy, summary] = await Promise.all([
    request<{ offers?: RuleView[] }>(helpers, "/api/ai/email/rules"),
    request<{ offers?: { id: string; version: number; title: string; body: string }[] }>(helpers, "/api/ai/email/reply-templates"),
    request<{ returnVisit?: { version: number } | null; returnVisitText?: string | null; returnVisitApprovedVersion?: number | null }>(helpers, "/api/ai/email/complaints/policy"),
    request<{ summary?: { newKinds?: { label: string; triageIds: string[] }[] } | null }>(helpers, "/api/ai/email/summary"),
  ]);
  const visit = policy.data.returnVisit;
  shown = [
    ...(rules.data.offers ?? []).map((rule): Offer => ({ type: "rule", rule })),
    ...(templates.data.offers ?? []).map((template): Offer => ({ type: "template", template })),
    ...(visit ? [{ type: "return_visit_rule", version: visit.version, text: policy.data.returnVisitText ?? "", approved: policy.data.returnVisitApprovedVersion === visit.version } as Offer] : []),
  ];
  shownGroups = summary.data.summary?.newKinds ?? [];
  return {
    status: "OK",
    offers: shown.map((offer, index) => ({
      number: index + 1,
      ...(offer.type === "rule" ? { type: "rule", what: offer.rule.sentence, why: offer.rule.reason }
        : offer.type === "template" ? { type: "reply template", what: offer.template.title, body: offer.template.body }
          : { type: "return-visit rule", what: offer.text, approved: offer.approved }),
    })),
    howShouldIHandle: shownGroups.map((group, index) => ({ number: index + 1, emails: group.label, count: group.triageIds.length })),
    emailTypes: helpers.kinds.map((kind) => kind.value),
    message: shown.length || shownGroups.length ? "Read them out briefly, by number." : "Nothing is waiting for approval.",
  };
}

export async function runApproval(action: ApprovalAction, args: Record<string, unknown>, helpers: ApprovalHelpers): Promise<VoiceResult> {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  if (action === "offers") return offers(helpers);
  const number = typeof args.number === "number" ? Math.floor(args.number) : 0;

  if (action === "group_answer") {
    const group = shownGroups[number - 1];
    if (!group) return { status: "NEEDS_INFO", message: "Use offers first, then a number from howShouldIHandle." };
    const newName = text(args.newName);
    const newDescription = text(args.newDescription);
    const kind = helpers.kinds.find((item) => item.value === text(args.kind));
    if (!kind === !newName) return { status: "NEEDS_INFO", message: "What are they? One of the emailTypes (kind), or newName with newDescription." };
    if (newName && newDescription.length < 5) return { status: "NEEDS_INFO", message: "Say in a few words what the new type is about." };
    const wanted = Array.isArray(args.actions) ? args.actions.map(String) : [];
    const picked = wanted.map((name) => helpers.actions.find((item) => item.action.kind === name)?.action);
    if (picked.some((item) => !item)) return { status: "NEEDS_INFO", message: `Choose actions from: ${helpers.actions.map((item) => item.action.kind).join(", ")}.` };
    if (newName && !picked.length) return { status: "NEEDS_INFO", message: "What should Sophie do with them? Give actions." };
    const chosen = picked.length ? picked as EmailAction[] : defaultActions(kind!.value as EmailKind);
    if (!chosen.length) return { status: "NEEDS_INFO", message: "What should Sophie do with them? Give actions." };
    if (needsDetails(chosen.map((item) => item.kind))) return { status: "REJECTED", message: "Saving customers and adding requests are done one email at a time, from its card." };
    const newKind = newName ? { name: newName, description: newDescription } : undefined;
    const body = { triageIds: group.triageIds, ...(newKind ? { newKind } : { kind: kind!.value }), actions: chosen };
    return helpers.review(
      groupReadBack({ label: group.label, count: group.triageIds.length, kindLabel: newName || kind!.label, actions: chosen.map(actionLabel), newKind }),
      () => group.triageIds.join(),
      () => send(helpers, "/api/ai/email/groups", "POST", body, "Saved."),
    );
  }

  const offer = shown[number - 1];
  if (!offer) return { status: "NEEDS_INFO", message: "Use offers first, then one number. One at a time." };
  if (offer.type === "rule") {
    const path = `/api/ai/email/rules/${offer.rule.id}`;
    const body = { action, version: offer.rule.version };
    if (action === "decline") return finished(await send(helpers, path, "PATCH", body, "Declined: Sophie keeps asking."));
    return helpers.review(ruleReadBack(offer.rule), () => String(offer.rule.version), () => send(helpers, path, "PATCH", body, "Approved: Sophie does this herself from now on."));
  }
  if (offer.type === "template") {
    const path = `/api/ai/email/reply-templates/${offer.template.id}`;
    const body = { action, version: offer.template.version };
    if (action === "decline") return finished(await send(helpers, path, "PATCH", body, "Declined."));
    return helpers.review(templateReadBack(offer.template.title, offer.template.body), () => String(offer.template.version), () => send(helpers, path, "PATCH", body, "Saved that reply as a template."));
  }
  const path = "/api/ai/email/complaints/policy";
  if (action === "decline") return finished(await send(helpers, path, "PATCH", { action: "withdraw" }, "Withdrawn: no return visits are offered until a rule is approved."));
  if (offer.approved) return { status: "REJECTED", message: "That rule is already approved." };
  return helpers.review(policyReadBack(offer.text), () => String(offer.version), () => send(helpers, path, "PATCH", { action: "approve", version: offer.version }, "Approved the return-visit rule."));
}
