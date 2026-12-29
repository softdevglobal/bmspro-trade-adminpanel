import { authenticateVoiceBridgeCredential } from "@/lib/ai/config";
import { agentName, agentVoice } from "@/lib/ai/agent-identity";
import { getAiAllowanceBudget } from "@/lib/ai/package-access";
import { reserveAiAllowance } from "@/lib/ai/usage/allowance-ledger";
import { adminDb } from "@/lib/firebase/admin";

export const runtime = "nodejs";
const json = (value: unknown, status = 200, timing?: string) => Response.json(value, {
  status, headers: { "Cache-Control": "no-store", ...(timing && { "Server-Timing": timing }) },
});

/** Authenticated route discovery, separate from the two business MCP tools. */
export async function POST(request: Request) {
  const started = performance.now();
  const auth = authenticateVoiceBridgeCredential(request);
  if (!auth.ok) return json({ error: "Trade voice discovery is unavailable or unauthorized." }, auth.status);
  try {
    const [{ consumeRateLimits }, { lookupVoiceDidRoute }] = await Promise.all([
      import("@/lib/security/rate-limit"), import("@/lib/ai/data/did-mappings"),
    ]);
    if (!await consumeRateLimits([{ key: "trade-voice-discovery", limit: 240, windowMs: 60_000 }])) {
      return json({ error: "Trade voice discovery limit reached." }, 429);
    }
    const lookupStarted = performance.now();
    const route = await lookupVoiceDidRoute(auth.did);
    const timing = `trade;dur=${Math.round(performance.now() - started)}, did;dur=${Math.round(performance.now() - lookupStarted)}`;
    if (route.state === "disabled") return json({ error: "This Trade number or business is disabled." }, 403);
    if (route.state === "unmapped") return json({ matched: false, did: auth.did });
    const callId = request.headers.get("x-bmspro-call-id")?.trim() ?? "";
    let allowanceReservationId: string | undefined;
    let maxAiServiceMs: number | undefined;
    let aiEnabled = false;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)) {
      const budget = await getAiAllowanceBudget(adminDb, route.binding.businessId);
      const callCapMs = budget ? Math.min(10 * 60_000, budget.allowanceMs - budget.usedMs, budget.period.end - Date.now()) : 0;
      if (budget && callCapMs >= 30_000) {
        const reservation = await reserveAiAllowance(adminDb, { businessId: route.binding.businessId,
          id: callId, period: budget.period, allowanceMs: budget.allowanceMs,
          baselineUsedMs: budget.usedMs, reserveMs: callCapMs });
        aiEnabled = reservation !== "unavailable";
        if (aiEnabled) { allowanceReservationId = callId; maxAiServiceMs = callCapMs; }
      }
    }
    const { businessName, timezone } = route.business;
    const profile = typeof businessName === "string" && businessName.trim()
      ? { businessName, timezone: timezone || "Australia/Melbourne",
          agentName: agentName(route.business.sophieAgentName), agentVoice: agentVoice(route.business.sophieAgentVoice) }
      : undefined;
    return json({ matched: true, brand: "trade", ...route.binding, aiEnabled, profile,
      ...(allowanceReservationId && { allowanceReservationId, maxAiServiceMs }),
      forwardingExtension: route.forwardingExtension, ...(route.callback && { callback: route.callback }) }, 200, timing);
  } catch { return json({ error: "Trade voice routing is unavailable." }, 503); }
}

export function GET() { return json({ error: "Use authenticated POST requests." }, 405); }
