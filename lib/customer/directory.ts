/**
 * The customer directory (R03 LF-08): one compact row per customer of a business, merged from the
 * customers saved for it, its jobs and its requests. Pure, so the merge is tested without Firestore.
 *
 * Identity, not names, decides what is merged:
 * - a saved customer is always its own row; two saved customers are never merged, even when they
 *   share an email or phone;
 * - a job or request joins the row with its customerId, else a row with the same email, else the
 *   same phone, but never a row that belongs to a different customerId;
 * - a record with only a name is never merged by that name: it keeps a row of its own, so two
 *   different people with the same name stay apart.
 * The order records are read in does not change the result.
 */

export type DirectorySourceKind = "saved" | "job" | "request";

export type DirectorySourceRecord = {
  kind: DirectorySourceKind;
  /** The source document id. */
  id: string;
  customerId: string | null;
  name: string;
  email: string;
  phone: string;
  /** When the work happened (the scheduled day, else when it was created); null for saved customers. */
  at: number | null;
};

export type CustomerDirectoryEntry = {
  /** Stable row id: `c:<customerId>`, `e:<email>`, `p:<phone>` or `r:<kind>:<record id>`. */
  key: string;
  customerId: string | null;
  name: string;
  email: string;
  phone: string;
  /** A customer saved for the business (Add customer, the booking portal). */
  saved: boolean;
  jobs: number;
  requests: number;
  lastActivityAt: number | null;
};

export function directoryEmailKey(value: string): string {
  return value.trim().toLowerCase();
}

/** Digits only, with an Australian +61 / 0061 prefix written as the leading 0. */
export function directoryPhoneKey(value: string): string {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("0061")) digits = digits.slice(2);
  if (digits.startsWith("61") && digits.length >= 10) digits = `0${digits.slice(2)}`;
  return digits.length >= 6 ? digits : "";
}

const KIND_ORDER: Record<DirectorySourceKind, number> = { saved: 0, job: 1, request: 2 };

export function mergeCustomerDirectory(records: readonly DirectorySourceRecord[]): CustomerDirectoryEntry[] {
  // Saved customers first, so each keeps its own row; then oldest work first, ties by id.
  const ordered = [...records].sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || (a.at ?? 0) - (b.at ?? 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const entries: CustomerDirectoryEntry[] = [];
  const byCustomer = new Map<string, CustomerDirectoryEntry>();
  const byEmail = new Map<string, CustomerDirectoryEntry>();
  const byPhone = new Map<string, CustomerDirectoryEntry>();
  const nameAt = new Map<CustomerDirectoryEntry, number>();

  for (const record of ordered) {
    const customerId = record.customerId?.trim() || null;
    const email = directoryEmailKey(record.email);
    const phone = directoryPhoneKey(record.phone);
    const name = record.name.trim();
    const fits = (entry: CustomerDirectoryEntry | undefined) =>
      entry && (!customerId || !entry.customerId || entry.customerId === customerId) ? entry : undefined;

    let entry = customerId ? byCustomer.get(customerId) : undefined;
    if (!entry && record.kind !== "saved") {
      entry = fits(email ? byEmail.get(email) : undefined) ?? fits(phone ? byPhone.get(phone) : undefined);
    }
    if (!entry) {
      if (!customerId && !email && !phone && !name) continue;
      entry = {
        key: customerId ? `c:${customerId}` : email ? `e:${email}` : phone ? `p:${phone}` : `r:${record.kind}:${record.id}`,
        customerId,
        name,
        email: record.email.trim(),
        phone: record.phone.trim(),
        saved: false,
        jobs: 0,
        requests: 0,
        lastActivityAt: null,
      };
      entries.push(entry);
      nameAt.set(entry, record.at ?? 0);
    } else {
      if (!entry.email && email) entry.email = record.email.trim();
      if (!entry.phone && phone) entry.phone = record.phone.trim();
      // The newest work has the name the customer uses now, unless the business saved one.
      if (name && (!entry.name || (!entry.saved && (record.at ?? 0) >= (nameAt.get(entry) ?? 0)))) {
        entry.name = name;
        nameAt.set(entry, record.at ?? 0);
      }
    }

    if (customerId && !entry.customerId) entry.customerId = customerId;
    if (entry.customerId && !byCustomer.has(entry.customerId)) byCustomer.set(entry.customerId, entry);
    // Only records that carry an identity (an id, email or phone) can be found again.
    if (customerId || email || phone) {
      if (email && !byEmail.has(email)) byEmail.set(email, entry);
      if (phone && !byPhone.has(phone)) byPhone.set(phone, entry);
    }

    if (record.kind === "saved") entry.saved = true;
    else {
      if (record.kind === "job") entry.jobs += 1;
      else entry.requests += 1;
      if (record.at !== null && (entry.lastActivityAt === null || record.at > entry.lastActivityAt)) {
        entry.lastActivityAt = record.at;
      }
    }
  }

  const label = (entry: CustomerDirectoryEntry) => (entry.name || entry.email || entry.phone).toLowerCase();
  return entries.sort((a, b) => label(a).localeCompare(label(b)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
