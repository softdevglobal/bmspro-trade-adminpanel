import { DEMO_COOKIE, DEMO_COOKIE_MAX_AGE, demoConfig, deviceFor, isDemoTask, ready, recipientRef, sendDemoEvent, sessionValid, sessionValue, type DemoConfig } from "./core";

/**
 * The two server routes behind the demo workspace, as plain functions so they can be tested without Next.js.
 * app/api/demo/open and app/api/demo/event call these. Nothing here reads or writes a database.
 */
type Deps = { config?: DemoConfig; fetcher?: typeof fetch; now?: () => Date };
export type HandlerResult = { status: number; body: Record<string, unknown>; setCookie?: string };

const TOKEN = /^sdl1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{20,64}$/;
const token = (value: unknown) => (typeof value === "string" && TOKEN.test(value.trim()) ? value.trim() : null);

const CLOSED: HandlerResult = { status: 404, body: { error: "The demo is not available." } };
const BAD_LINK: HandlerResult = { status: 403, body: { error: "This link is not valid, or those details do not match. Ask your contact for a new link.", code: "LINK_NOT_VALID" } };

/** The visitor types the address or number the link was sent to. Command Center checks it and accepts or refuses the link. */
export async function openDemo(input: { body: unknown; secure: boolean }, deps: Deps = {}): Promise<HandlerResult> {
  const config = deps.config ?? demoConfig();
  if (!ready(config)) return CLOSED;
  const body = (input.body ?? {}) as { token?: unknown; contact?: unknown };
  const link = token(body.token);
  if (!link) return BAD_LINK;
  const ref = typeof body.contact === "string" ? recipientRef(body.contact) : null;
  if (!ref) return { status: 400, body: { error: "Type the mobile number or email address this link was sent to.", code: "CONTACT_INVALID" } };
  const sent = await sendDemoEvent({ type: "demo.link_opened", token: link, recipientRef: ref }, { config, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}), ...(deps.now ? { now: deps.now } : {}) });
  if (!sent.ok) return sent.kind === "unreachable" ? { status: 503, body: { error: "The demo could not start. Try again in a moment.", code: "TRY_AGAIN" } } : BAD_LINK;
  const cookie = `${DEMO_COOKIE}=${sessionValue(config.secret!, link)}; Path=/; Max-Age=${DEMO_COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${input.secure ? "; Secure" : ""}`;
  return { status: 200, body: { opened: true }, setCookie: cookie };
}

/** Reports that the session started or a task was completed. Needs the cookie that opening the link gave. */
export async function reportDemo(input: { body: unknown; cookie: string | null; userAgent: string | null }, deps: Deps = {}): Promise<HandlerResult> {
  const config = deps.config ?? demoConfig();
  if (!ready(config)) return CLOSED;
  const body = (input.body ?? {}) as { token?: unknown; event?: unknown; task?: unknown; viewportWidth?: unknown };
  const link = token(body.token);
  if (!link || !sessionValid(config.secret!, link, input.cookie)) return { status: 403, body: { error: "Open the demo link first.", code: "NOT_OPENED" } };
  const device = deviceFor(input.userAgent, body.viewportWidth);
  const common = { config, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}), ...(deps.now ? { now: deps.now } : {}) };
  let sent;
  if (body.event === "session_started") sent = await sendDemoEvent({ type: "demo.session_started", token: link, device }, common);
  else if (body.event === "task_completed" && isDemoTask(body.task)) {
    // A phone or tablet can look around, but it does not complete a demo. Say so instead of sending a fact that would be refused.
    if (device !== "desktop") return { status: 409, body: { error: "A demo counts only when it is finished on a computer. Open this link on a desktop or laptop.", code: "NOT_DESKTOP" } };
    sent = await sendDemoEvent({ type: "demo.task_completed", token: link, task: body.task, device }, common);
  } else return { status: 400, body: { error: "Unknown demo event.", code: "EVENT_INVALID" } };
  if (sent.ok) return { status: 200, body: { recorded: true } };
  return sent.kind === "unreachable" ? { status: 503, body: { error: "That could not be recorded. Try again in a moment.", code: "TRY_AGAIN" } } : BAD_LINK;
}
