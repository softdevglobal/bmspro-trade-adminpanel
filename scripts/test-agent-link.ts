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
import { reportMailboxEvent } from "../lib/ai/agent-link/report";
import { linkSignature, signLinkRequest, verifyLinkRequest } from "../lib/ai/agent-link/signing";
import { handleAgentLinkTask, type AgentLinkTask, type ClaimResult, type TaskEffects, type TaskStore } from "../lib/ai/agent-link/tasks";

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
    assert.equal(await reportMailboxEvent(report, { config: enabled, fetcher }), "failed");
    let sent = "";
    const capture = (async (_url: string, init: RequestInit) => { sent = String(init.body); return new Response("{}", { status: 202 }); }) as unknown as typeof fetch;
    await reportMailboxEvent({ ...report, code: "owner@example.test has no access" }, { config: enabled, fetcher: capture });
    assert.deepEqual(JSON.parse(sent).detail, { provider: "other", connectionId: "c1" });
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
  const value: TaskEffects = {
    async mailboxState() { return state; },
    async notifyOwnerToReconnect(input) { if (failNotify) throw new Error("firestore down"); notified.push(input.actionId); },
  };
  return { value, notified };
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
});
