# 5. Appointment choices (P1)

> **Status: built in code, not yet tested on staging.**
> - The times a reply offers are kept with it (field `offeredSlots` on the triage row: slots in the order shown, time
>   zone, time sent). `threadPendingRequest` returns that list, and a customer's pick is matched against it, not
>   against the request's current order (`conversation.ts`, `triage.ts`).
> - Before a pick is noted, the calendar is read again (`checkChosenTime` in `actions/time-choice.ts`). A time that has
>   been taken, or an offer older than 7 days, is not noted. With the owner's switch on, Sophie sends the new
>   `times_updated` reply (fresh free times, "Nothing is booked yet"); with no free times or no calendar, the owner
>   decides.
> - The "we've noted your time" reply is skipped unless the time was really noted.
> - Wording stays in three separate states: *request received*, *times offered* ("Nothing is booked yet"), *time
>   noted* ("We'll confirm it with you shortly"). Nothing is confirmed without the owner.
> - Gap: a request made before this change has no kept list, so its replies fall back to the request's own order.
> - Tests: `test-ai-email-actions.ts`, `test-ai-email-replies.ts`, `test-ai-email-guards.ts`.

## Problem

The handoff asks that the exact offered times, their time zone and their display order are saved against the
sent email, and that a customer's reply ("the second one") maps to that list. The PR #188 review also found that
offered options can lose their original order.

## What the code does today

- The offered times are saved, in order, on the pending request (`preferredSlots`).
- `chooseOffered` in [lib/ai/email/time-choice.ts](../../lib/ai/email/time-choice.ts) maps "the second one",
  "Wednesday morning" and "2 Dec" to one of them. Morning and afternoon on the same day stay separate.
- The `note_preferred_time` action moves the picked time to the top of the request. It never books anything.
- **Not done:** the offered list is not saved against the sent reply, and availability is not checked again when
  the customer picks.

## Steps

1. **Save the offer with the reply.** When a reply that lists times is queued, store on the outgoing reply record:
   the list of `{date, timeRange}` in the order shown, the business's time zone, the request ID and the time it was
   sent.
2. **Match against the sent list.** In `triage.ts`, read the newest sent offer in this customer's thread (after
   step 1's isolation) and pass that list to `chooseOffered`, instead of the request's current slots.
3. **Check it is still free.** Before `note_preferred_time` runs, recheck the calendar for that session. If it is
   taken or in the past, don't note it: reply with fresh times or put a card in front of the owner.
4. **Expired offers.** Offers older than a set time (for example 7 days) are treated as stale: same as step 3.
5. **Three distinct states and wordings.**
   - Request: "We've received your request."
   - Offered times: "These times are free at the moment. Nothing is booked yet."
   - Confirmed booking: only after the owner confirms.
   Check the templates and compose checks never mix them up.

## Tests

- Unit: the offer saved with a reply keeps its order and time zone.
- Unit: "the second one" maps to the second item of the sent list, even if the request's slots were reordered
  since.
- Unit: a picked time that is now taken gives fresh times, not a note.
- Staging: T06.

## Done when

T06 passes on staging: two same-day sessions stay separate after sending, an ordinal reply maps to the stored
option, stale options trigger a fresh check, and nothing is confirmed without the owner.

## Test emails

Start every test with this email, from an approved test inbox, and wait for Sophie's reply listing the free times.
Write down the times in the order the reply shows them.

**Starting email** (new thread)
Subject: `Site inspection please`
```
Hi, could someone come and inspect our wiring? It's an older house. 15 Example Street, Ryde. Mobile 0400 676 767.

Avery Test
```

To get two sessions on the same day in the offer, leave both the morning and afternoon free on one day in the
test business's calendar.

### APPT-1: Pick by order

Reply in the same thread:
```
The second one works for us.
```

**After the fix:** the second time in the sent reply goes first on the request as Avery's choice. Sophie replies
that the time is noted and nothing is booked yet. The owner confirms it.

### APPT-2: Pick by day and session, when both sessions that day were offered

Reply in the same thread (use the day that had both sessions):
```
Wednesday afternoon suits.
```

**After the fix:** the afternoon session of that day, not the morning one.

### APPT-3: The request's times were reordered before the customer replied

1. Send the starting email and wait for the reply.
2. In the admin panel, open the request and change the order of its times.
3. Reply in the thread: `The first one please.`

**After the fix:** "the first one" means the first time *in the email Avery received*, not the request's new
first time.
**Today:** it uses the request's current order.

### APPT-4: The picked time has since been taken

1. Send the starting email and wait for the reply.
2. Book another job into the first offered session in the calendar.
3. Reply in the thread: `The first one please.`

**After the fix:** Sophie doesn't note a time that's no longer free. She replies with fresh times, or the owner gets
a card.
**Today:** the time is noted without checking.

### APPT-5: An old offer

Reply to a starting email that is more than 7 days old:
```
Is the first time still available?
```

**After the fix:** the offer is stale. Sophie checks the calendar again and replies with fresh times.

### APPT-6: Not a pick

Reply in the same thread:
```
None of those suit, sorry. Tuesday doesn't work either.
```

**After the fix (and today):** no time is noted. The owner sees the email.
