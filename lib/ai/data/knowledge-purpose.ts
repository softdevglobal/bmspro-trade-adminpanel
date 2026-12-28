/**
 * "What is this file?" for imported knowledge. The chosen description (plus the
 * owner's optional note) is added to the start of every passage from that entry,
 * so Sophie knows, for example, that a product list is this business's own
 * products for sale. No server-only imports: the dashboard uses this too.
 */
/** Help guides Sophie may talk a caller through, one step at a time. Added on the Tech support page only. */
export const TECH_SUPPORT_PURPOSE = "tech_support";
export const KNOWLEDGE_PURPOSES = ["products", "prices", "policies", "about", "other", TECH_SUPPORT_PURPOSE] as const;
export type KnowledgePurpose = (typeof KNOWLEDGE_PURPOSES)[number];

export const PURPOSE_NOTE_MAX = 300;

/** Shown to the owner when choosing. */
export const PURPOSE_LABEL: Record<KnowledgePurpose, { title: string; hint: string }> = {
  products: { title: "Products we sell", hint: "Items you sell, with prices and/or stock" },
  prices: { title: "Our prices", hint: "Prices for your services, labour and call-outs" },
  policies: { title: "Our policies and terms", hint: "Warranty, payment, cancellation and similar" },
  about: { title: "Information about our business", hint: "Services, areas, about us" },
  other: { title: "Other", hint: "Describe it yourself" },
  tech_support: { title: "Tech support guide", hint: "Simple steps a caller can safely try" },
};

/** What the AI knowledge page offers. Guides have their own page. */
export const GENERAL_PURPOSES = KNOWLEDGE_PURPOSES.filter(purpose => purpose !== TECH_SUPPORT_PURPOSE);

/** What Sophie reads at the top of each passage. Written about the business, not to the AI. */
const PURPOSE_TEXT: Record<Exclude<KnowledgePurpose, "other">, string> = {
  products: "These are products this business sells, with its own prices and stock.",
  prices: "These are this business's own prices for its services and labour.",
  policies: "These are this business's own policies and terms.",
  about: "This is information about this business.",
  tech_support: "This is a help guide from this business for a caller to follow.",
};

export const isKnowledgePurpose = (value: unknown): value is KnowledgePurpose =>
  (KNOWLEDGE_PURPOSES as readonly unknown[]).includes(value);

/** One plain line, or "" when no description was chosen (older entries). */
export function describePurpose(purpose: unknown, note: unknown): string {
  const cleanNote = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, PURPOSE_NOTE_MAX) : "";
  if (!isKnowledgePurpose(purpose)) return "";
  const base = purpose === "other" ? "" : PURPOSE_TEXT[purpose];
  return [base, cleanNote].filter(Boolean).join(" ");
}

/** "Other" needs the owner's own words; the others work without a note. */
export function purposeError(purpose: unknown, note: unknown): string | null {
  if (!isKnowledgePurpose(purpose)) return "Choose what this file is.";
  if (typeof note === "string" && note.trim().length > PURPOSE_NOTE_MAX) return `Keep the note under ${PURPOSE_NOTE_MAX} characters.`;
  if (purpose === "other" && (typeof note !== "string" || note.trim().length < 3)) return "Describe what this file is.";
  return null;
}
