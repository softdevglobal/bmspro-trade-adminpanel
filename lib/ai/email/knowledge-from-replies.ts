import "server-only";

import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";

import { KNOWLEDGE_SOURCES_COLLECTION } from "@/lib/ai/data/knowledge-sources";
import { redactPersonalData, scanKnowledgeText } from "@/lib/ai/learning/redact";
import { EMAIL_MESSAGES_COLLECTION, EMAIL_OUTBOX_COLLECTION } from "@/lib/email-integration/config";
import { splitQuoted } from "@/lib/email-integration/mailbox/compose";
import { messageDocId } from "@/lib/email-integration/mailbox/ids";

import { EMAIL_DECISIONS_COLLECTION, EMAIL_TRIAGE_COLLECTION } from "./collections";
import { MAX_SUGGESTIONS_PER_BUSINESS } from "./knowledge-suggestions";
import { readGreeting, SIGN_OFF } from "./style-learning";

/**
 * Past emails teach the knowledge for future ones (docs/sophie-email-learning-and-auto-reply.md §7.3,
 * "as built" 30 November 2026). When a customer asked a general question that Sophie couldn't answer
 * from published knowledge, and the owner answered it by hand from Trade's Emails page, the owner's
 * answer becomes a knowledge DRAFT titled with the question. The owner reads it on the AI knowledge page
 * and publishes it, and from then on the same question is answered from it (§8.3a).
 *
 * It is never published by itself: a draft is not searched. Only the owner's own words are kept, with
 * the greeting, sign-off, quoted email, the customer's name and contact details removed. The customer's
 * email text is never copied. Replies typed straight into Gmail aren't seen: their text isn't stored.
 */

const ANSWER_MIN = 20;
const ANSWER_MAX = 1500;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes each word of the customer's name (2+ letters), so the draft is about the business, not them. */
function withoutName(text: string, name: string | null): string {
  let out = text;
  for (const part of (name ?? "").split(/\s+/).filter((word) => /^[\p{L}'’-]{2,}$/u.test(word))) {
    out = out.replace(new RegExp(`(^|[^\\p{L}])${escape(part)}(?=[^\\p{L}]|$)`, "giu"), "$1");
  }
  return out.replace(/\s+([,.!?])/g, "$1").replace(/[ \t]{2,}/g, " ");
}

/** The owner's own answer from a reply: no quoted email, greeting or sign-off, name or contact details. Null when too short or long. */
export function answerFromReply(body: string, customerName: string | null): string | null {
  const lines = splitQuoted(body.replace(/\r\n?/g, "\n")).written.split("\n").map((line) => line.trim());
  while (lines.length && !lines[0]) lines.shift();
  if (lines.length && readGreeting(lines[0])) lines.shift();
  const end = lines.findIndex((line) => SIGN_OFF.test(line));
  const kept = (end >= 0 ? lines.slice(0, end) : lines).filter(Boolean).join(" ");
  const answer = redactPersonalData(withoutName(kept, customerName)).replace(/^[,\s]+/, "").trim();
  return answer.length >= ANSWER_MIN && answer.length <= ANSWER_MAX ? answer : null;
}

/** The question, as the title: the sorter's short summary (contact details already removed), without the customer's name. */
export function questionTitle(summary: string, customerName: string | null): string | null {
  const plain = withoutName(summary, customerName).replace(/\s+/g, " ").replace(/^[,\s]+/, "").trim();
  const title = plain.charAt(0).toUpperCase() + plain.slice(1);
  if (title.length < 5) return null;
  return title.length > 120 ? `${title.slice(0, 119).trimEnd()}…` : title;
}

export const knowledgeFromReplyId = (businessId: string, outboxId: string) =>
  createHash("sha256").update(`${businessId}\nemail-owner-reply\n${outboxId}`).digest("hex").slice(0, 40);

/**
 * Called when the owner sends an email (`email.sent_by_owner`). Returns a code for the agent log.
 * `index` prepares the draft's passages, so publishing it later makes it searchable at once.
 */
export async function learnKnowledgeFromReply(
  db: Firestore,
  businessId: string,
  outboxId: string,
  index: (sourceId: string) => Promise<unknown>,
): Promise<string> {
  const outboxRef = db.collection(EMAIL_OUTBOX_COLLECTION).doc(outboxId);
  const item = (await outboxRef.get()).data();
  if (!item || item.businessId !== businessId) return "outbox_missing";
  if (item.origin === "agent" || item.kind !== "message" || item.intent !== "reply") return "not_owner_reply";
  if (item.knowledgeLearned === true) return "already_learned";
  const snapshot = (item.payloadSnapshot ?? {}) as { thread?: { replyToProviderMessageId?: unknown }; bodyText?: unknown };
  const replyTo = typeof snapshot.thread?.replyToProviderMessageId === "string" ? snapshot.thread.replyToProviderMessageId : null;
  const connectionId = typeof item.connectionId === "string" ? item.connectionId : null;
  if (!replyTo || !connectionId) return "no_original";

  const messageId = messageDocId(connectionId, replyTo);
  const message = (await db.collection(EMAIL_MESSAGES_COLLECTION).doc(messageId).get()).data();
  if (!message || message.businessId !== businessId) return "no_original";
  const triage = (await db.collection(EMAIL_TRIAGE_COLLECTION).where("messageId", "==", messageId).limit(1).get()).docs[0];
  const row = triage?.data();
  if (!triage || !row || row.businessId !== businessId) return "not_sorted";
  if (row.precheck === "private") return "private";

  // Only a general question, the kind answered from knowledge.
  const decision = (await db.collection(EMAIL_DECISIONS_COLLECTION).doc(triage.id).get()).data();
  const result = (row.result ?? null) as { kind?: unknown; summary?: unknown; flags?: unknown } | null;
  const kind = String(decision?.confirmedKind ?? result?.kind ?? "");
  if (kind !== "customer_enquiry") return "not_a_question";
  // Sophie already had a checked answer: nothing new to learn.
  if ((row.groundedDraft as { status?: unknown } | null)?.status === "ready") return "already_answered";
  // An email with commands for Sophie or risk flags never becomes knowledge.
  if ((Array.isArray(result?.flags) && result!.flags.length > 0) || (Array.isArray(row.codeFlags) && row.codeFlags.length > 0)) return "flagged";

  const customerName = typeof message.fromName === "string" ? message.fromName : null;
  const title = questionTitle(typeof result?.summary === "string" ? result.summary : "", customerName);
  const answer = answerFromReply(String(snapshot.bodyText ?? ""), customerName);
  await outboxRef.set({ knowledgeLearned: true }, { merge: true });
  if (!title || !answer) return "nothing_to_learn";

  const sources = db.collection(KNOWLEDGE_SOURCES_COLLECTION);
  const ref = sources.doc(knowledgeFromReplyId(businessId, outboxId));
  if ((await ref.get()).exists) return "already_learned";
  const count = await sources.where("businessId", "==", businessId).count().get();
  if (count.data().count >= MAX_SUGGESTIONS_PER_BUSINESS) return "limit_reached";

  const flags = scanKnowledgeText(`${title}\n${answer}`);
  await ref.set({
    businessId, kind: "faq", title, body: answer, generated: false,
    // Never published here: the owner reads it and publishes it, like any entry.
    status: flags.length ? "needs_review" : "draft", flags,
    source: "email_owner_reply",
    version: 1, indexedVersion: 0, chunkCount: 0, indexError: null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: "sophie",
  });
  await index(ref.id).catch((error) => console.error("[ai/email] knowledge draft indexing failed", (error as Error)?.name));
  return "draft_added";
}
