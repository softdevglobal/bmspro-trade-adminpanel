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
 *   and kept for a person to look at. A super admin sees failed entries in Sales, and can send one again
 *   now or dismiss it (app/api/ai/agent-link/outbox).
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

/** A failed entry as a super admin sees it: what it was about, never the stored body itself. */
export type FailedOutboxEntry = {
  id: string; kind: OutboxKind; type: string; businessId: string | null; occurredAt: string | null;
  attempts: number; lastCode: string; failedAt: string | null;
};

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
  /** Failed entries, newest first. */
  listFailed(limit: number): Promise<(OutboxEntry & { lastCode: string; failedAt: Date | null })[]>;
  countWaiting(): Promise<number>;
  /** Takes one failed entry for a send now (it is leased as waiting meanwhile). Null when it is not failed. */
  claimFailed(id: string, now: Date): Promise<OutboxEntry | null>;
  /** Deletes the entry only while it is failed. */
  removeFailed(id: string): Promise<boolean>;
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

const ID_PATTERN = /^(link|sales)_[A-Za-z0-9_.:-]{1,145}$/;
export const isOutboxId = (value: unknown): value is string => typeof value === "string" && ID_PATTERN.test(value);

/** What a stored body is about: its type, business and time. Bodies hold ids, types and times only. */
export function describeOutboxEntry(entry: OutboxEntry & { lastCode: string; failedAt: Date | null }): FailedOutboxEntry {
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(entry.body) as Record<string, unknown>; } catch { /* shown as unknown */ }
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : null);
  return {
    id: entry.id, kind: entry.kind, type: text(body.type, 60) ?? "unknown",
    businessId: text(body.businessRef, 128) ?? text(body.businessId, 128), occurredAt: text(body.occurredAt, 40),
    attempts: entry.attempts, lastCode: entry.lastCode.slice(0, 64), failedAt: entry.failedAt?.toISOString() ?? null,
  };
}

/** The Sales tab's panel: how many messages wait for a retry, and the failed ones. */
export async function outboxOverview(store: OutboxStore, limit = 50): Promise<{ waiting: number; failed: FailedOutboxEntry[] }> {
  const [waiting, failed] = await Promise.all([store.countWaiting(), store.listFailed(limit)]);
  return { waiting, failed: failed.map(describeOutboxEntry) };
}

export type RetryResult = { result: "sent" } | { result: "failed"; code: string } | { result: "not_found" };

/**
 * A super admin sends one failed message again now, for example after fixing a secret. Sent: removed.
 * Not sent: stays failed with the new code, so it can be tried again or dismissed. Never throws on a send.
 */
export async function retryOutboxEntry(id: string, deps: { store: OutboxStore; send: OutboxSender; now?: () => Date }): Promise<RetryResult> {
  const entry = await deps.store.claimFailed(id, deps.now?.() ?? new Date());
  if (!entry) return { result: "not_found" };
  const outcome = await deps.send(entry.kind, entry.body);
  if (outcome.result === "sent") {
    await deps.store.remove(entry.id);
    return { result: "sent" };
  }
  await deps.store.markFailed(entry.id, { attempts: entry.attempts + 1, lastCode: outcome.code });
  return { result: "failed", code: outcome.code };
}
