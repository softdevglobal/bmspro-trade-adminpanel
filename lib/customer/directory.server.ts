import "server-only";

import { adminDb } from "@/lib/firebase/admin";
import { toMillis } from "@/lib/onboarding/services/display";
import { countReads } from "@/lib/server-timing";
import { CUSTOMER_COLLECTION } from "@/lib/customer/types";
import {
  mergeCustomerDirectory,
  type CustomerDirectoryEntry,
  type DirectorySourceKind,
  type DirectorySourceRecord,
} from "@/lib/customer/directory";

/** The most records read from each source; past it the oldest work is left out and `truncated` says so. */
export const DIRECTORY_SOURCE_LIMIT = 5000;

/** Only the fields the directory needs: no notes, line items, addresses or prices are read out. */
const WORK_FIELDS = ["customer", "customerId", "scheduledSlot", "createdAt", "client", "clientEmail", "clientPhone"];

type Row = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A `YYYY-MM-DD` scheduled day as UTC midnight, else null. */
function dayMillis(value: unknown): number | null {
  const day = text(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) ? at : null;
}

function fromWork(kind: DirectorySourceKind, id: string, data: Row): DirectorySourceRecord {
  const customer = (data.customer && typeof data.customer === "object" ? data.customer : {}) as Row;
  const slot = (data.scheduledSlot && typeof data.scheduledSlot === "object" ? data.scheduledSlot : {}) as Row;
  return {
    kind,
    id,
    customerId: text(data.customerId) || null,
    // Records made by the older app keep the customer in client / clientEmail / clientPhone.
    name: text(customer.fullName) || text(data.client),
    email: text(customer.email) || text(data.clientEmail),
    phone: text(customer.phone) || text(data.clientPhone),
    at: dayMillis(slot.date) ?? toMillis(data.createdAt),
  };
}

export type CustomerDirectory = {
  customers: CustomerDirectoryEntry[];
  /** A source had more than DIRECTORY_SOURCE_LIMIT records, so the oldest work is not counted. */
  truncated: boolean;
};

/**
 * The business's customers for the app's Customers screen. An owner sees every customer: those
 * saved for the business and everyone on its jobs and requests. A staff member sees only the
 * customers of the jobs and requests assigned to them, and no saved customers.
 */
export async function getCustomerDirectory(
  businessId: string,
  viewer: { uid: string; role: string },
): Promise<CustomerDirectory> {
  const staff = viewer.role === "staff";
  const work = (collection: "jobs" | "requests") => {
    const base = adminDb.collection(collection).where("businessId", "==", businessId);
    // Staff: equality filters only, which need no extra index.
    const scoped = staff
      ? base.where("assignedTo.uid", "==", viewer.uid)
      : base.orderBy("createdAt", "desc");
    return scoped.select(...WORK_FIELDS).limit(DIRECTORY_SOURCE_LIMIT).get();
  };
  const [saved, jobs, requests] = await Promise.all([
    staff
      ? null
      : adminDb.collection(CUSTOMER_COLLECTION)
        .where("registeredBusinessId", "==", businessId)
        .select("fullName", "email", "phone")
        .limit(DIRECTORY_SOURCE_LIMIT)
        .get(),
    work("jobs"),
    work("requests"),
  ]);

  const records: DirectorySourceRecord[] = [];
  for (const doc of saved?.docs ?? []) {
    const data = doc.data() ?? {};
    records.push({
      kind: "saved",
      id: doc.id,
      customerId: doc.id,
      name: text(data.fullName),
      email: text(data.email),
      phone: text(data.phone),
      at: null,
    });
  }
  for (const doc of jobs.docs) records.push(fromWork("job", doc.id, doc.data() ?? {}));
  for (const doc of requests.docs) records.push(fromWork("request", doc.id, doc.data() ?? {}));
  countReads(Math.max(1, records.length));

  const full = (snapshot: { size: number } | null) => (snapshot?.size ?? 0) >= DIRECTORY_SOURCE_LIMIT;
  return {
    customers: mergeCustomerDirectory(records),
    truncated: full(saved) || full(jobs) || full(requests),
  };
}
