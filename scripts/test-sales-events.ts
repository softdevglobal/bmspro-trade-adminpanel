/**
 * Unit tests for the signed sales product events Trade sends to Command Center
 * (command-center-backend docs/sales-events.md), and their retries through the outbox.
 *
 * Run: npm run test:sales-events
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runOutbox } from "../lib/ai/agent-link/outbox";
import { linkSignature } from "../lib/ai/agent-link/signing";
import { parseLeadRef, reportSalesEvent, salesEventId, salesEventsConfig, sendSalesEvent, type SalesEventsConfig } from "../lib/sales/product-events";
import { memoryOutbox, scriptedFetch } from "./helpers/memory-outbox";

const SECRET = "trade-sales-events-secret-for-tests-0123456";
const LEAD = "a".repeat(64);
const enabled: SalesEventsConfig = { enabled: true, secret: SECRET, commandCenterUrl: "https://command.example.test/api" };
const occurredAt = new Date("2026-12-07T00:00:00.000Z");

describe("sales events setup", () => {
  it("is off by default and refuses a short, placeholder or reused secret", () => {
    assert.equal(salesEventsConfig({}).enabled, false);
    assert.equal(salesEventsConfig({ SALES_EVENTS_SECRET_TRADE: "short" }).secret, null);
    assert.equal(salesEventsConfig({ SALES_EVENTS_SECRET_TRADE: `YOUR_${"x".repeat(40)}` }).secret, null);
    assert.equal(salesEventsConfig({ SALES_EVENTS_SECRET_TRADE: SECRET, AGENT_LINK_TRADE_EVENTS_SECRET: SECRET }).secret, null);
    assert.equal(salesEventsConfig({ SALES_EVENTS_SECRET_TRADE: SECRET, CRON_SECRET: SECRET }).secret, null);
    assert.deepEqual(
      salesEventsConfig({ SALES_EVENTS_ENABLED: "true", SALES_EVENTS_SECRET_TRADE: SECRET, COMMAND_CENTRE_BACKEND_URL: "https://command.example.test/api/", NODE_ENV: "production" }),
      enabled,
    );
  });

  it("accepts only a 64-character lowercase hex lead id", () => {
    assert.equal(parseLeadRef(LEAD), LEAD);
    assert.equal(parseLeadRef(` ${LEAD} `), LEAD);
    assert.equal(parseLeadRef("A".repeat(64)), null);
    assert.equal(parseLeadRef("a".repeat(63)), null);
    assert.equal(parseLeadRef(42), null);
  });

  it("uses a fixed event id per business, lead and type that fits Command Center's rules", () => {
    const id = salesEventId("subscription.paid", "biz_test_1", LEAD);
    assert.equal(id, salesEventId("subscription.paid", "biz_test_1", LEAD));
    assert.notEqual(id, salesEventId("subscription.paid", "biz_test_1", "b".repeat(64)));
    assert.notEqual(id, salesEventId("account.active", "biz_test_1", LEAD));
    for (const type of ["trial.started", "subscription.paid", "account.active"] as const) {
      assert.match(salesEventId(type, "x".repeat(128), LEAD), /^[A-Za-z0-9_.:-]{8,100}$/);
    }
  });
});

describe("sending sales events", () => {
  it("sends the documented body, signed with the product's own secret", async () => {
    const sent = scriptedFetch([200]);
    const now = new Date("2026-12-07T00:05:00.000Z");
    assert.equal(await reportSalesEvent({ type: "trial.started", businessId: "biz_test_1", leadRef: LEAD, occurredAt }, { config: enabled, fetcher: sent.fetcher, now: () => now, outbox: memoryOutbox().outbox }), "sent");
    assert.equal(sent.calls[0]!.url, "https://command.example.test/api/sales/events");
    const body = String(sent.calls[0]!.init.body);
    assert.deepEqual(JSON.parse(body), {
      eventId: salesEventId("trial.started", "biz_test_1", LEAD), type: "trial.started", product: "trade",
      businessRef: "biz_test_1", leadRef: LEAD, occurredAt: "2026-12-07T00:00:00.000Z",
    });
    const headers = new Headers(sent.calls[0]!.init.headers);
    const timestamp = Math.floor(now.getTime() / 1000);
    assert.equal(headers.get("x-bmspro-product"), "trade");
    assert.equal(headers.get("x-bmspro-timestamp"), String(timestamp));
    assert.equal(headers.get("x-bmspro-signature"), linkSignature(SECRET, timestamp, body));
  });

  it("sends nothing while off or without a valid business and lead", async () => {
    const sent = scriptedFetch([]);
    const event = { type: "subscription.paid" as const, businessId: "biz_test_1", leadRef: LEAD, occurredAt };
    assert.equal(await reportSalesEvent(event, { config: { ...enabled, enabled: false }, fetcher: sent.fetcher }), "disabled");
    assert.equal(await reportSalesEvent(event, { config: { ...enabled, secret: null }, fetcher: sent.fetcher }), "skipped");
    assert.equal(await reportSalesEvent({ ...event, leadRef: "not-a-lead" }, { config: enabled, fetcher: sent.fetcher }), "skipped");
    assert.equal(await reportSalesEvent({ ...event, businessId: "../other" }, { config: enabled, fetcher: sent.fetcher }), "skipped");
    assert.equal(sent.calls.length, 0);
  });

  it("retries a 503, a network failure or a setup problem with the same event id, and keeps a refused event", async () => {
    const refused = memoryOutbox();
    const event = { type: "account.active" as const, businessId: "biz_test_1", leadRef: LEAD, occurredAt };
    assert.equal(await reportSalesEvent(event, { config: enabled, fetcher: scriptedFetch([422]).fetcher, outbox: refused.outbox }), "failed");
    assert.deepEqual([...refused.entries.values()].map(entry => [entry.kind, entry.status, entry.lastCode]), [["sales-event", "failed", "HTTP_422"]], "kept for a person, never dropped");
    // Sales events are off or not deployed in Command Center yet: the paid event waits instead of being lost.
    const notReady = memoryOutbox();
    assert.equal(await reportSalesEvent(event, { config: enabled, fetcher: scriptedFetch([404]).fetcher, outbox: notReady.outbox }), "queued");
    assert.equal([...notReady.entries.values()][0]!.status, "waiting");
    const kept = memoryOutbox();
    let now = new Date("2026-12-07T00:00:00.000Z");
    const first = scriptedFetch([503]);
    assert.equal(await reportSalesEvent(event, { config: enabled, fetcher: first.fetcher, now: () => now, outbox: kept.outbox }), "queued");
    assert.equal([...kept.entries.values()][0]!.kind, "sales-event");
    now = new Date(now.getTime() + 3 * 60_000);
    const retry = scriptedFetch([new Error("offline"), 200]);
    const send = (_kind: string, body: string) => sendSalesEvent(body, { config: enabled, fetcher: retry.fetcher, now: () => now });
    assert.equal((await runOutbox({ store: kept.store, send, now: () => now })).retried, 1);
    now = new Date(now.getTime() + 10 * 60_000);
    assert.equal((await runOutbox({ store: kept.store, send, now: () => now })).sent, 1);
    assert.equal(kept.entries.size, 0);
    assert.equal(String(retry.calls[1]!.init.body), String(first.calls[0]!.init.body));
    assert.equal(JSON.parse(String(retry.calls[1]!.init.body)).eventId, salesEventId("account.active", "biz_test_1", LEAD));
  });
});
