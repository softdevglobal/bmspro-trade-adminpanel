/**
 * Unit tests for the Super Agent link: signatures, mailbox reports to Command Center and the task endpoint's
 * once-only handling.
 *
 * Run: npm run test:agent-link
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import { agentLinkConfig, type AgentLinkConfig } from "../lib/ai/agent-link/config";
import { alertNewFailures, backoffMs, describeOutboxEntry, failedReason, isOutboxId, outboxAlertEmail, outcomeForStatus, OUTBOX_MAX_ATTEMPTS, outboxOverview, retryOutboxEntry, runOutbox, type OutboxAlert } from "../lib/ai/agent-link/outbox";
import { outboxAlertAddress, outboxAlertNotifier } from "../lib/ai/agent-link/outbox-alert";
import { reportSalesEvent } from "../lib/sales/product-events";
import { reportMailboxEvent, sendAgentLinkEvent } from "../lib/ai/agent-link/report";
import { linkSignature, signLinkRequest, verifyLinkRequest } from "../lib/ai/agent-link/signing";
import { handleAgentLinkTask, type AgentLinkTask, type ClaimResult, type TaskEffects, type TaskStore } from "../lib/ai/agent-link/tasks";
import { memoryOutbox, scriptedFetch } from "./helpers/memory-outbox";

const EVENTS_SECRET = "trade-events-secret-for-tests-only-012345";
const TASKS_SECRET = "trade-tasks-secret-for-tests-only-0123456";
const enabled: AgentLinkConfig = { enabled: true, eventsSecret: EVENTS_SECRET, tasksSecret: TASKS_SECRET, commandCenterUrl: "https://command.example.test/api" };

describe("agent-link signing", () => {
  it("matches Command Center's scheme and rejects changed bodies, wrong secrets and stale timestamps", () => {
    const now = new Date("2026-12-07T00:00:00.000Z");
    const body = JSON.stringify({ hello: "world" });
    const headers = signLinkRequest(TASKS_SECRET, body, now);
    const timestamp = headers["x-bmspro-link-timestamp"];
    const signature = headers["x-bmspro-link-signature"];
    assert.equal(signature, linkSignature(TASKS_SECRET, Math.floor(now.getTime() / 1000), body));
    assert.equal(verifyLinkRequest({ secret: TASKS_SECRET, rawBody: body, timestamp, signature, now }), true);
    assert.equal(verifyLinkRequest({ secret: TASKS_SECRET, rawBody: `${body} `, timestamp, signature, now }), false);
    assert.equal(verifyLinkRequest({ secret: EVENTS_SECRET, rawBody: body, timestamp, signature, now }), false);
    assert.equal(verifyLinkRequest({ secret: TASKS_SECRET, rawBody: body, timestamp, signature, now: new Date(now.getTime() + 301_000) }), false);
    assert.equal(verifyLinkRequest({ secret: TASKS_SECRET, rawBody: body, timestamp: null, signature, now }), false);
  });

  it("is off by default and refuses short, placeholder or reused secrets", () => {
    assert.equal(agentLinkConfig({}).enabled, false);
    assert.equal(agentLinkConfig({ AGENT_LINK_TRADE_EVENTS_SECRET: "short" }).eventsSecret, null);
    assert.equal(agentLinkConfig({ AGENT_LINK_TRADE_EVENTS_SECRET: `REPLACE_${"x".repeat(40)}` }).eventsSecret, null);
    assert.equal(agentLinkConfig({ AGENT_LINK_TRADE_EVENTS_SECRET: EVENTS_SECRET, AGENT_LINK_TRADE_TASKS_SECRET: EVENTS_SECRET }).eventsSecret, null);
    assert.equal(agentLinkConfig({ AGENT_LINK_TRADE_TASKS_SECRET: TASKS_SECRET, AI_VOICE_BRIDGE_SECRET: TASKS_SECRET }).tasksSecret, null);
    const config = agentLinkConfig({ AGENT_LINK_ENABLED: "true", AGENT_LINK_TRADE_EVENTS_SECRET: EVENTS_SECRET, AGENT_LINK_TRADE_TASKS_SECRET: TASKS_SECRET, COMMAND_CENTRE_BACKEND_URL: "https://command.example.test/api/", NODE_ENV: "production" });
    assert.deepEqual(config, enabled);
    assert.equal(agentLinkConfig({ COMMAND_CENTRE_BACKEND_URL: "http://command.example.test/api", NODE_ENV: "production" }).commandCenterUrl, null);
  });
});

describe("mailbox reports", () => {
  it("sends a signed report with ids and codes only", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response("{}", { status: 202 }); }) as unknown as typeof fetch;
    const now = new Date("2026-12-07T00:00:00.000Z");
    const result = await reportMailboxEvent(
      { type: "mailbox.disconnected", businessId: "biz_test_1", connectionId: "biz_test_1_google_abc123", provider: "google", code: "invalid_grant" },
      { config: enabled, fetcher, now: () => now },
    );
    assert.equal(result, "sent");
    assert.equal(calls[0]!.url, "https://command.example.test/api/agent-link/events");
    const body = String(calls[0]!.init.body);
    const parsed = JSON.parse(body);
    assert.deepEqual({ type: parsed.type, product: parsed.product, businessId: parsed.businessId, detail: parsed.detail },
      { type: "mailbox.disconnected", product: "trade", businessId: "biz_test_1", detail: { provider: "google", connectionId: "biz_test_1_google_abc123", code: "invalid_grant" } });
    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get("x-bmspro-product"), "trade");
    assert.equal(verifyLinkRequest({ secret: EVENTS_SECRET, rawBody: body, timestamp: headers.get("x-bmspro-link-timestamp"), signature: headers.get("x-bmspro-link-signature"), now }), true);
  });

  it("does nothing while off, leaves out anything that is not a plain code, and never throws", async () => {
    let called = false;
    const fetcher = (async () => { called = true; throw new Error("down"); }) as unknown as typeof fetch;
    const report = { type: "mailbox.reconnected" as const, businessId: "biz_test_1", connectionId: "c1", provider: "yahoo" as const };
    assert.equal(await reportMailboxEvent(report, { config: { ...enabled, enabled: false }, fetcher }), "disabled");
    assert.equal(called, false);
    assert.equal(await reportMailboxEvent({ ...report, businessId: "has/slash" }, { config: enabled, fetcher }), "skipped");
    assert.equal(await reportMailboxEvent(report, { config: { ...enabled, eventsSecret: null }, fetcher }), "skipped");
    const kept = memoryOutbox();
    assert.equal(await reportMailboxEvent(report, { config: enabled, fetcher, outbox: kept.outbox }), "queued");
    assert.equal(kept.entries.size, 1);
    let sent = "";
    const capture = (async (_url: string, init: RequestInit) => { sent = String(init.body); return new Response("{}", { status: 202 }); }) as unknown as typeof fetch;
    await reportMailboxEvent({ ...report, code: "owner@example.test has no access" }, { config: enabled, fetcher: capture });
    assert.deepEqual(JSON.parse(sent).detail, { provider: "other", connectionId: "c1" });
  });
});

describe("outbox for mailbox reports", () => {
  const report = { businessId: "biz_test_1", connectionId: "c1", provider: "google" as const };

  it("keeps a report Command Center could not take, then sends it once due, signed again", async () => {
    const kept = memoryOutbox();
    let now = new Date("2026-12-07T00:00:00.000Z");
    const first = scriptedFetch([503]);
    assert.equal(await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: first.fetcher, now: () => now, outbox: kept.outbox }), "queued");
    const stored = [...kept.entries.values()][0]!;
    assert.equal(stored.attempts, 1);
    assert.equal(stored.nextAttemptAt, now.getTime() + backoffMs(1));
    const retry = scriptedFetch([202]);
    const send = (_kind: string, body: string) => sendAgentLinkEvent(body, { config: enabled, fetcher: retry.fetcher, now: () => now });
    assert.deepEqual(await runOutbox({ store: kept.store, send, now: () => now }), { claimed: 0, sent: 0, retried: 0, failed: 0, rejected: 0 });
    now = new Date(now.getTime() + 10 * 60_000);
    assert.equal((await runOutbox({ store: kept.store, send, now: () => now })).sent, 1);
    assert.equal(kept.entries.size, 0);
    const body = String(retry.calls[0]!.init.body);
    assert.equal(body, String(first.calls[0]!.init.body), "the same body and event id");
    const headers = new Headers(retry.calls[0]!.init.headers);
    assert.equal(verifyLinkRequest({ secret: EVENTS_SECRET, rawBody: body, timestamp: headers.get("x-bmspro-link-timestamp"), signature: headers.get("x-bmspro-link-signature"), now }), true);
  });

  it("keeps a refused report as failed, backs off on repeated failures and gives up after the last attempt", async () => {
    const kept = memoryOutbox();
    const now = new Date("2026-12-07T00:00:00.000Z");
    assert.equal(await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([400]).fetcher, outbox: kept.outbox }), "failed");
    const refused = [...kept.entries.values()][0]!;
    assert.deepEqual([kept.entries.size, refused.status, refused.nextAttemptAt, refused.lastCode], [1, "failed", null, "HTTP_400"], "kept, never retried");
    assert.deepEqual((await outboxOverview(kept.store)).failed.map(entry => entry.reason), ["refused"]);
    assert.equal((await runOutbox({ store: kept.store, send: async () => ({ result: "sent" }), now: () => new Date(now.getTime() + 24 * 60 * 60_000) })).claimed, 0);
    // A newer state for the same mailbox replaces it, like a waiting one.
    await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([new Error("offline")]).fetcher, now: () => now, outbox: kept.outbox });
    assert.equal(kept.entries.has(refused.id), false);
    let clock = now.getTime();
    const down = scriptedFetch(Array.from({ length: OUTBOX_MAX_ATTEMPTS }, () => 500));
    const send = (_kind: string, body: string) => sendAgentLinkEvent(body, { config: enabled, fetcher: down.fetcher });
    for (let attempt = 2; attempt <= OUTBOX_MAX_ATTEMPTS; attempt++) {
      clock += 7 * 60 * 60_000;
      await runOutbox({ store: kept.store, send, now: () => new Date(clock) });
      const entry = [...kept.entries.values()][0]!;
      assert.equal(entry.attempts, attempt);
      if (attempt < OUTBOX_MAX_ATTEMPTS) assert.equal(entry.nextAttemptAt, clock + backoffMs(attempt));
    }
    const failed = [...kept.entries.values()][0]!;
    assert.equal(failed.status, "failed");
    assert.equal(failed.lastCode, "HTTP_500");
    assert.equal((await runOutbox({ store: kept.store, send, now: () => new Date(clock + 24 * 60 * 60_000) })).claimed, 0);
    assert.equal(backoffMs(20), 6 * 60 * 60_000, "backoff is capped at six hours");
  });

  it("retries setup problems (401, 403, 404), keeps a retried message Command Center refuses, and names each reason", async () => {
    for (const status of [401, 403, 404, 429, 500, 503]) assert.deepEqual(outcomeForStatus(status), { result: "retry", code: `HTTP_${status}` }, String(status));
    for (const status of [400, 409, 413, 422]) assert.deepEqual(outcomeForStatus(status), { result: "rejected", code: `HTTP_${status}` }, String(status));
    assert.deepEqual(["HTTP_401", "HTTP_403", "HTTP_404", "DISABLED", "HTTP_400", "HTTP_422", "HTTP_429", "HTTP_503", "NETWORK", ""].map(failedReason),
      ["setup", "setup", "setup", "setup", "refused", "refused", "unreachable", "unreachable", "unreachable", "unreachable"]);

    const kept = memoryOutbox();
    let clock = new Date("2026-12-07T00:00:00.000Z").getTime();
    // Command Center's Super Agent is off or not deployed yet: the report waits instead of being lost.
    assert.equal(await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([404]).fetcher, now: () => new Date(clock), outbox: kept.outbox }), "queued");
    const id = [...kept.entries.keys()][0]!;
    clock += 10 * 60_000;
    const refusing = scriptedFetch([422]);
    const send = (_kind: string, body: string) => sendAgentLinkEvent(body, { config: enabled, fetcher: refusing.fetcher, now: () => new Date(clock) });
    assert.deepEqual(await runOutbox({ store: kept.store, send, now: () => new Date(clock) }), { claimed: 1, sent: 0, retried: 0, failed: 0, rejected: 1 });
    assert.deepEqual([kept.entries.get(id)!.status, kept.entries.get(id)!.attempts, kept.entries.get(id)!.lastCode], ["failed", 2, "HTTP_422"]);
    // A setup problem that outlasts every retry is kept as failed with the setup reason.
    kept.entries.get(id)!.lastCode = "HTTP_401";
    assert.deepEqual((await outboxOverview(kept.store)).failed.map(entry => [entry.reason, entry.lastCode]), [["setup", "HTTP_401"]]);
  });

  it("a newer mailbox state replaces an older one still waiting, so a late retry cannot reopen an incident", async () => {
    const kept = memoryOutbox();
    await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([new Error("offline")]).fetcher, outbox: kept.outbox });
    assert.equal(kept.entries.size, 1);
    const sent = scriptedFetch([202]);
    assert.equal(await reportMailboxEvent({ ...report, type: "mailbox.reconnected" }, { config: enabled, fetcher: sent.fetcher, outbox: kept.outbox }), "sent");
    assert.equal(kept.entries.size, 0);
    await reportMailboxEvent({ ...report, businessId: "biz_other", type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([503]).fetcher, outbox: kept.outbox });
    await reportMailboxEvent({ ...report, type: "mailbox.removed" }, { config: enabled, fetcher: scriptedFetch([202]).fetcher, outbox: kept.outbox });
    assert.equal(kept.entries.size, 1, "another business's report is kept");
  });

  it("a super admin sees failed messages without their bodies, sends one again or dismisses it", async () => {
    const kept = memoryOutbox();
    const now = new Date("2026-12-07T00:00:00.000Z");
    await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([503]).fetcher, now: () => now, outbox: kept.outbox });
    await reportMailboxEvent({ ...report, businessId: "biz_other", type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([503]).fetcher, now: () => now, outbox: kept.outbox });
    const [first, second] = [...kept.entries.keys()];
    for (const id of [first!, second!]) await kept.store.markFailed(id, { attempts: OUTBOX_MAX_ATTEMPTS, lastCode: "HTTP_503" });
    await reportMailboxEvent({ ...report, businessId: "biz_waiting", type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([503]).fetcher, now: () => now, outbox: kept.outbox });

    const overview = await outboxOverview(kept.store);
    assert.equal(overview.waiting, 1);
    assert.deepEqual(overview.failed.map(entry => [entry.kind, entry.type, entry.businessId, entry.attempts, entry.lastCode]), [
      ["agent-link-event", "mailbox.disconnected", "biz_test_1", OUTBOX_MAX_ATTEMPTS, "HTTP_503"],
      ["agent-link-event", "mailbox.disconnected", "biz_other", OUTBOX_MAX_ATTEMPTS, "HTTP_503"],
    ]);
    assert.ok(overview.failed.every(entry => !("body" in entry)));
    assert.ok(isOutboxId(first) && !isOutboxId("../x") && !isOutboxId("other_abc"));

    // Still down: stays failed with the new code and one more attempt, for another try or a dismiss.
    const still = scriptedFetch([400]);
    const send = (_kind: string, body: string) => sendAgentLinkEvent(body, { config: enabled, fetcher: still.fetcher, now: () => now });
    assert.deepEqual(await retryOutboxEntry(first!, { store: kept.store, send, now: () => now }), { result: "failed", code: "HTTP_400" });
    assert.deepEqual([kept.entries.get(first!)!.status, kept.entries.get(first!)!.attempts, kept.entries.get(first!)!.lastCode], ["failed", OUTBOX_MAX_ATTEMPTS + 1, "HTTP_400"]);
    // Fixed: sent with the same body, signed now, and removed.
    const fixed = scriptedFetch([202]);
    const sendFixed = (_kind: string, body: string) => sendAgentLinkEvent(body, { config: enabled, fetcher: fixed.fetcher, now: () => now });
    assert.deepEqual(await retryOutboxEntry(first!, { store: kept.store, send: sendFixed, now: () => now }), { result: "sent" });
    assert.equal(kept.entries.has(first!), false);
    assert.equal(JSON.parse(String(fixed.calls[0]!.init.body)).businessId, "biz_test_1");
    assert.deepEqual(await retryOutboxEntry(first!, { store: kept.store, send: sendFixed, now: () => now }), { result: "not_found" });
    // A message still waiting for the cron is not the person's to send or dismiss.
    const waiting = [...kept.entries.values()].find(entry => entry.status === "waiting")!;
    assert.deepEqual(await retryOutboxEntry(waiting.id, { store: kept.store, send: sendFixed, now: () => now }), { result: "not_found" });
    assert.equal(await kept.store.removeFailed(waiting.id), false);
    assert.equal(await kept.store.removeFailed(second!), true);
    assert.deepEqual((await outboxOverview(kept.store)).failed, []);
    assert.equal(fixed.calls.length, 1);

    assert.equal(describeOutboxEntry({ id: "link_x", kind: "sales-event", body: "not json", attempts: 8, lastCode: "HTTP_500", failedAt: null }).type, "unknown");
  });

  it("alerts once about newly failed messages, with counts and reasons only, and tries again when the alert fails", async () => {
    const kept = memoryOutbox();
    const now = new Date("2026-12-07T00:00:00.000Z");
    // One refused mailbox report, one sales event that failed every retry, and one still waiting.
    await reportMailboxEvent({ ...report, type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([422]).fetcher, now: () => now, outbox: kept.outbox });
    const lead = "a".repeat(64);
    const sales = { enabled: true, secret: "sales-events-secret-for-tests-only-0123456", commandCenterUrl: "https://command.example.test/api" };
    await reportSalesEvent({ type: "subscription.paid", businessId: "biz_paid", leadRef: lead, occurredAt: now }, { config: sales, fetcher: scriptedFetch([503]).fetcher, now: () => now, outbox: kept.outbox });
    const paid = [...kept.entries.values()].find(entry => entry.kind === "sales-event")!;
    await kept.store.markFailed(paid.id, { attempts: OUTBOX_MAX_ATTEMPTS, lastCode: "HTTP_503" });
    await reportMailboxEvent({ ...report, businessId: "biz_waiting", type: "mailbox.disconnected" }, { config: enabled, fetcher: scriptedFetch([503]).fetcher, now: () => now, outbox: kept.outbox });

    assert.deepEqual(await alertNewFailures({ store: kept.store, notify: null }), { alerted: 0 }, "off without an alert address");
    const sent: OutboxAlert[] = [];
    let deliver = false;
    const notify = async (alert: OutboxAlert) => { sent.push(alert); return deliver; };
    assert.deepEqual(await alertNewFailures({ store: kept.store, notify }), { alerted: 0 }, "not marked when the email fails");
    deliver = true;
    assert.deepEqual(await alertNewFailures({ store: kept.store, notify }), { alerted: 2 });
    assert.deepEqual(sent[1], { total: 2, byReason: { setup: 0, refused: 1, unreachable: 1 }, byType: { "mailbox.disconnected": 1, "subscription.paid": 1 } });
    assert.deepEqual(await alertNewFailures({ store: kept.store, notify }), { alerted: 0 }, "each failure is alerted once");
    assert.equal(sent.length, 2);

    const email = outboxAlertEmail(sent[1]!, "https://trade.example.test/dashboard/sales");
    assert.equal(email.subject, "BMS Pro Trade: 2 messages to Command Center failed");
    assert.match(email.htmlBody, /1 × Refused by Command Center/);
    assert.match(email.htmlBody, /1 × First payment/);
    assert.match(email.htmlBody, /href="https:\/\/trade\.example\.test\/dashboard\/sales"/);
    for (const value of ["biz_test_1", "biz_paid", lead]) assert.equal(email.htmlBody.includes(value), false, "no business or lead ids");
    assert.match(outboxAlertEmail({ total: 1, byReason: { setup: 1, refused: 0, unreachable: 0 }, byType: { "<b>x</b>": 1 } }, null).htmlBody, /&lt;b&gt;x&lt;\/b&gt;/);

    assert.equal(outboxAlertAddress({}), null);
    assert.equal(outboxAlertAddress({ AGENT_LINK_ALERT_EMAIL: "not an address" }), null);
    assert.equal(outboxAlertAddress({ AGENT_LINK_ALERT_EMAIL: " ops@example.test " }), "ops@example.test");
    assert.equal(outboxAlertNotifier({}), null);
  });

  it("reports a mailbox removed on purpose", async () => {
    const sent = scriptedFetch([202]);
    assert.equal(await reportMailboxEvent({ ...report, type: "mailbox.removed" }, { config: enabled, fetcher: sent.fetcher, outbox: memoryOutbox().outbox }), "sent");
    assert.equal(JSON.parse(String(sent.calls[0]!.init.body)).type, "mailbox.removed");
  });
});

function memoryStore() {
  const actions = new Map<string, { task: AgentLinkTask; status: "processing" | "done" | "rejected"; code: string | null; leaseUntil: number }>();
  const store: TaskStore = {
    async claim(task, now): Promise<ClaimResult> {
      const existing = actions.get(task.actionId);
      if (!existing) { actions.set(task.actionId, { task, status: "processing", code: null, leaseUntil: now.getTime() + 120_000 }); return { state: "claimed" }; }
      if (existing.task.businessId !== task.businessId || existing.task.type !== task.type) return { state: "conflict" };
      if (existing.status !== "processing") return { state: "finished", status: existing.status, code: existing.code ?? "FINISHED" };
      if (existing.leaseUntil > now.getTime()) return { state: "busy" };
      existing.leaseUntil = now.getTime() + 120_000;
      return { state: "claimed" };
    },
    async finish(actionId, result) { const action = actions.get(actionId)!; action.status = result.status; action.code = result.code; },
  };
  return { store, actions };
}

function effects(state: "needs_reconnect" | "connected" | "none" = "needs_reconnect", failNotify = false) {
  const notified: string[] = [];
  const push = { reached: true };
  const searches: { businessId: string; question: string }[] = [];
  const knowledge: { answer: { title: string; text: string }[] | null | Error } = { answer: [] };
  const value: TaskEffects = {
    async mailboxState() { return state; },
    async notifyOwnerToReconnect(input) { if (failNotify) throw new Error("firestore down"); notified.push(input.actionId); return { pushed: push.reached }; },
    async searchKnowledge(input) {
      searches.push(input);
      if (knowledge.answer instanceof Error) throw knowledge.answer;
      return knowledge.answer;
    },
  };
  return { value, notified, searches, knowledge, push };
}

const task = (overrides: Record<string, unknown> = {}) => ({
  actionId: randomUUID(), type: "owner.notify_mailbox_reconnect", product: "trade", businessId: "biz_test_1",
  incidentId: randomUUID(), payload: { connectionId: "c1" }, issuedAt: "2026-12-07T00:00:00.000Z", ...overrides,
});

describe("Super Agent tasks", () => {
  it("notifies the owner once per action id", async () => {
    const { store } = memoryStore();
    const fx = effects();
    const input = task();
    assert.deepEqual(await handleAgentLinkTask(input, { store, effects: fx.value }), { httpStatus: 200, body: { status: "done", code: "NOTIFIED" } });
    assert.deepEqual(await handleAgentLinkTask(input, { store, effects: fx.value }), { httpStatus: 200, body: { status: "duplicate", code: "NOTIFIED" } });
    assert.deepEqual(fx.notified, [input.actionId]);
  });

  it("tells Command Center when the notification was stored but no phone push reached anyone", async () => {
    const { store, actions } = memoryStore();
    const fx = effects();
    fx.push.reached = false;
    const input = task();
    assert.deepEqual(await handleAgentLinkTask(input, { store, effects: fx.value }), { httpStatus: 200, body: { status: "done", code: "NOTIFIED_NO_PUSH" } });
    assert.equal(actions.get(input.actionId)!.code, "NOTIFIED_NO_PUSH");
    assert.deepEqual(await handleAgentLinkTask(input, { store, effects: fx.value }), { httpStatus: 200, body: { status: "duplicate", code: "NOTIFIED_NO_PUSH" } });
    assert.deepEqual(fx.notified, [input.actionId]);
  });

  it("skips the notification when the mailbox is already working again", async () => {
    const { store } = memoryStore();
    const fx = effects("connected");
    assert.deepEqual((await handleAgentLinkTask(task(), { store, effects: fx.value })).body, { status: "done", code: "NOT_NEEDED" });
    assert.deepEqual(fx.notified, []);
  });

  it("refuses unknown tasks, other products, extra fields and a reused action id", async () => {
    const { store } = memoryStore();
    const fx = effects();
    assert.deepEqual(await handleAgentLinkTask(task({ type: "owner.delete_account" }), { store, effects: fx.value }), { httpStatus: 422, body: { status: "rejected", code: "UNKNOWN_TASK" } });
    assert.equal((await handleAgentLinkTask(task({ product: "black" }), { store, effects: fx.value })).httpStatus, 400);
    assert.equal((await handleAgentLinkTask({ ...task(), extra: "field" }, { store, effects: fx.value })).httpStatus, 400);
    assert.equal((await handleAgentLinkTask(task({ businessId: "../other" }), { store, effects: fx.value })).httpStatus, 400);
    const first = task();
    await handleAgentLinkTask(first, { store, effects: fx.value });
    assert.deepEqual((await handleAgentLinkTask({ ...first, businessId: "biz_other" }, { store, effects: fx.value })).body, { status: "rejected", code: "ACTION_ID_REUSED" });
    assert.equal(fx.notified.length, 1);
  });

  it("a failure asks Command Center to retry, and the retry finishes once the lease has passed", async () => {
    const { store } = memoryStore();
    const input = task();
    let now = new Date("2026-12-07T00:00:00.000Z");
    assert.deepEqual((await handleAgentLinkTask(input, { store, effects: effects("needs_reconnect", true).value, now: () => now })), { httpStatus: 503, body: { status: "unavailable", code: "TASK_FAILED" } });
    const fx = effects();
    assert.deepEqual((await handleAgentLinkTask(input, { store, effects: fx.value, now: () => now })).httpStatus, 429);
    now = new Date(now.getTime() + 3 * 60_000);
    assert.deepEqual((await handleAgentLinkTask(input, { store, effects: fx.value, now: () => now })).body, { status: "done", code: "NOTIFIED" });
    assert.deepEqual(fx.notified, [input.actionId]);
  });

  it("answers a knowledge search from the business's published passages, read only and without storing the answer", async () => {
    const { store, actions } = memoryStore();
    const fx = effects();
    fx.knowledge.answer = [{ title: "Reconnecting email", text: "Open Settings, then Email." }];
    const input = task({ type: "business.knowledge_search", payload: { question: "  How do I reconnect Gmail?  " } });
    assert.deepEqual(await handleAgentLinkTask(input, { store, effects: fx.value }), {
      httpStatus: 200, body: { status: "done", code: "FOUND", passages: [{ title: "Reconnecting email", text: "Open Settings, then Email." }] },
    });
    assert.deepEqual(fx.searches, [{ businessId: "biz_test_1", question: "How do I reconnect Gmail?" }]);
    assert.deepEqual([actions.get(input.actionId)!.status, actions.get(input.actionId)!.code], ["done", "FOUND"]);
    assert.doesNotMatch(JSON.stringify([...actions.values()]), /Open Settings/);
    assert.deepEqual(fx.notified, []);
    // The same action id again does not search again.
    assert.deepEqual((await handleAgentLinkTask(input, { store, effects: fx.value })).body, { status: "duplicate", code: "FOUND" });
    assert.equal(fx.searches.length, 1);

    fx.knowledge.answer = [];
    assert.deepEqual((await handleAgentLinkTask(task({ type: "business.knowledge_search", payload: { question: "Opening hours?" } }), { store, effects: fx.value })).body,
      { status: "done", code: "NO_MATCH", passages: [] });
  });

  it("refuses a knowledge search without a proper question, and says when search is not available", async () => {
    const { store } = memoryStore();
    const fx = effects();
    for (const payload of [{}, { question: "hi" }, { question: "How?", connectionId: "c1" }, { question: "x".repeat(301) }]) {
      assert.deepEqual(await handleAgentLinkTask(task({ type: "business.knowledge_search", payload }), { store, effects: fx.value }),
        { httpStatus: 400, body: { status: "rejected", code: "INVALID_TASK" } });
    }
    assert.equal(fx.searches.length, 0);
    fx.knowledge.answer = null;
    assert.deepEqual(await handleAgentLinkTask(task({ type: "business.knowledge_search", payload: { question: "How do I reconnect?" } }), { store, effects: fx.value }),
      { httpStatus: 503, body: { status: "unavailable", code: "KNOWLEDGE_NOT_CONFIGURED" } });
    fx.knowledge.answer = new Error("vector index down");
    assert.deepEqual(await handleAgentLinkTask(task({ type: "business.knowledge_search", payload: { question: "How do I reconnect?" } }), { store, effects: fx.value }),
      { httpStatus: 503, body: { status: "unavailable", code: "SEARCH_FAILED" } });
  });
});
