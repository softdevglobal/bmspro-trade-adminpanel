"use client";

import { agentName } from "@/lib/ai/agent-identity";
import { useBusinessProfile } from "@/lib/business/business-profile-context";

/** The name the owner gave their agent (Settings → Agent name and voice), or the default. */
export function useAgentName(): string {
  return agentName(useBusinessProfile()?.sophieAgentName);
}
