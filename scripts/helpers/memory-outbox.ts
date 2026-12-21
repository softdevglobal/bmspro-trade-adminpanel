import type { OutboxEntry, OutboxStore } from "../../lib/ai/agent-link/outbox";

/** An in-memory outbox that follows the Firestore store's rules (lease on claim, failed entries never due). */
export function memoryOutbox() {
  const entries = new Map<string, OutboxEntry & { supersedeKey: string | null; nextAttemptAt: number | null; lastCode: string; status: "waiting" | "failed"; alerted?: boolean }>();
  const store: OutboxStore = {
    async put(entry) { entries.set(entry.id, { ...entry, nextAttemptAt: entry.nextAttemptAt.getTime(), status: "waiting" }); },
    async removeSuperseded(key) { for (const [id, entry] of entries) if (entry.supersedeKey === key) entries.delete(id); },
    async claimDue(now, limit) {
      const due = [...entries.values()].filter(entry => entry.status === "waiting" && entry.nextAttemptAt !== null && entry.nextAttemptAt <= now.getTime()).slice(0, limit);
      for (const entry of due) entry.nextAttemptAt = now.getTime() + 120_000;
      return due.map(({ id, kind, body, attempts }) => ({ id, kind, body, attempts }));
    },
    async reschedule(id, update) { Object.assign(entries.get(id)!, { attempts: update.attempts, nextAttemptAt: update.nextAttemptAt.getTime(), lastCode: update.lastCode }); },
    async markFailed(id, update) { Object.assign(entries.get(id)!, { attempts: update.attempts, nextAttemptAt: null, lastCode: update.lastCode, status: "failed" }); },
    async keepFailed(entry) { entries.set(entry.id, { ...entry, nextAttemptAt: null, status: "failed" }); },
    async remove(id) { entries.delete(id); },
    async listFailed(limit) {
      return [...entries.values()].filter(entry => entry.status === "failed").slice(0, limit)
        .map(({ id, kind, body, attempts, lastCode }) => ({ id, kind, body, attempts, lastCode, failedAt: null }));
    },
    async listUnalerted(limit) {
      return [...entries.values()].filter(entry => entry.status === "failed" && !entry.alerted).slice(0, limit)
        .map(({ id, kind, body, attempts, lastCode }) => ({ id, kind, body, attempts, lastCode, failedAt: null }));
    },
    async markAlerted(ids) { for (const id of ids) { const entry = entries.get(id); if (entry) entry.alerted = true; } },
    async countWaiting() { return [...entries.values()].filter(entry => entry.status === "waiting").length; },
    async claimFailed(id, now) {
      const entry = entries.get(id);
      if (!entry || entry.status !== "failed") return null;
      Object.assign(entry, { status: "waiting", nextAttemptAt: now.getTime() + 120_000 });
      return { id, kind: entry.kind, body: entry.body, attempts: entry.attempts };
    },
    async removeFailed(id) {
      if (entries.get(id)?.status !== "failed") return false;
      entries.delete(id);
      return true;
    },
  };
  return { store, entries, outbox: async () => store };
}

/** A fetch that answers with the given statuses in turn (a thrown Error stands for a network failure). */
export function scriptedFetch(answers: (number | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift() ?? 202;
    if (answer instanceof Error) throw answer;
    return new Response("{}", { status: answer, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
