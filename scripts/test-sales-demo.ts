/**
 * Unit tests for the Sales demo workspace server side: the contract with Command Center (demo-events), the recipient
 * binding, the desktop rule, the session cookie, and the guarantee that the demo imports nothing that can send or charge.
 *
 * Run: npm run test:sales-demo
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { linkSignature } from "../lib/ai/agent-link/signing";
import {
  DEMO_COOKIE, DEMO_TASKS, demoConfig, demoEventId, deviceFor, recipientRef, sendDemoEvent, sessionValid, sessionValue, type DemoConfig, type DemoEventInput,
} from "../lib/sales/demo/core";
import { openDemo, reportDemo } from "../lib/sales/demo/handlers";
import { DEMO_QUOTE, quoteTotals, ROUTE_SCREEN, screenForRoute } from "../lib/sales/demo/fixtures";
import { scriptedFetch } from "./helpers/memory-outbox";

const SECRET = "trade-sales-demo-secret-for-tests-0123456789";
const LINK_ID = "7b2c1b6e-9d54-4f4e-8a35-0a1c2d3e4f50";
const TOKEN = `sdl1.${LINK_ID}.${createHmac("sha256", "x").update("y").digest("base64url")}`;
const config: DemoConfig = { enabled: true, secret: SECRET, commandCenterUrl: "https://command.example.test/api" };
const now = () => new Date("2026-12-07T01:00:00.000Z");
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const cookieFor = (token: string) => `${DEMO_COOKIE}=${sessionValue(SECRET, token)}`;

/** The hashes Command Center produces for the same input (command-center-backend src/modules/sales/phone.ts). */
const CC = {
  email: "ac4d9f7420225a6609e7732099d7f49cdbe769da6b0fcbbc6a367d1bee84708b",
  landline: "8f85e0494904383656a37fdc804116627055417c5685b0bd26a99d488deb96ab",
  mobile: "42f6db5315ef55ba937c8ab2cc9304bacde467349d2523f181bbe7ee8a9a176b",
};

describe("demo setup", () => {
  it("is off by default and refuses a short, placeholder or reused secret", () => {
    assert.equal(demoConfig({}).enabled, false);
    assert.equal(demoConfig({ SALES_DEMO_EVENTS_SECRET: "short" }).secret, null);
    assert.equal(demoConfig({ SALES_DEMO_EVENTS_SECRET: `YOUR_${"x".repeat(40)}` }).secret, null);
    assert.equal(demoConfig({ SALES_DEMO_EVENTS_SECRET: SECRET, SALES_EVENTS_SECRET_TRADE: SECRET }).secret, null);
    assert.equal(demoConfig({ SALES_DEMO_EVENTS_SECRET: SECRET, CRON_SECRET: SECRET }).secret, null);
    assert.deepEqual(
      demoConfig({ SALES_DEMO_ENABLED: "true", SALES_DEMO_EVENTS_SECRET: SECRET, COMMAND_CENTRE_BACKEND_URL: "https://command.example.test/api/", NODE_ENV: "production" }),
      config,
    );
  });
});

describe("recipient binding matches Command Center's hashes", () => {
  it("hashes an email, an Australian landline and mobile the way phone.ts does", () => {
    assert.equal(recipientRef("  Test@Example.com "), CC.email);
    assert.equal(recipientRef("(03) 5911 1402"), CC.landline);
    assert.equal(recipientRef("+61 3 5911 1402"), CC.landline);
    assert.equal(recipientRef("0412 345 678"), CC.mobile);
    assert.equal(recipientRef("+61412345678"), CC.mobile);
  });
  it("returns null for something that is neither an address nor a number", () => {
    for (const bad of ["", "   ", "hello", "a@b", "12", "not an email@x"]) assert.equal(recipientRef(bad), null, bad);
  });
});

describe("the desktop rule", () => {
  it("counts only a computer", () => {
    assert.equal(deviceFor(DESKTOP, 1440), "desktop");
    assert.equal(deviceFor(DESKTOP, undefined), "desktop");
    assert.equal(deviceFor(IPHONE, 1440), "mobile");
    assert.equal(deviceFor(DESKTOP, 390), "mobile");
    assert.equal(deviceFor(DESKTOP, 800), "tablet");
    assert.equal(deviceFor("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", 1024), "tablet");
    assert.equal(deviceFor("Mozilla/5.0 (Linux; Android 14; SM-X700) AppleWebKit/537.36", 1200), "tablet");
    assert.equal(deviceFor("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36", 1200), "mobile");
    assert.equal(deviceFor(null, "wide"), "desktop");
  });
});

describe("the session cookie", () => {
  it("is valid only for the same link, with the same secret", () => {
    assert.equal(sessionValid(SECRET, TOKEN, cookieFor(TOKEN)), true);
    assert.equal(sessionValid(SECRET, TOKEN, `a=b; ${cookieFor(TOKEN)}; c=d`), true);
    assert.equal(sessionValid(SECRET, `${TOKEN}x`, cookieFor(TOKEN)), false);
    assert.equal(sessionValid("another-secret-for-tests-0123456789abcdef", TOKEN, cookieFor(TOKEN)), false);
    assert.equal(sessionValid(SECRET, TOKEN, `${DEMO_COOKIE}=nope`), false);
    assert.equal(sessionValid(SECRET, TOKEN, null), false);
  });
});

describe("events sent to Command Center", () => {
  it("are signed over '<timestamp>.<raw body>' and posted to /sales/demo-events with the fields Command Center accepts and no others", async () => {
    const events: DemoEventInput[] = [
      { type: "demo.link_opened", token: TOKEN, recipientRef: CC.email },
      { type: "demo.session_started", token: TOKEN, device: "desktop" },
      { type: "demo.task_completed", token: TOKEN, task: "quote_draft", device: "desktop" },
    ];
    const allowed = { "demo.link_opened": ["eventId", "type", "product", "occurredAt", "token", "recipientRef"],
      "demo.session_started": ["eventId", "type", "product", "occurredAt", "token", "device"],
      "demo.task_completed": ["eventId", "type", "product", "occurredAt", "token", "device", "task"] } as const;
    for (const event of events) {
      const { fetcher, calls } = scriptedFetch([200]);
      assert.deepEqual(await sendDemoEvent(event, { config, fetcher, now }), { ok: true });
      const call = calls[0]!;
      const raw = String(call.init.body);
      const headers = call.init.headers as Record<string, string>;
      assert.equal(call.url, "https://command.example.test/api/sales/demo-events");
      assert.equal(headers["x-bmspro-product"], "trade");
      assert.equal(headers["x-bmspro-signature"], linkSignature(SECRET, Number(headers["x-bmspro-timestamp"]), raw));
      assert.equal(headers["x-bmspro-timestamp"], String(Math.floor(now().getTime() / 1000)));
      const body = JSON.parse(raw) as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), [...allowed[event.type]].sort());
      assert.equal(body.product, "trade");
      assert.equal(body.token, TOKEN);
      assert.match(String(body.eventId), /^[A-Za-z0-9_.:-]{8,100}$/);
    }
  });

  it("have a stable id per fact, and a different id for a different recipient or task", () => {
    const opened = (ref: string): DemoEventInput => ({ type: "demo.link_opened", token: TOKEN, recipientRef: ref });
    assert.equal(demoEventId(opened(CC.email)), demoEventId(opened(CC.email)));
    assert.notEqual(demoEventId(opened(CC.email)), demoEventId(opened(CC.mobile)));
    const task = (name: "sample_job" | "quote_draft"): DemoEventInput => ({ type: "demo.task_completed", token: TOKEN, task: name, device: "desktop" });
    assert.notEqual(demoEventId(task("sample_job")), demoEventId(task("quote_draft")));
  });

  it("send nothing while the demo is off or not fully set up", async () => {
    const { fetcher, calls } = scriptedFetch([200]);
    for (const off of [{ ...config, enabled: false }, { ...config, secret: null }, { ...config, commandCenterUrl: null }]) {
      assert.deepEqual(await sendDemoEvent({ type: "demo.session_started", token: TOKEN, device: "desktop" }, { config: off, fetcher, now }), { ok: false, kind: "disabled" });
    }
    assert.equal(calls.length, 0);
  });

  it("tell a refusal (4xx, with its code) apart from a failure that can be retried", async () => {
    const refused = scriptedFetch([403]);
    assert.deepEqual(await sendDemoEvent({ type: "demo.session_started", token: TOKEN, device: "desktop" }, { config, fetcher: refused.fetcher, now }), { ok: false, kind: "rejected" });
    const down = scriptedFetch([503]);
    assert.deepEqual(await sendDemoEvent({ type: "demo.session_started", token: TOKEN, device: "desktop" }, { config, fetcher: down.fetcher, now }), { ok: false, kind: "unreachable" });
    const network = scriptedFetch([new Error("socket hang up")]);
    assert.deepEqual(await sendDemoEvent({ type: "demo.session_started", token: TOKEN, device: "desktop" }, { config, fetcher: network.fetcher, now }), { ok: false, kind: "unreachable" });
  });
});

describe("opening the link", () => {
  it("is closed when the demo is off, and asks Command Center nothing", async () => {
    const { fetcher, calls } = scriptedFetch([200]);
    const result = await openDemo({ body: { token: TOKEN, contact: "test@example.com" }, secure: true }, { config: { ...config, enabled: false }, fetcher, now });
    assert.equal(result.status, 404);
    assert.equal(calls.length, 0);
  });

  it("refuses a malformed code or an unusable contact before calling Command Center", async () => {
    const { fetcher, calls } = scriptedFetch([200, 200]);
    assert.equal((await openDemo({ body: { token: "sst1.abc.def", contact: "test@example.com" }, secure: true }, { config, fetcher, now })).status, 403);
    assert.equal((await openDemo({ body: { token: TOKEN, contact: "hello" }, secure: true }, { config, fetcher, now })).status, 400);
    assert.equal((await openDemo({ body: null, secure: true }, { config, fetcher, now })).status, 403);
    assert.equal(calls.length, 0);
  });

  it("sets a private session cookie only after Command Center accepts the recipient", async () => {
    const { fetcher, calls } = scriptedFetch([200]);
    const result = await openDemo({ body: { token: TOKEN, contact: "Test@Example.com" }, secure: true }, { config, fetcher, now });
    assert.equal(result.status, 200);
    assert.match(result.setCookie ?? "", new RegExp(`^${DEMO_COOKIE}=${sessionValue(SECRET, TOKEN)}; Path=/; Max-Age=14400; HttpOnly; SameSite=Lax; Secure$`));
    assert.equal((JSON.parse(String(calls[0]!.init.body)) as { recipientRef: string }).recipientRef, CC.email);
    const local = await openDemo({ body: { token: TOKEN, contact: "test@example.com" }, secure: false }, { config, fetcher: scriptedFetch([200]).fetcher, now });
    assert.ok(!(local.setCookie ?? "").includes("Secure"));
  });

  it("gives no cookie and the same message for a wrong person and an expired link, and says to try again when Command Center is down", async () => {
    const wrong = await openDemo({ body: { token: TOKEN, contact: "other@example.com" }, secure: true }, { config, fetcher: scriptedFetch([403]).fetcher, now });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.setCookie, undefined);
    assert.equal(wrong.body.code, "LINK_NOT_VALID");
    const down = await openDemo({ body: { token: TOKEN, contact: "test@example.com" }, secure: true }, { config, fetcher: scriptedFetch([503]).fetcher, now });
    assert.equal(down.status, 503);
    assert.equal(down.setCookie, undefined);
  });
});

describe("reporting progress", () => {
  const body = (extra: Record<string, unknown>) => ({ token: TOKEN, viewportWidth: 1440, ...extra });

  it("needs the session cookie for this link", async () => {
    const { fetcher, calls } = scriptedFetch([200]);
    assert.equal((await reportDemo({ body: body({ event: "session_started" }), cookie: null, userAgent: DESKTOP }, { config, fetcher, now })).status, 403);
    assert.equal((await reportDemo({ body: body({ event: "session_started" }), cookie: cookieFor(`${TOKEN}x`), userAgent: DESKTOP }, { config, fetcher, now })).status, 403);
    assert.equal(calls.length, 0);
  });

  it("reports a session start and a task finished on a computer", async () => {
    const { fetcher, calls } = scriptedFetch([200, 200]);
    assert.equal((await reportDemo({ body: body({ event: "session_started" }), cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now })).status, 200);
    assert.equal((await reportDemo({ body: body({ event: "task_completed", task: "sample_job" }), cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now })).status, 200);
    const sent = calls.map(call => JSON.parse(String(call.init.body)) as Record<string, unknown>);
    assert.deepEqual(sent.map(item => item.type), ["demo.session_started", "demo.task_completed"]);
    assert.equal(sent[1]!.device, "desktop");
    assert.equal(sent[1]!.task, "sample_job");
  });

  it("never sends a completed task from a phone or tablet, and says why", async () => {
    const { fetcher, calls } = scriptedFetch([200]);
    const phone = await reportDemo({ body: body({ event: "task_completed", task: "quote_draft" }), cookie: cookieFor(TOKEN), userAgent: IPHONE }, { config, fetcher, now });
    assert.equal(phone.status, 409);
    assert.equal(phone.body.code, "NOT_DESKTOP");
    const narrow = await reportDemo({ body: { ...body({ event: "task_completed", task: "quote_draft" }), viewportWidth: 380 }, cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now });
    assert.equal(narrow.status, 409);
    assert.equal(calls.length, 0);
  });

  it("refuses an unknown event or task, and cannot be told the device by the browser's own claim", async () => {
    const { fetcher, calls } = scriptedFetch([200, 200]);
    assert.equal((await reportDemo({ body: body({ event: "task_completed", task: "pay_invoice" }), cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now })).status, 400);
    assert.equal((await reportDemo({ body: body({ event: "demo.no_show" }), cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now })).status, 400);
    const claimed = await reportDemo({ body: { ...body({ event: "task_completed", task: "sample_job" }), device: "desktop" }, cookie: cookieFor(TOKEN), userAgent: IPHONE }, { config, fetcher, now });
    assert.equal(claimed.status, 409);
    assert.equal(calls.length, 0);
  });

  it("says to try again when Command Center cannot be reached", async () => {
    const result = await reportDemo({ body: body({ event: "task_completed", task: "sample_job" }), cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher: scriptedFetch([503]).fetcher, now });
    assert.equal(result.status, 503);
    assert.equal(result.body.code, "TRY_AGAIN");
  });
});

describe("the demo cannot send or charge", () => {
  const FILES = [
    "lib/sales/demo/core.ts", "lib/sales/demo/handlers.ts", "lib/sales/demo/fixtures.ts",
    "components/sales-demo/demo-workspace.tsx", "components/sales-demo/screens.tsx", "components/sales-demo/ui.tsx",
    "app/demo/page.tsx", "app/api/demo/open/route.ts", "app/api/demo/event/route.ts",
  ];
  // Anything that can send a message, take a payment or touch a real record. The demo may import none of it.
  const FORBIDDEN = /from\s+["'](?:[^"']*(?:nodemailer|zeptomail|textbee|stripe|firebase|firestore|supabase|email-integration|lib\/email|lib\/sms|lib\/db|lib\/firebase|lib\/ai\/agent-link\/(?:outbox|report))[^"']*)["']/i;
  it("imports no email, SMS, payment, database or outbox module", () => {
    for (const file of FILES) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      assert.ok(!FORBIDDEN.test(source), `${file} imports a module the demo must not use`);
    }
  });
  it("makes no request except to its own two routes", () => {
    const read = (name: string) => readFileSync(new URL(`../components/sales-demo/${name}`, import.meta.url), "utf8");
    // The entry screen opens the link; the workspace reports progress. api.ts holds post(), the only fetch.
    const callers = ["demo-gate.tsx", "demo-workspace.tsx", "demo-shell.tsx", "guide.tsx"].map(read).join("\n");
    const urls = [...callers.matchAll(/post\("([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual([...new Set(urls)].sort(), ["/api/demo/event", "/api/demo/open"]);
    assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon/.test(callers), "only post() may call fetch");
    assert.equal(read("api.ts").match(/\bfetch\(/g)?.length, 1);
    for (const file of ["components/sales-demo/screens.tsx", "components/sales-demo/ui.tsx"]) {
      const screens = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|navigator\.clipboard|window\.open|location\.href/.test(screens), `${file} must not make a request or leave the page`);
    }
  });
  it("shows a preview note wherever a screen reports a finished task", () => {
    const screens = readFileSync(new URL("../components/sales-demo/screens.tsx", import.meta.url), "utf8");
    // Finished is the shared ending, and it carries the preview note.
    assert.match(screens, /function Finished\([\s\S]*?<Preview>[\s\S]*?\n}/);
    const reporting = screens.split(/^export function /m).slice(1).filter(screen => screen.includes("onDone();"));
    assert.ok(reporting.length >= 5, "the screens that report a task");
    for (const screen of reporting) assert.ok(screen.includes("<Finished "), `${screen.slice(0, screen.indexOf("("))} shows no preview note`);
  });
});

describe("every demo screen", () => {
  it("has a task Command Center accepts, and a route that opens it", () => {
    // These are the task names in command-center-backend DEMO_TASKS (service.ts). Keep the two lists the same.
    assert.deepEqual([...DEMO_TASKS], ["sample_job", "draft_reply", "quote_draft", "follow_up_task", "invoice_reminder", "reschedule_job", "overflow_callback"]);
    assert.equal(screenForRoute("inbox_overload"), "inbox");
    assert.equal(screenForRoute("overdue_payments"), "accounts");
    assert.equal(screenForRoute("rescheduling"), "calendar");
    assert.equal(screenForRoute("existing_receptionist"), "overflow");
    assert.equal(screenForRoute("existing_software"), "enquiry");
  });
  it("opens at the start for the routes with no screen, and for anything unknown", () => {
    for (const route of ["cost", "busy_send_info", "nope", "", null, undefined, "__proto__", "constructor"]) assert.equal(screenForRoute(route), "enquiry", String(route));
    assert.equal(Object.keys(ROUTE_SCREEN).length, 8);
  });
  it("reports each task from a desktop", async () => {
    for (const task of DEMO_TASKS) {
      const { fetcher, calls } = scriptedFetch([200]);
      const result = await reportDemo({ body: { token: TOKEN, viewportWidth: 1440, event: "task_completed", task }, cookie: cookieFor(TOKEN), userAgent: DESKTOP }, { config, fetcher, now });
      assert.equal(result.status, 200, task);
      assert.equal((JSON.parse(String(calls[0]!.init.body)) as { task: string }).task, task);
    }
  });
});

describe("the sample quote", () => {
  it("adds up, with GST", () => {
    const totals = quoteTotals(DEMO_QUOTE.lines);
    assert.equal(totals.subtotal, 6 * 68 + 45 + 2.5 * 95 + 30);
    assert.equal(totals.gst, Math.round(totals.subtotal * 10) / 100);
    assert.equal(totals.total, totals.subtotal + totals.gst);
  });
});
