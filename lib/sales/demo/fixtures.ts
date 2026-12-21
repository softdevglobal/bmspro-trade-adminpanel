/**
 * The demo's sample data. Every name, number, address and figure here is invented. Nothing is read from a real tenant and
 * nothing in the demo is saved or sent. A real person's details must never be added to this file.
 */
export const DEMO_OWNER = { name: "Sam", business: "Sample Electrical", trade: "Electrician" } as const;

export const DEMO_ENQUIRY = {
  customer: "Priya N.",
  suburb: "Lynbrook",
  phone: "04 5550 0123",
  receivedAt: "Tue 10:42 am",
  summary: "Six LED downlights in the kitchen and hallway",
  message: "Hi, I'd like six LED downlights put in the kitchen and hallway. The ceiling is plasterboard. Can you come and have a look this week?",
  suggestedReply: "Hi Priya, thanks for getting in touch. Six downlights in the kitchen and hallway is a job we do often. I can have a look on Thursday morning or Friday afternoon. Which suits you? Sam, Sample Electrical",
} as const;

export const DEMO_SITE_NOTES = [
  "Lynbrook, single storey, plasterboard ceiling.",
  "6 x LED downlights (kitchen 4, hall 2), warm white.",
  "Existing circuit has spare capacity. Add one switch.",
  "About 2.5 hours on site. Patch and clean up included.",
].join("\n");

export type QuoteLine = { description: string; qty: number; unit: number };

/** A fixed sample quote. The demo does not read or price anything the visitor types. The figures are an example only. */
export const DEMO_QUOTE: { number: string; lines: QuoteLine[] } = {
  number: "SAMPLE-0001",
  lines: [
    { description: "LED downlight, supply and install", qty: 6, unit: 68 },
    { description: "Switch, supply and install", qty: 1, unit: 45 },
    { description: "Labour, 2.5 hours", qty: 2.5, unit: 95 },
    { description: "Patch and clean up", qty: 1, unit: 30 },
  ],
};

export const quoteTotals = (lines: readonly QuoteLine[]) => {
  const subtotal = lines.reduce((sum, line) => sum + line.qty * line.unit, 0);
  const gst = Math.round(subtotal * 10) / 100;
  return { subtotal, gst, total: subtotal + gst };
};

export const money = (value: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(value);

// ---- More sample data, for the other screens ----------------------------------------------------------------------------

export const DEMO_ROUGH_REPLY = "yep can do thursday arvo, ill bring the ladder, need to get in the roof space";
export const DEMO_POLISHED_REPLY = "Hi Priya, yes, Thursday afternoon works. I'll bring a ladder and will need access to the roof space. I'll confirm a time shortly. Sam, Sample Electrical";

export const DEMO_STALE_QUOTE = { number: "SAMPLE-0001", customer: "Priya N., Lynbrook", sentAgo: "7 days ago", status: "Sent, no reply" } as const;
export const DEMO_FOLLOW_UP_CHOICES = [
  { id: "tomorrow", label: "Tomorrow morning" }, { id: "three_days", label: "In 3 days" }, { id: "next_week", label: "Next week" },
] as const;
export const DEMO_FOLLOW_UP_MESSAGE = "Hi Priya, just checking you got my quote for the six downlights. Happy to answer any questions. Sam, Sample Electrical";

export const DEMO_INVOICE = { number: "INV-SAMPLE-0042", customer: "Dana K., Mulgrave", amount: 385, dueOn: "last Monday", daysOverdue: 12 } as const;
export const DEMO_INVOICE_REMINDER = "Hi Dana, a friendly reminder that invoice INV-SAMPLE-0042 for the switchboard repair was due last Monday. If it has already been paid, thank you and please ignore this. Sam, Sample Electrical";
export const DEMO_INVOICE_OUTCOMES = {
  paid: "The invoice is marked paid, the reminders stop, and the job moves to Complete.",
  disputed: "Reminders pause, the invoice is flagged for you, and nothing more goes out until you decide.",
} as const;

export const DEMO_JOB = { title: "Six LED downlights, Lynbrook", from: "Wednesday 9:00 am", technician: "Alex", conflict: { title: "Sample job B, Cranbourne", when: "Thursday 9:00 am" }, free: "Thursday 1:00 pm" } as const;

export const DEMO_OVERFLOW = { caller: "New caller, 04 5550 0456", at: "10:47 am", note: "Second call while your team was on the first. Wants a quote for a hot water repair." } as const;
export const DEMO_OWNERS = ["Sam (owner)", "Jo (office)", "Alex (technician)"] as const;

/** Which demo screen each of Tinara's routes opens. The cost route has no screen (no plan comparison is built) and "busy, send info" needs none. */
export type DemoScreenId = "enquiry" | "inbox" | "quotes" | "followups" | "accounts" | "calendar" | "overflow";
export const ROUTE_SCREEN: Readonly<Record<string, DemoScreenId>> = {
  missed_calls: "enquiry", inbox_overload: "inbox", quote_writing: "quotes", stale_quotes: "followups", overdue_payments: "accounts",
  rescheduling: "calendar", existing_receptionist: "overflow", existing_software: "enquiry",
};
export const screenForRoute = (route: unknown): DemoScreenId => (typeof route === "string" && Object.hasOwn(ROUTE_SCREEN, route) ? ROUTE_SCREEN[route]! : "enquiry");
