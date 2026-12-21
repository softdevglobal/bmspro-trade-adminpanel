import "server-only";

import type { Firestore } from "firebase-admin/firestore";

import { loadCustomerContext } from "@/lib/email-integration/mailbox/customer-context";

import type { CardView } from "./cards";

/**
 * A saved customer's details on the card's form. The form starts from what the AI read in the email, which
 * is often no phone number at all; for a sender who is already this business's customer, the phone (and a
 * missing name) come from their own records instead, so the owner doesn't type what Trade already knows.
 *
 * Only for an address on a customer record (`customerMatched`), and only to fill a blank: anything the
 * email itself says stays. Two customer profiles on the address fill nothing (savedCustomerDetails). It is a suggestion for the owner to check;
 * what is saved is still what the owner confirms.
 */
const MAX_LOOKUPS = 20;
const phoneOk = (value: string | null | undefined): value is string => !!value && value.replace(/\D/g, "").length >= 8;
const clean = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** The customer's name and phone: the customer profile first, then the quotes, jobs and requests they are on. */
export async function savedCustomerDetails(db: Firestore, businessId: string, rawEmail: string): Promise<{ name: string | null; phone: string | null }> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return { name: null, phone: null };
  const profiles = await db.collection("customers")
    .where("registeredBusinessId", "==", businessId)
    .where("email", "==", email)
    .limit(2)
    .get();
  // Two profiles on one address: not sure which, so nothing is filled.
  if (profiles.docs.length > 1) return { name: null, phone: null };
  const profile = profiles.docs[0]?.data();
  let name = clean(profile?.fullName, 120) || null;
  let phone = phoneOk(clean(profile?.phone, 40)) ? clean(profile?.phone, 40) : null;
  if (!phone || !name) {
    const context = await loadCustomerContext(db, businessId, email, { customers: new Map([[email, new Set<string>()]]) }).catch(() => null);
    if (!phone && phoneOk(context?.phone)) phone = clean(context!.phone, 40);
    if (!name) name = clean(context?.name, 120) || null;
  }
  return { name, phone };
}

export async function fillFromSavedCustomers(db: Firestore, businessId: string, cards: CardView[]): Promise<CardView[]> {
  const found = new Map<string, { name: string | null; phone: string | null }>();
  // An address on a customer record, even one shared by two names on old requests: the customer PROFILE decides.
  const known = (card: CardView) => !!card.customerName || card.customerMatched;
  const wanted = cards.filter((card) => card.prefill && known(card) && (!card.prefill.phone || !card.prefill.fullName));
  for (const card of wanted) {
    const key = card.sender.address.trim().toLowerCase();
    if (found.size >= MAX_LOOKUPS && !found.has(key)) continue;
    if (!found.has(key)) found.set(key, await savedCustomerDetails(db, businessId, key).catch(() => ({ name: null, phone: null })));
  }
  return cards.map((card) => {
    const saved = card.prefill && known(card) ? found.get(card.sender.address.trim().toLowerCase()) : undefined;
    if (!card.prefill || !saved) return card;
    return {
      ...card,
      prefill: {
        ...card.prefill,
        phone: card.prefill.phone || saved.phone || "",
        fullName: card.prefill.fullName || saved.name || "",
      },
    };
  });
}
