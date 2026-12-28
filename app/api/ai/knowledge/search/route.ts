/**
 * POST { question } — lets the owner test what Sophie would find, using the
 * exact retrieval Sophie uses (published entries of the owner's business only).
 * Works before AI_VOICE_KNOWLEDGE_ENABLED is turned on, so owners can check
 * their answers first. Does not record unanswered questions.
 */
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { knowledgeQuestionArguments } from "@/lib/ai/mcp/tools/action-schemas";
import { hasActiveAiPackage } from "@/lib/ai/package-access";
import { adminDb } from "@/lib/firebase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  if (!await hasActiveAiPackage(adminDb, auth.businessId)) return json({ ok: false, error: "An active AI package with remaining minutes is required." }, 403);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ ok: false, error: "Invalid request body." }, 400); }
  // `guidesOnly` is the Tech support page's test box.
  const { guidesOnly, ...rest } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const parsed = knowledgeQuestionArguments.safeParse(rest);
  if (!parsed.success) return json({ ok: false, error: "Ask a question of 3–300 characters." }, 400);

  try {
    const { consumeRateLimits } = await import("@/lib/security/rate-limit");
    if (!await consumeRateLimits([{ key: `ai-knowledge-test:${auth.businessId}`, limit: 30, windowMs: 60_000 }])) {
      return json({ ok: false, error: "Too many test questions. Wait a minute and try again." }, 429);
    }
    const [{ adminDb }, { createQueryEmbedder }, { createVectorStore }, { knowledgeSettings }, { searchPassages, nearMissDistance, isGuidePassage, FILTERED_SEARCH_FACTOR }] = await Promise.all([
      import("@/lib/firebase/admin"), import("@/lib/ai/rag/embeddings"), import("@/lib/ai/rag/vector-store"), import("@/lib/ai/rag/settings"),
      import("@/lib/ai/rag/retriever"),
    ]);
    const settings = knowledgeSettings();
    const store = createVectorStore(adminDb);
    // Same search as Sophie: keyword matches first, then matches by meaning.
    const { hits, stats } = await searchPassages({
      embed: createQueryEmbedder(settings),
      nearest: (businessId, vector) => store.nearest(businessId, vector, settings.topK * (guidesOnly === true ? FILTERED_SEARCH_FACTOR : 1), nearMissDistance(settings.maxDistance)),
      ...(guidesOnly === true ? { include: isGuidePassage, meaningLimit: settings.topK } : {}),
      maxDistance: settings.maxDistance,
      keywordCandidates: (businessId, terms) => store.keywordCandidates(businessId, terms),
    }, auth.businessId, parsed.data.question);
    return json({
      ok: true,
      status: hits.length ? "FOUND" : "NO_MATCH",
      durationMs: Math.round(stats.totalMs),
      timings: { embedMs: stats.embedMs, nearestMs: stats.nearestMs, keywordMs: stats.keywordMs, totalMs: stats.totalMs },
      // Closest entry by meaning, even if it was just too far to be used.
      closestDistance: stats.closestDistance === null ? null : Number(stats.closestDistance.toFixed(3)),
      maxDistance: settings.maxDistance,
      voiceEnabled: settings.enabled,
      matches: hits.map((hit, index) => ({
        sourceId: hit.sourceId, title: hit.sourceTitle, text: hit.text,
        // Meaning distance when there is one (a keyword-only match has none and reports 0).
        distance: Number((stats.hits[index].distance ?? hit.distance).toFixed(3)),
        matchedBy: stats.hits[index].keyword ? (stats.hits[index].distance === null ? "keyword" : "both") : "meaning",
      })),
    });
  } catch {
    return json({ ok: false, error: "Search is unavailable. Check that the knowledge index is ready." }, 503);
  }
}
