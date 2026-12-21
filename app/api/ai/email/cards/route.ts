import { actionLabel, PICKABLE_EXAMPLES } from "@/lib/ai/email/action-list";
import { listCards } from "@/lib/ai/email/cards";
import { fillFromSavedCustomers } from "@/lib/ai/email/customer-prefill";
import { fillFreeTimes } from "@/lib/ai/email/free-sessions";
import { emailActionDeps } from "@/lib/ai/agent/handlers";
import { computeRequestSessionDays } from "@/lib/calendar/slot-occupancy";
import { pickableKinds } from "@/lib/ai/email/kinds";
import { emailTriageAvailable, getEmailSettings } from "@/lib/ai/email/settings";
import { requireSophieOwner } from "@/lib/ai/owner-call/auth";
import { adminDb } from "@/lib/firebase/admin";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

/** Emails waiting for the owner's decision, newest first. Owner only. */
export async function GET(request: Request) {
  try {
    const auth = await requireSophieOwner(request);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    if (!emailTriageAvailable()) return json({ available: false });
    const [settings, cards, kinds] = await Promise.all([
      getEmailSettings(adminDb, auth.businessId),
      listCards(adminDb, auth.businessId),
      pickableKinds(adminDb, auth.businessId),
    ]);
    // A saved customer's phone comes from their own records. Best effort: the form is still usable without it.
    const filled = await fillFromSavedCustomers(adminDb, auth.businessId, cards).catch(() => cards);
    // The first free sessions in your calendar for a card that adds a request. Nothing is booked.
    const actionDeps = emailActionDeps(adminDb);
    const timed = await fillFreeTimes({
      timeZone: actionDeps.timeZone,
      businessHours: actionDeps.businessHours,
      sessionDays: computeRequestSessionDays,
    }, auth.businessId, filled).catch(() => filled);
    // The owner's "Allow Sophie to assign staff and confirm bookings": a request added from a card is then booked
    // with a free, qualified technician when the planner finds one, so the card says so.
    const business = (await adminDb.collection("businesses").doc(auth.businessId).get()).data();
    const sophieBooks = process.env.AI_AUTO_ASSIGN_STAFF_ENABLED === "true" && business?.sophieBookingAuthority === true;
    return json({
      available: true,
      enabled: settings.enabled,
      sophieBooks,
      paused: settings.paused,
      cards: timed,
      // Built-in types and the owner's own; "Do something else" offers the whole fixed list.
      kinds,
      actions: PICKABLE_EXAMPLES.map((action) => ({ action, label: actionLabel(action) })),
    });
  } catch {
    return json({ error: "Could not load your assistant's questions." }, 500);
  }
}
