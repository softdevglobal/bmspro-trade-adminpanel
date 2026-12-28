import "server-only";

import type { Firestore } from "firebase-admin/firestore";

import { runWriterJob } from "@/lib/ai/agent/writer";
import { createQueryEmbedder } from "@/lib/ai/rag/embeddings";
import { FILTERED_SEARCH_FACTOR, isGuidePassage, nearMissDistance, searchPassages } from "@/lib/ai/rag/retriever";
import { knowledgeSettings } from "@/lib/ai/rag/settings";
import { createVectorStore } from "@/lib/ai/rag/vector-store";

import type { ComposeDeps } from "./compose";
import { generateGroundedDraft, type GroundedDraft, type GroundedInput } from "./grounded-draft";

/** The real services behind compose.ts: the same knowledge search and AI writer. Null without an API key. */
export function composeRuntime(db: Firestore): ComposeDeps | null {
  const settings = knowledgeSettings();
  if (!settings.apiKey) return null;
  const store = createVectorStore(db);
  const embed = createQueryEmbedder(settings);
  return {
    async search(businessId, question) {
      const { hits } = await searchPassages({
        embed,
        nearest: (id, vector) => store.nearest(id, vector, settings.topK * FILTERED_SEARCH_FACTOR, nearMissDistance(settings.maxDistance)),
        // Help guides are for live calls, where the danger checks happen. Not for email.
        include: (passage) => !isGuidePassage(passage),
        meaningLimit: settings.topK,
        maxDistance: settings.maxDistance,
        keywordCandidates: (id, terms) => store.keywordCandidates(id, terms),
      }, businessId, question);
      return hits.map((hit) => ({ sourceId: hit.sourceId, title: hit.sourceTitle, text: hit.text }));
    },
    runJob: (job) => runWriterJob(job),
    model: process.env.AI_EMAIL_MODEL?.trim() || undefined,
  };
}

/**
 * The real services behind grounded-draft.ts: the same knowledge search Sophie uses on calls (published
 * entries of one business only, keyword matches and matches by meaning), and the same AI writer the
 * email sorter uses. Kept apart so grounded-draft.ts stays testable without Firebase or OpenAI.
 */
export async function groundedEmailDraft(db: Firestore, input: GroundedInput): Promise<GroundedDraft> {
  const settings = knowledgeSettings();
  // No key means no embeddings and no writer: no draft, and the card is the ordinary one.
  if (!settings.apiKey) return { status: "none", reason: "not_configured" };
  const store = createVectorStore(db);
  const embed = createQueryEmbedder(settings);
  return generateGroundedDraft({
    async search(businessId, question) {
      const { hits } = await searchPassages({
        embed,
        nearest: (id, vector) => store.nearest(id, vector, settings.topK * FILTERED_SEARCH_FACTOR, nearMissDistance(settings.maxDistance)),
        // Help guides are for live calls, where the danger checks happen. Not for email.
        include: (passage) => !isGuidePassage(passage),
        meaningLimit: settings.topK,
        maxDistance: settings.maxDistance,
        keywordCandidates: (id, terms) => store.keywordCandidates(id, terms),
      }, businessId, question);
      return hits.map((hit) => ({ sourceId: hit.sourceId, title: hit.sourceTitle, text: hit.text }));
    },
    runJob: (job) => runWriterJob(job),
    model: process.env.AI_EMAIL_MODEL?.trim() || undefined,
  }, input);
}
