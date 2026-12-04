import type { Firestore } from "firebase-admin/firestore";

import { agentName, DEFAULT_AGENT_NAME } from "./agent-identity";

/** The business's agent name, for server-written wording. A failed read never blocks the message. */
export async function agentNameFor(db: Firestore, businessId: string): Promise<string> {
  try {
    return agentName((await db.collection("businesses").doc(businessId).get()).data()?.sophieAgentName);
  } catch {
    return DEFAULT_AGENT_NAME;
  }
}
