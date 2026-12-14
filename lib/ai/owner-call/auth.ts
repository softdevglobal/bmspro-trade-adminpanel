import { aiCancellationEffective } from "@/lib/ai/package-access";
import "server-only";

import { adminDb } from "@/lib/firebase/admin";
import { requireBusinessMember } from "@/lib/onboarding/server";
import { isTenantAccessAllowed } from "@/lib/onboarding/business-status";
import { aiMemberProfileAllowed, businessProfileAllowed } from "@/lib/auth/access-state";
import { agentName, agentVoice } from "@/lib/ai/agent-identity";

export async function requireSophieOwner(request: Request) {
  const auth = await requireBusinessMember(request);
  if (!auth.ok) return auth;
  if (auth.role !== "owner") {
    return { ok: false as const, status: 403, error: "Business owner access required." };
  }
  const [businessSnapshot, userSnapshot] = await Promise.all([
    adminDb.collection("businesses").doc(auth.businessId).get(),
    adminDb.collection("users").doc(auth.uid).get(),
  ]);
  const business = businessSnapshot.data();
  if (!aiMemberProfileAllowed(auth, userSnapshot.data()) || !businessProfileAllowed(business) ||
      business?.ownerUid !== auth.uid || business.isActive !== true ||
      !isTenantAccessAllowed(business.status, business.isActive)) {
    return { ok: false as const, status: 403, error: "Business owner access required." };
  }
  if (await aiCancellationEffective(adminDb, auth.businessId)) return { ok: false as const, status: 403, error: "Activate an AI package to use this feature." };
  return {
    ...auth,
    timezone: typeof business.timezone === "string" ? business.timezone : null,
    sophieTalkEnabled: business.sophieTalkEnabled === true,
    agentName: agentName(business.sophieAgentName),
    agentVoice: agentVoice(business.sophieAgentVoice),
    sophieLiveListenEnabled: business.sophieLiveListenEnabled === true,
  };
}

export async function requireOwnerBriefing(request: Request) {
  const auth = await requireSophieOwner(request);
  if (!auth.ok) return auth;
  if (!auth.sophieTalkEnabled) {
    return { ok: false as const, status: 403, error: "Enable Talk to Sophie in Business settings." };
  }
  return auth;
}
