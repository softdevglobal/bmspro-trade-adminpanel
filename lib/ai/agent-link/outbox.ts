/**
 * Keeps signed messages to Command Center that could not be delivered, and retries them.
 * Two kinds use it: mailbox reports to the Super Agent and sales product events.
 *
 * - Only a network failure, a 429 or a 5xx is retried. A 4xx means the message or the setup is wrong,
 *   so the message is dropped with a warning (the status code only).
 * - The body is stored exactly as first built, with the same event id, so Command Center can drop a
 *   duplicate. It is signed again on each attempt, because a signature is valid for five minutes only.
 * - A newer mailbox state replaces an older one still waiting (same supersede key), so a late retry
 *   never reopens an incident for a mailbox that was fixed in the meantime.
 * - Backoff doubles from two minutes, up to six hours. After MAX_ATTEMPTS the entry is marked failed
 *   and kept for a person to look at.
 *
 * Bodies hold ids, types, codes and times only: never addresses, names or message content.
 */
export const AGENT_LINK_OUTBOX_COLLECTION = "ai_agent_link_outbox";
export const OUTBOX_MAX_ATTEMPTS = 8;
export const OUTBOX_LEASE_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

export type OutboxKind = "agent-link-event" | "sales-event";

export type SendOutcome =
  | { result: "sent" }
  | { result: "retry"; code: string }
  | { result: "rejected"; code: string };

/** Signs and sends one stored body. Never throws. */
export type OutboxSender = (kind: OutboxKind, body: string) => Promise<SendOutcome>;

export type OutboxEntry = { id: string; kind: OutboxKind; body: string; attempts: number };

export type OutboxStore = {
  /** Creates or replaces a waiting entry. */
  put(entry: OutboxEntry & { supersedeKey: string | null; nextAttemptAt: Date; lastCode: string }): Promise<void>;
  /** Deletes waiting entries with this key. */
  removeSuperseded(supersedeKey: string): Promise<void>;
  /** Leases up to `limit` entries that are due, so a parallel run skips them. */
  claimDue(now: Date, limit: number): Promise<OutboxEntry[]>;
  reschedule(id: string, update: { attempts: number; nextAttemptAt: Date; lastCode: string }): Promise<void>;
  markFailed(id: string, update: { attempts: number; lastCode: string }): Promise<void>;
  remove(id: string): Promise<void>;
};

/** What to do with an HTTP status from Command Center. */
export function outcomeForStatus(status: number): SendOutcome {
  if (status >= 200 && status < 300) return { result: "sent" };
  if (status === 429 || status >= 500) return { result: "retry", code: `HTTP_${status}` };
  return { result: "rejected", code: `HTTP_${status}` };
}

/** Wait before the next attempt, after `attempts` failed ones: 2, 4, 8 … minutes, at most six hours. */
export function backoffMs(attempts: number): number {
  return Math.min(2 ** Math.max(1, attempts) * 60_000, MAX_BACKOFF_MS);
}

/** Firestore document ids cannot contain "/"; event ids never do, but keep the id safe anyway. */
export function outboxId(kind: OutboxKind, eventId: string): string {
  return `${kind === "sales-event" ? "sales" : "link"}_${eventId.replace(/[^A-Za-z0-9_.:-]/g, "_")}`.slice(0, 150);
}

export type DeliverResult = "sent" | "queued" | "failed";

/**
 * Sends once now. A retryable failure is stored for the outbox cron. Never throws: the caller is a mailbox
 * sync, a sign-up or a Stripe webhook, and none of them may fail because Command Center is unreachable.
 */
export async function deliverWithOutbox(
  message: { kind: OutboxKind; eventId: string; body: string; supersedeKey?: string | null },
  deps: { send: OutboxSender; store: () => Promise<OutboxStore>; now?: () => Date },
): Promise<DeliverResult> {
  const now = deps.now?.() ?? new Date();
  if (message.supersedeKey) {
    try { await (await deps.store()).removeSuperseded(message.supersedeKey); } catch { /* a stale entry is still deduplicated by Command Center */ }
  }
  const outcome = await deps.send(message.kind, message.body);
  if (outcome.result === "sent") return "sent";
  if (outcome.result === "rejected") {
    console.warn("[agent-link] Command Center refused a message", { kind: message.kind, code: outcome.code });
    return "failed";
  }
  try {
    await (await deps.store()).put({
      id: outboxId(message.kind, message.eventId), kind: message.kind, body: message.body, attempts: 1,
      supersedeKey: message.supersedeKey ?? null, nextAttemptAt: new Date(now.getTime() + backoffMs(1)), lastCode: outcome.code,
    });
    return "queued";
  } catch {
    console.warn("[agent-link] A message could not be kept for retry", { kind: message.kind, code: outcome.code });
    return "failed";
  }
}

export type OutboxRunResult = { claimed: number; sent: number; retried: number; failed: number; dropped: number };

/** One pass of the outbox cron. */
export async function runOutbox(deps: { store: OutboxStore; send: OutboxSender; now?: () => Date; limit?: number }): Promise<OutboxRunResult> {
  const now = deps.now?.() ?? new Date();
  const counts: OutboxRunResult = { claimed: 0, sent: 0, retried: 0, failed: 0, dropped: 0 };
  const entries = await deps.store.claimDue(now, deps.limit ?? 20);
  counts.claimed = entries.length;
  for (const entry of entries) {
    const outcome = await deps.send(entry.kind, entry.body);
    if (outcome.result === "sent") {
      await deps.store.remove(entry.id);
      counts.sent++;
      continue;
    }
    if (outcome.result === "rejected") {
      console.warn("[agent-link] Command Center refused a retried message", { kind: entry.kind, code: outcome.code });
      await deps.store.remove(entry.id);
      counts.dropped++;
      continue;
    }
    const attempts = entry.attempts + 1;
    if (attempts >= OUTBOX_MAX_ATTEMPTS) {
      await deps.store.markFailed(entry.id, { attempts, lastCode: outcome.code });
      counts.failed++;
    } else {
      await deps.store.reschedule(entry.id, { attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), lastCode: outcome.code });
      counts.retried++;
    }
  }
  return counts;
}
