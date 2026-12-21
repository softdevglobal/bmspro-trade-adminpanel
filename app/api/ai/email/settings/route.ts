import { z } from "zod";

import { emailActionDeps } from "@/lib/ai/agent/handlers";
import { suggestSafetyReply } from "@/lib/ai/email/safety-suggestion";
import { styleSuggestion } from "@/lib/ai/email/style-learning";
import { effectiveIdentity, NO_IDENTITY, tidyIdentity } from "@/lib/ai/email/appearance";
import { serviceAreaFrom } from "@/lib/ai/email/service-area";
import { knowledgeCoverage } from "@/lib/ai/email/knowledge-coverage";
import { KNOWLEDGE_SOURCES_COLLECTION } from "@/lib/ai/data/knowledge-sources";
import { missingSentence, pilotChecklist, pilotChecklistRequired, pilotReady } from "@/lib/ai/email/readiness";
import { renderReply, SAFETY_REPLY_MAX } from "@/lib/ai/email/templates";
import { checkStyleLine } from "@/lib/ai/email/style";
import { BUILT_IN_EMAIL_KINDS } from "@/lib/ai/email/types";
import {
  canTurnKindOff,
  emailAutoEnabled,
  emailAutoReplyEnabled,
  emailComplaintsEnabled,
  emailGroundedAutoSendEnabled,
  emailTriageAvailable,
  getEmailSettings,
  safetyReplyApproved,
  updateEmailSettings,
  type EmailSettings,
} from "@/lib/ai/email/settings";
import { groundedTrial } from "@/lib/ai/email/grounded-trial";
import { requireSophieOwner } from "@/lib/ai/owner-call/auth";
import { adminDb } from "@/lib/firebase/admin";
import { hasActiveAiPackage } from "@/lib/ai/package-access";
import { aiPackageRequiredBody } from "@/lib/ai/package-access-message";

export const runtime = "nodejs";

/** Partial update. Later steps add the style guide, sender lists and folder names here. */
const patchSchema = z.object({
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  /** Sophie sends checked answers from published knowledge herself (§8.4). */
  groundedAutoSend: z.boolean().optional(),
  /** Sophie collects the details in a conversation and adds a pending request herself. */
  conversationBooking: z.boolean().optional(),
  complaintAcknowledge: z.boolean().optional(),
  routineMail: z.boolean().optional(),
  /** The trading name, sender name and reply phone. Saving them is the owner's approval. */
  identity: z.object({
    tradingName: z.string().max(80),
    senderName: z.string().max(60),
    replyPhone: z.string().max(30),
  }).strict().optional(),
  summaryHour: z.number().int().min(0).max(23).optional(),
  /** "Stop sorting these" for one type, or back on (§5.1). */
  kindOff: z.object({
    kind: z.union([z.enum(BUILT_IN_EMAIL_KINDS), z.string().regex(/^custom:[a-z0-9_]{1,40}$/)]).refine(canTurnKindOff),
    off: z.boolean(),
  }).strict().optional(),
  /** Approve the safety reply at this exact version, or withdraw it (§10.5). */
  safetyReplyVersion: z.number().int().min(1).nullable().optional(),
  /** The owner's own safety reply. Saving new words withdraws the approval until they approve again. */
  safetyReplyBody: z.string().max(SAFETY_REPLY_MAX).nullable().optional(),
  /** Sophie's greeting and sign-off (§8.5). */
  style: z.object({
    greeting: z.string().max(80),
    greetingUnknown: z.string().max(80),
    signOff: z.string().max(80),
  }).strict().optional(),
}).strict().refine((values) => Object.keys(values).length > 0);

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

/**
 * What is in place before Sophie acts on her own (readiness.ts), read from the business's profile, settings and published
 * knowledge, and what the identity form starts from: the business profile (the owner may change it).
 */
async function pilotItems(businessId: string, settings: EmailSettings) {
  const deps = emailActionDeps(adminDb);
  const today = new Date().toISOString().slice(0, 10);
  // The business's own details go into the knowledge Sophie reads (business facts, service descriptions), so what the
  // owner has already filled in is found there. Only a change re-indexes; otherwise this is a cheap read.
  await import("@/lib/ai/rag/ingest").then((rag) => rag.refreshGeneratedSources(businessId)).catch(() => undefined);
  const [profile, timeZone, hours, areas, published] = await Promise.all([
    deps.businessProfile(businessId),
    deps.timeZone(businessId),
    deps.businessHours(businessId, today, today).catch(() => null),
    deps.serviceAreas?.(businessId).catch(() => []) ?? [],
    // What the business has published: the same knowledge Sophie answers from.
    adminDb.collection(KNOWLEDGE_SOURCES_COLLECTION).where("businessId", "==", businessId).where("status", "==", "published").limit(200).get()
      .then((snap) => snap.docs.map((doc) => ({ title: String(doc.get("title") ?? ""), kind: String(doc.get("kind") ?? ""), body: String(doc.get("body") ?? "") })))
      .catch(() => []),
  ]);
  const shown = effectiveIdentity(profile, settings.identity, timeZone);
  const fromProfile = effectiveIdentity(profile, NO_IDENTITY, timeZone);
  const items = pilotChecklist({
    serviceAreaSet: serviceAreaFrom(areas).approvedAt !== null,
    knowledge: knowledgeCoverage(published),
    hoursSet: !!(hours?.startTime && hours.endTime && hours.openDays?.length),
    nameSet: !!shown.businessName,
    phoneSet: !!shown.businessPhone,
  });
  // The phone shown is the business's own, as saved on its profile. Replies quote it as it is when it can be a local number;
  // one that can't (appearance.ts) is only quoted once the owner saves it here.
  const profilePhone = (profile.phone ?? "").trim();
  return {
    items,
    identityDefaults: {
      tradingName: fromProfile.businessName ?? "",
      senderName: fromProfile.senderName ?? "",
      replyPhone: profilePhone,
      phoneNeedsSave: !!profilePhone && !fromProfile.businessPhone,
    },
  };
}

/** Settings, plus the exact safety reply wording for the owner to approve. */
const view = (settings: EmailSettings, pilot: Awaited<ReturnType<typeof pilotItems>>) => ({
  available: true,
  ...settings,
  pilotChecklist: pilot.items,
  // What the identity form starts from: the business profile.
  identityDefaults: pilot.identityDefaults,
  // False blocks the two switches that let Sophie act on her own; draft mode is never blocked.
  pilotReady: !pilotChecklistRequired() || pilotReady(pilot.items),
  // The platform switches must allow it before the owner's own switch means anything.
  groundedAutoSendAvailable: emailGroundedAutoSendEnabled(),
  // Adding a request needs automatic actions, and the replies need automatic replies.
  conversationBookingAvailable: emailAutoEnabled() && emailAutoReplyEnabled(),
  routineMailAvailable: emailAutoEnabled(),
  complaintAcknowledgeAvailable: emailAutoEnabled() && emailAutoReplyEnabled() && emailComplaintsEnabled(),
  safetyReply: { version: settings.safetyReplyBodyVersion, approved: safetyReplyApproved(settings), body: settings.safetyReplyBody },
});

/** The safety reply exactly as it would be sent: the owner's words and the signature (§10.5). Null until they write one. */
async function safetyReplyText(businessId: string, settings: EmailSettings): Promise<string | null> {
  const deps = emailActionDeps(adminDb);
  const profile = await deps.businessProfile(businessId);
  // The trading name and phone replies really use (identity.ts).
  const look = effectiveIdentity(profile, settings.identity, await deps.timeZone(businessId));
  const rendered = renderReply("safety_holding", {
    businessName: look.businessName, agentName: profile.agentName, businessPhone: look.businessPhone, ownerFirstName: profile.ownerFirstName,
    safetyBody: settings.safetyReplyBody, firstName: null, serviceName: null, suburb: null, originalSubject: "", firstInThread: true,
  }, settings.style);
  return rendered.ok ? rendered.body : null;
}

/** The platform's suggested safety reply for this business: its name, phone, email, owner and local emergency number. */
async function safetyReplySuggestion(businessId: string): Promise<string | null> {
  const [profile, business] = await Promise.all([
    emailActionDeps(adminDb).businessProfile(businessId),
    adminDb.collection("businesses").doc(businessId).get().then((snap) => snap.data() ?? {}),
  ]);
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return suggestSafetyReply({
    businessName: profile.name,
    agentName: profile.agentName,
    phone: profile.phone,
    email: text(business.businessEmail),
    ownerFirstName: profile.ownerFirstName,
    timeZone: text(business.timezone),
  });
}

/** Sophie's email settings for the owner's business. `available: false` while the platform switches are off. */
export async function GET(request: Request) {
  try {
    const auth = await requireSophieOwner(request);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    if (!await hasActiveAiPackage(adminDb, auth.businessId)) return json(aiPackageRequiredBody, 403);
    if (!emailTriageAvailable()) return json({ available: false });
    const settings = await getEmailSettings(adminDb, auth.businessId);
    const [safetyText, suggestion] = await Promise.all([
      safetyReplyText(auth.businessId, settings),
      styleSuggestion(adminDb, auth.businessId, settings.style).catch(() => null),
    ]);
    const trial = await groundedTrial(adminDb, auth.businessId).catch(() => null);
    // A starting point for the owner's safety reply, from the business's own details. Only a draft: they edit,
    // save and approve it themselves.
    const safetySuggestion = await safetyReplySuggestion(auth.businessId).catch(() => null);
    const pilot = await pilotItems(auth.businessId, settings);
    return json({ ...view(settings, pilot), safetyReplyText: safetyText, safetyReplySuggestion: safetySuggestion, styleSuggestion: suggestion, groundedTrial: trial });
  } catch {
    return json({ error: "Could not load the email settings." }, 500);
  }
}

/** { enabled?, paused?, summaryHour?, kindOff? }. Owner only. Pause needs no confirmation; it only stops things. */
export async function PATCH(request: Request) {
  try {
    const auth = await requireSophieOwner(request);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    if (!await hasActiveAiPackage(adminDb, auth.businessId)) return json(aiPackageRequiredBody, 403);
    if (!emailTriageAvailable()) return json({ error: "Email sorting isn't available yet." }, 404);
    const patch = patchSchema.safeParse(await request.json().catch(() => null));
    if (!patch.success) return json({ error: "Enter valid email settings." }, 400);
    if (typeof patch.data.safetyReplyVersion === "number") {
      // Approve only the exact words the owner is looking at, and only words that exist.
      const current = await getEmailSettings(adminDb, auth.businessId);
      if (!current.safetyReplyBody) return json({ error: "Write your safety reply first, then approve it." }, 400);
      if (patch.data.safetyReplyVersion !== current.safetyReplyBodyVersion) {
        return json({ error: "The safety reply changed since you opened it. Look at it again." }, 409);
      }
    }
    if (typeof patch.data.safetyReplyBody === "string" && patch.data.safetyReplyBody.trim().length < 20) {
      return json({ error: "Write the full safety reply: what to do right now, and how to reach you.", field: "safetyReplyBody" }, 400);
    }
    // Sophie may answer by herself only after the owner has sent enough of her answers as written (§8.4).
    if (patch.data.groundedAutoSend === true) {
      const current = await getEmailSettings(adminDb, auth.businessId);
      const trial = await groundedTrial(adminDb, auth.businessId);
      if (!current.groundedAutoSend && !trial.eligible) {
        return json({ error: `Send ${trial.needed} of your assistant's answers as written first (${trial.sent} so far), then you can let her answer herself.` }, 409);
      }
    }
    if (patch.data.identity) {
      const tidy = tidyIdentity(patch.data.identity);
      if (!tidy.ok) return json({ error: tidy.error, field: tidy.field }, 400);
    }
    // Sophie acts on her own only once the business has set or confirmed every pilot item. Turning a switch off is
    // never blocked, and neither is draft mode.
    if ((patch.data.groundedAutoSend === true || patch.data.conversationBooking === true || patch.data.complaintAcknowledge === true) && pilotChecklistRequired()) {
      const current = await getEmailSettings(adminDb, auth.businessId);
      const { items } = await pilotItems(auth.businessId, current);
      if (!pilotReady(items)) return json({ error: missingSentence(items), missing: items.filter((item) => !item.done).map((item) => item.id) }, 409);
    }
    if (patch.data.style) {
      for (const key of ["greeting", "greetingUnknown", "signOff"] as const) {
        const problem = checkStyleLine(key, patch.data.style[key]);
        if (problem) return json({ error: problem, field: key }, 400);
      }
    }
    const updated = await updateEmailSettings(adminDb, auth.businessId, patch.data, auth.uid);
    // New safety words: send back the reply exactly as it would go, for the owner to read before approving.
    const pilot = await pilotItems(auth.businessId, updated);
    if (patch.data.safetyReplyBody !== undefined) {
      return json({ ...view(updated, pilot), safetyReplyText: await safetyReplyText(auth.businessId, updated) });
    }
    return json(view(updated, pilot));
  } catch {
    return json({ error: "Could not save the email settings." }, 500);
  }
}
