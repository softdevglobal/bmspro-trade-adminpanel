/**
 * Files given to the assistant in chat: shared limits, types and the rules that
 * decide what is already saved. Pure: used by the browser card, the API and tests.
 */
import { validateCustomerForm, type CustomerFormInput } from "@/lib/customer/form";
import { toAuLocalPhoneDigits } from "@/lib/phone/au-phone";

/** Hosting limits the request body to about 4.5 MB. */
export const ASSISTANT_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** A 100-row read took 50 s of the 55 s allowed, so the limit is half that. */
export const ASSISTANT_MAX_ROWS = 50;
export const ASSISTANT_FILE_ACCEPT = ".jpg,.jpeg,.png,.webp,.gif,.pdf,.docx,.xlsx,.csv,.txt,.pptx,.md";
/** Browser event fired after a file is added to AI knowledge from chat. */
export const KNOWLEDGE_CHANGED_EVENT = "trade:knowledge-changed";
/** Browser event fired after items change from chat, so an open Item list reloads. */
export const ITEMS_CHANGED_EVENT = "trade:items-changed";

export type CustomerRow = {
  fullName: string; email: string; phone: string; mobile: string; company: string; notes: string;
  street: string; suburb: string; state: string; postcode: string;
};
export type ItemRow = { name: string; code: string; description: string; priceAud: number | null };

export type ReviewedCustomer = CustomerRow & { problem: string | null };
export type ReviewedItem = ItemRow & { problem: string | null; existingPriceAud: number | null };

export type FileReview = { customers: ReviewedCustomer[]; items: ReviewedItem[]; notes: string[] };
export type SaveOutcome = { label: string; status: "added" | "updated" | "skipped" | "failed"; reason: string | null };

export const itemKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function customerForm(row: CustomerRow): { ok: true; value: CustomerFormInput } | { ok: false; error: string } {
  return validateCustomerForm({
    ...row,
    address: { street: row.street, suburb: row.suburb, state: row.state, postcode: row.postcode },
  });
}

/** Email and phone numbers that identify a person; "+61 4…" and "04…" are the same number. */
export function contactKeys(contact: { email?: string; phone?: string; mobile?: string }): string[] {
  const keys: string[] = [];
  const email = contact.email?.trim().toLowerCase();
  if (email) keys.push(`email:${email}`);
  for (const raw of [contact.phone, contact.mobile]) {
    const digits = toAuLocalPhoneDigits(raw ?? "");
    if (digits.length >= 6) keys.push(`phone:${digits}`);
  }
  return [...new Set(keys)];
}

type ExistingCustomer = { fullName: string; email: string; phone: string; mobile?: string };

/** Says why each row cannot be added, or null. Also catches the same person twice in one file. */
export function reviewCustomers(rows: CustomerRow[], existing: ExistingCustomer[]): ReviewedCustomer[] {
  const taken = new Map<string, string>();
  for (const customer of existing) {
    for (const key of contactKeys(customer)) taken.set(key, `already saved as ${customer.fullName || "another customer"}`);
  }
  return rows.map((row) => {
    const checked = customerForm(row);
    if (!checked.ok) return { ...row, problem: checked.error };
    const keys = contactKeys(checked.value);
    const clash = keys.map((key) => taken.get(key)).find(Boolean);
    if (clash) return { ...row, problem: `Same email or phone: ${clash}.` };
    for (const key of keys) taken.set(key, `row "${checked.value.fullName}" in this file`);
    return { ...row, problem: null };
  });
}

export function itemProblem(row: ItemRow): string | null {
  if (!row.name.trim()) return "No item name.";
  if (row.name.trim().length > 200) return "Name is longer than 200 characters.";
  if (row.priceAud === null || !Number.isFinite(row.priceAud) || row.priceAud < 0) return "No price. Type one to add it.";
  return null;
}

export function reviewItems(rows: ItemRow[], existing: { name: string; priceAud: number }[]): ReviewedItem[] {
  const saved = new Map(existing.map((item) => [itemKey(item.name), item.priceAud]));
  const seen = new Set<string>();
  return rows.map((row) => {
    const key = itemKey(row.name);
    const existingPriceAud = saved.get(key) ?? null;
    let problem = itemProblem(row);
    if (key && seen.has(key)) problem = "Same name appears earlier in this file.";
    seen.add(key);
    return { ...row, existingPriceAud, problem };
  });
}
