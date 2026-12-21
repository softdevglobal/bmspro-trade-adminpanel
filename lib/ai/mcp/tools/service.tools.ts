import "server-only";
import type { VoiceBusiness } from "../../config";
import { businessProfileAllowed } from "@/lib/auth/access-state";
import { agentName, agentVoice } from "@/lib/ai/agent-identity";

/**
 * Every MCP request checks current business state. Authorization must not reuse
 * a cross-request cache after a tenant is suspended or disabled.
 */
export function clearVoiceBusinessCache(_businessId?: string) {
  // Kept for existing invalidation callers; authorization is no longer cached.
}

export async function createTradeServiceTools(binding: VoiceBusiness) {
  const [{ adminDb }, { isTenantAccessAllowed }] = await Promise.all([
    import("@/lib/firebase/admin"), import("@/lib/onboarding/business-status"),
  ]);
  // A fresh service instance is created per MCP request. Share its business
  // read between tool registration and execution, never across requests.
  const loadBusiness = async () => {
    const data = (await adminDb.collection("businesses").doc(binding.businessId).get()).data();
    if (!data || !businessProfileAllowed(data) || !isTenantAccessAllowed(data.status, data.isActive)) {
      throw new Error("Business unavailable.");
    }
    return data;
  };
  let snapshot: ReturnType<typeof loadBusiness> | undefined;
  const business = () => snapshot ??= loadBusiness();
  return {
    business,
    profile: async () => {
      const data = await business();
      return { brand: "trade", ...binding, businessName: data.businessName, address: data.businessAddress,
        phone: data.businessPhone, email: data.businessEmail, timezone: data.timezone || "Australia/Melbourne",
        agentName: agentName(data.sophieAgentName), agentVoice: agentVoice(data.sophieAgentVoice) };
    },
    services: async () => {
      // Both reads at once; if the business is inactive, business() throws and nothing is returned.
      const [, snapshot] = await Promise.all([
        business(),
        adminDb.collection("services").where("businessId", "==", binding.businessId).get(),
      ]);
      return snapshot.docs.filter(doc => doc.data().isActive === true).map(doc => {
        const data = doc.data();
        const description = typeof data.description === "string" ? data.description.replace(/\s+/g, " ").trim().slice(0, 180) : "";
        const tasks = Array.isArray(data.tasks) ? data.tasks.slice(0, 4)
          .map((task: { title?: unknown }) => typeof task?.title === "string" ? task.title.replace(/\s+/g, " ").trim().slice(0, 70) : "")
          .filter(Boolean) : [];
        return { id: doc.id, name: data.name, description, tasks,
          businessType: data.businessType, defaultDurationMin: data.defaultDurationMin };
      });
    },
  };
}
