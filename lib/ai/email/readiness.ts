/**
 * What a business must have in place before Sophie acts on her own (docs/sophie-email-improvements/09). Pure.
 *
 * Sophie never fills a gap with an assumption: a missing answer is a missing answer, and she says it needs checking.
 * So her own switches ("answers general questions herself", "books requests from conversations") stay off until every
 * item below is in place. Draft mode (the owner approves every reply) is never held up.
 *
 * Nothing here is ticked by hand. Every item is read from where the information really lives:
 *  - the business's own settings and profile (Service areas, business name and phone, working hours);
 *  - the business's PUBLISHED knowledge, which is where Sophie reads her answers from (services, inspection fees, photo
 *    pricing, supplied fittings, urgent contact, holiday rules). To tick one, the owner adds it to Knowledge.
 */

export const DERIVED_ITEMS = ["service_area", "trading_identity", "contact_number", "opening_hours"] as const;
/** Answers that live in published knowledge (knowledge-coverage.ts). */
export const KNOWLEDGE_ITEMS = ["services_solar", "inspection_fees", "photo_pricing", "supplied_fittings", "urgent_contact", "holiday_rules"] as const;

export type DerivedItem = (typeof DERIVED_ITEMS)[number];
export type ConfirmedItem = (typeof KNOWLEDGE_ITEMS)[number];
export type PilotItemId = DerivedItem | ConfirmedItem;

export type PilotItem = {
  id: PilotItemId;
  label: string;
  /** What to do, and where. */
  hint: string;
  done: boolean;
  /** `derived` items are read from the business's settings and profile; `knowledge` items from its published knowledge. */
  how: "derived" | "knowledge";
};

const TEXT: Record<PilotItemId, { label: string; hint: string }> = {
  service_area: { label: "Where you work", hint: "Settings, Service areas. Add the suburbs, towns or regions you serve; your assistant checks job addresses against them." },
  trading_identity: { label: "Your trading name and the sender name customers see", hint: "Add your business name to your business profile (Settings). Replies show it, or what you set under \"How replies show your business\"." },
  contact_number: { label: "The phone number replies may quote", hint: "Add a local business phone number to your business profile (Settings), or set one under \"How replies show your business\"." },
  opening_hours: { label: "Your opening days and hours", hint: "Settings, working hours. your assistant only replies in these hours." },
  services_solar: { label: "The services you offer, including whether you install solar", hint: "Add your services to Knowledge and publish them. Until then, your assistant says it can't confirm a service." },
  inspection_fees: { label: "What a site inspection costs (or that it is free)", hint: "Add it to Knowledge and publish it. Until then, your assistant says the cost needs checking." },
  photo_pricing: { label: "When you can price a job from photos", hint: "Add it to Knowledge and publish it (even if the answer is that you never do)." },
  supplied_fittings: { label: "Whether customers may supply their own fittings", hint: "Add your policy to Knowledge and publish it (even if you decide case by case)." },
  urgent_contact: { label: "How to reach you urgently", hint: "Add your urgent or after-hours contact to Knowledge and publish it." },
  holiday_rules: { label: "Your public holiday and closure rules", hint: "Add your holiday trading to Knowledge and publish it (even if you have none)." },
};

export type PilotInput = {
  /** The business has saved at least one of its Service areas (Settings, Service areas). */
  serviceAreaSet: boolean;
  /** Opening days and times are saved (not the defaults). */
  hoursSet: boolean;
  /** The business has a name to show: on its profile, or the owner's own trading name for replies. */
  nameSet: boolean;
  /** A phone number can be quoted: the owner's own, or a local one on the business profile (appearance.ts). */
  phoneSet: boolean;
  /** Which answers are already in published knowledge (knowledge-coverage.ts). Missing: none found. */
  knowledge?: Partial<Record<ConfirmedItem, boolean>>;
};

export function pilotChecklist(input: PilotInput): PilotItem[] {
  const derived: Record<DerivedItem, boolean> = {
    service_area: input.serviceAreaSet,
    trading_identity: input.nameSet,
    contact_number: input.phoneSet,
    opening_hours: input.hoursSet,
  };
  return [
    ...DERIVED_ITEMS.map((id): PilotItem => ({ id, ...TEXT[id], done: derived[id], how: "derived" })),
    ...KNOWLEDGE_ITEMS.map((id): PilotItem => ({ id, ...TEXT[id], done: input.knowledge?.[id] === true, how: "knowledge" })),
  ];
}

export const pilotReady = (items: readonly PilotItem[]) => items.every((item) => item.done);

/** "Before your assistant acts alone, set up: where you work; ..." for the owner when something is missing. */
export function missingSentence(items: readonly PilotItem[]): string {
  const missing = items.filter((item) => !item.done).map((item) => item.label.charAt(0).toLowerCase() + item.label.slice(1));
  return missing.length === 0 ? "" : `Before your assistant acts alone, set up: ${missing.join("; ")}.`;
}

/** `AI_EMAIL_SKIP_PILOT_CHECKLIST=true` lets a developer try Sophie's own switches without the checklist. Never for a pilot. */
export const pilotChecklistRequired = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  env.AI_EMAIL_SKIP_PILOT_CHECKLIST?.trim() !== "true";
