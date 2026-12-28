import "server-only";

import { Timestamp, FieldValue } from "firebase-admin/firestore";

import { createQueryEmbedder } from "@/lib/ai/rag/embeddings";
import { FILTERED_SEARCH_FACTOR, isGuidePassage, nearMissDistance, packagePassages, searchPassages } from "@/lib/ai/rag/retriever";
import { knowledgeSettings } from "@/lib/ai/rag/settings";
import { createVectorStore } from "@/lib/ai/rag/vector-store";
import { getBusinessEmailConnection } from "@/lib/email-integration/connections";
import { adminDb } from "@/lib/firebase/admin";
import { notifyBusinessAdminsOfMailboxReconnect } from "@/lib/notifications/server";

import { AGENT_LINK_ACTIONS_COLLECTION, type ClaimResult, type TaskEffects, type TaskStore } from "./tasks";

/** How long one request holds an action before a retry may take it over. */
const LEASE_MS = 2 * 60_000;

/** Action ids in the Admin-SDK-only collection ai_agent_link_actions (see firestore.rules). */
export const firestoreTaskStore: TaskStore = {
  async claim(task, now) {
    const ref = adminDb.collection(AGENT_LINK_ACTIONS_COLLECTION).doc(task.actionId);
    return adminDb.runTransaction<ClaimResult>(async (tx) => {
      const snap = await tx.get(ref);
      const leaseUntil = Timestamp.fromMillis(now.getTime() + LEASE_MS);
      if (!snap.exists) {
        tx.create(ref, {
          actionId: task.actionId, type: task.type, businessId: task.businessId, incidentId: task.incidentId,
          status: "processing", code: null, attempts: 1, leaseUntil, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        return { state: "claimed" };
      }
      const data = snap.data() ?? {};
      if (data.businessId !== task.businessId || data.type !== task.type) return { state: "conflict" };
      if (data.status === "done" || data.status === "rejected") {
        return { state: "finished", status: data.status, code: typeof data.code === "string" ? data.code : "FINISHED" };
      }
      const held = data.leaseUntil instanceof Timestamp && data.leaseUntil.toMillis() > now.getTime();
      if (held) return { state: "busy" };
      tx.update(ref, { attempts: FieldValue.increment(1), leaseUntil, updatedAt: FieldValue.serverTimestamp() });
      return { state: "claimed" };
    });
  },
  async finish(actionId, result) {
    await adminDb.collection(AGENT_LINK_ACTIONS_COLLECTION).doc(actionId).update({
      status: result.status, code: result.code, leaseUntil: null, finishedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
  },
};

export const firestoreTaskEffects: TaskEffects = {
  async mailboxState(businessId) {
    const connection = await getBusinessEmailConnection(businessId);
    if (!connection) return "none";
    return connection.status === "needs_reconnect" ? "needs_reconnect" : "connected";
  },
  async notifyOwnerToReconnect(input) {
    const { push } = await notifyBusinessAdminsOfMailboxReconnect(input);
    return { pushed: push === "sent" || push === "already_sent" };
  },
  async searchKnowledge(input) {
    // The same search Sophie uses on calls: this business's published entries only.
    const settings = knowledgeSettings();
    if (!settings.apiKey) return null;
    const store = createVectorStore(adminDb);
    const { hits } = await searchPassages({
      embed: createQueryEmbedder(settings),
      nearest: (id, vector) => store.nearest(id, vector, settings.topK * FILTERED_SEARCH_FACTOR, nearMissDistance(settings.maxDistance)),
      include: passage => !isGuidePassage(passage),
      meaningLimit: settings.topK,
      maxDistance: settings.maxDistance,
      keywordCandidates: (id, terms) => store.keywordCandidates(id, terms),
    }, input.businessId, input.question);
    return packagePassages(hits).passages;
  },
};
