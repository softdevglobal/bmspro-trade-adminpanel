/**
 * The places a business serves (its own Service areas), and optionally places it never goes. Pure.
 *
 * Nothing is assumed: with no Service areas saved, Sophie doesn't check at all. With a list:
 *  - a place on the excluded list is `out`, whatever else is true;
 *  - a place on the service list is `in`;
 *  - a place on neither, when a service list exists, is `unknown`: the owner decides;
 *  - with only an excluded list, any other place is `in`.
 * The suburb the customer wrote decides. Only when there is no suburb is the address text searched, because a
 * street can share a name with a suburb ("Penrith Road, Ryde").
 */

export type ServiceArea = {
  /** Suburbs or four-digit postcodes the business covers. Empty: no list. */
  serviceSuburbs: string[];
  /** Suburbs or postcodes the business never goes to. */
  excludedSuburbs: string[];
  /** Non-null once there is a list to check against. */
  approvedAt: number | null;
};

export const NO_SERVICE_AREA: ServiceArea = { serviceSuburbs: [], excludedSuburbs: [], approvedAt: null };

export type AreaOutcome = "unconfigured" | "in" | "out" | "unknown";
export type AreaCheck = { outcome: AreaOutcome; place: string | null };

const STATES = new Set(["nsw", "vic", "qld", "sa", "wa", "tas", "nt", "act"]);

/** Lower case, letters and numbers only, state names dropped. Postcodes stay as their own words. */
function words(value: string): string[] {
  return value.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((word) => word && !STATES.has(word));
}
const normal = (value: string) => words(value).join(" ");

/** Cleans what the owner typed: one place per entry, 2 to 40 characters, no duplicates, at most 200. */
export function tidyPlaces(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,;]+/) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const place = item.replace(/\s+/g, " ").trim();
    const key = normal(place);
    if (place.length < 2 || place.length > 40 || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(place);
    if (out.length >= 200) break;
  }
  return out;
}

/**
 * The business's own Service areas (Settings, Service areas: the list on its public booking page) as the place check
 * reads them. A place on the list is `in`; a place that isn't is the owner's decision. No list: no check.
 */
export function serviceAreaFrom(places: readonly string[] | null | undefined): ServiceArea {
  const serviceSuburbs = tidyPlaces(places ?? []);
  return { serviceSuburbs, excludedSuburbs: [], approvedAt: serviceSuburbs.length > 0 ? 1 : null };
}

/** Does this listed place appear in the customer's place? Postcodes match a four-digit word; names match whole words. */
function listed(place: string, haystack: string[]): boolean {
  const name = words(place);
  if (name.length === 0) return false;
  if (name.length === 1 && /^\d{4}$/.test(name[0])) return haystack.includes(name[0]);
  const text = ` ${haystack.join(" ")} `;
  return text.includes(` ${name.join(" ")} `);
}

export function checkArea(place: { suburb?: string | null; address?: string | null }, area: ServiceArea): AreaCheck {
  const configured = area.approvedAt !== null && (area.serviceSuburbs.length > 0 || area.excludedSuburbs.length > 0);
  if (!configured) return { outcome: "unconfigured", place: null };
  const suburb = (place.suburb ?? "").replace(/\s+/g, " ").trim();
  const address = (place.address ?? "").replace(/\s+/g, " ").trim();
  if (!suburb && !address) return { outcome: "unknown", place: null };

  // The suburb decides; its postcode (if written in the address) can too. With no suburb, the address text.
  const postcodes = words(address).filter((word) => /^\d{4}$/.test(word));
  const haystack = suburb ? [...words(suburb), ...postcodes] : words(address);
  const shown = suburb || address;
  const excluded = area.excludedSuburbs.find((item) => listed(item, haystack));
  if (excluded) return { outcome: "out", place: suburb || excluded };
  if (area.serviceSuburbs.length === 0) return { outcome: "in", place: shown };
  return area.serviceSuburbs.some((item) => listed(item, haystack)) ? { outcome: "in", place: shown } : { outcome: "unknown", place: shown };
}
