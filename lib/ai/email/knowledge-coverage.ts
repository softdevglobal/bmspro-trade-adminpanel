import type { ConfirmedItem } from "./readiness";

/**
 * Which of the owner's pilot answers are already in their PUBLISHED knowledge (docs/sophie-email-improvements/09). Pure.
 *
 * Sophie reads her answers from the knowledge the business published (the same RAG store the phone and email answers
 * use), so when the owner publishes "a site inspection costs $99" there is nothing more to confirm: she can get it.
 * This is a plain-words check over the published entries, not a promise that every question is covered; a reply that
 * can't find an answer still says it can't confirm it.
 */

export type PublishedEntry = { title: string; kind: string; body: string };

const TOPICS: Record<ConfirmedItem, RegExp[]> = {
  // Which services are offered (and so whether solar is).
  services_solar: [/\b(we|our)\b.{0,60}\b(install|supply|repair|offer|provide|specialise|specialize|do)\b/i, /\bservices?\b.{0,80}\b(include|offered|provide)/i],
  // What a site inspection or call-out costs, or that it is free.
  inspection_fees: [
    /\b(inspection|assessment|call[- ]?out|site visit|quote visit)\b.{0,120}(\$\s?\d|\bfree\b|\bno (charge|cost|fee)\b|\bfee\b|\bcost|\bcharge)/i,
    /(\$\s?\d|\bfree\b|\bfee\b|\bcost|\bcharge).{0,120}\b(inspection|assessment|call[- ]?out|site visit)\b/i,
  ],
  // When a job can be priced from photos.
  photo_pricing: [/\b(photos?|pictures?|images?)\b[\s\S]{0,260}\b(quote|quotes|estimate|estimates|price|pricing)\b/i, /\b(quote|estimate|price|pricing)\b[\s\S]{0,260}\b(photos?|pictures?|images?)\b/i],
  // Whether customers may supply their own fittings.
  supplied_fittings: [
    /\b(supply|supplied|supplying|bring|provide|buy|purchase)\b.{0,60}\b(own|their)\b.{0,40}\b(fittings?|fixtures?|lights?|downlights?|products?|materials?|parts?|equipment)\b/i,
    /\b(customer|client)[- ]supplied\b/i,
    /\b(own|customer)\b.{0,30}\b(fittings?|fixtures?)\b/i,
  ],
  // How to reach the business urgently.
  urgent_contact: [/\b(urgent|emergency|after[- ]hours|out of hours|24\/7)\b.{0,140}(\bcall\b|\bphone\b|\bcontact\b|\bnumber\b|\d{4})/i],
  // Public holidays and closures.
  holiday_rules: [/\b(public holidays?|bank holidays?|christmas|new year|easter|closed (on|over|during)|closures?|holiday (hours|period))\b/i],
};

/** Each item the owner has already covered in published knowledge. An item with no match stays false. */
export function knowledgeCoverage(entries: readonly PublishedEntry[]): Record<ConfirmedItem, boolean> {
  const texts = entries.map((entry) => `${entry.title}\n${entry.body}`);
  const covered = (item: ConfirmedItem) => texts.some((text) => TOPICS[item].some((pattern) => pattern.test(text)));
  const result = Object.fromEntries((Object.keys(TOPICS) as ConfirmedItem[]).map((item) => [item, covered(item)])) as Record<ConfirmedItem, boolean>;
  // A published "Service descriptions" entry is the business's service list.
  if (entries.some((entry) => entry.kind === "service_descriptions" && entry.body.trim().length > 20)) result.services_solar = true;
  return result;
}
