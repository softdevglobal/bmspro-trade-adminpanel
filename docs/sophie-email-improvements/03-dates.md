# 3. Past and unclear dates (P1)

> **Status: built in code, not yet tested on staging.** Past dates and unclear dates are both built. A date written in the email that has already passed, in
> the business's time zone, gets the `date_needed` reply (no times, nothing held), and no request is added
> (`lib/ai/email/request-guard.ts`). A day and month written with a slash, both 12 or under and
> different, with no year ("03/04") gets the `date_unclear` reply asking which date they mean ("3 April or 4 March"),
> with no times offered. Words like "last Monday" are not read as dates.
> Tests: `scripts/test-ai-email-guards.ts`, `test-ai-email-actions.ts`, `test-ai-email-replies.ts`.

## Problem

From the tests (emails 1, 2 and 6):

- A customer asked for an intercom inspection on 15 January 2024. Sophie replied with December 2026 times.
- The later Ryde switchboard request also gave a past date.

Sophie must ask for a new date, not substitute or hold one.

## What the code does today

- The only past-date check is on the calendar reminder action
  ([lib/ai/email/actions/records.ts](../../lib/ai/email/actions/records.ts), `addCalendarReminder`).
- `rule-details.ts` and `offeredSessions` in `actions/reply.ts` offer the next free sessions whatever date the
  customer gave.
- `parseWrittenDate` already reads written dates in the business's time zone.

## Steps

1. **Read the date the customer asked for.** Run each `extracted.preferredTimes` entry through
   `parseWrittenDate`, using the business's time zone and the email's sent date.
2. **Sort the result into three cases:**
   - *past*: before today in the business's time zone;
   - *unclear*: no year and could be either year, "next Friday" sent on a Friday, or day and month that could be
     swapped;
   - *fine*: today or later.
3. **Past or unclear: ask, don't offer.** Add a reply template, `date_needed` (v1), and use it instead of
   `request_received`. Example: "15 January 2024 has already passed. Could you send a future date that suits you
   for the intercom inspection? Nothing has been booked." No times listed, no request slots held.
4. **Don't create a request with a past date.** `rule-details.ts` returns "needs a date", so the request isn't
   added until the customer answers.
5. **The next email continues the conversation.** When the customer replies with a new date, the normal flow runs
   again.

## Tests

- Unit: "15 January 2024" in December 2026 gives `date_needed`, no times, no request.
- Unit: a date with no year that has passed this year is read as next year only when that is clear; otherwise it is
  unclear.
- Unit: today's date in the business's time zone is fine, even when it is already tomorrow in UTC.
- Staging: T03 (both past-date cases).

## Done when

Both past-date cases on staging get a clarifying reply, with no substitute times and no held slot.

## Test emails

Dates below assume the test runs in December 2026. If you run it later, keep the past dates in the past and the
future dates in the future.

### DATE-1: A past date with a year

Subject: `Intercom inspection`
```
Hi, could someone inspect our video intercom on 15 January 2024? The address is 8 Test Lane, Ryde.
My mobile is 0400 121 212.

Morgan Test
```

**After the fix:** "15 January 2024 has already passed. Could you send a future date that suits you for the
intercom inspection? Nothing has been booked." No times listed. No request added.
**Today:** Sophie offers December 2026 times.

### DATE-2: The customer answers with a future date

Reply to DATE-1 in the same thread:
```
Sorry, I meant 15 January 2027, in the morning if possible.
```

**After the fix:** the normal flow runs: a pending request (or a card, if conversation booking is off), with
15 January 2027 morning first if it is free.

### DATE-3: A past date with no year

Subject: `Switchboard inspection`
```
Hi, can someone come and inspect the switchboard on 20 November? 5 Demo Street, Ryde. 0400 343 434.

Taylor Test
```

**After the fix:** 20 November is read as 20 November 2026, which has passed, so Sophie asks for a new date. No
times are offered and no request is added.

### DATE-4: An unclear date

Subject: `Power point repair`
```
Hi, could someone come on 03/04? 9 Example Close, Ryde. 0400 565 656.

Jamie Test
```

**After the fix:** "Could you confirm which date you mean by 03/04? It could be 3 April or 4 March. Nothing has been
booked." No times are offered and no request is added.

### DATE-5: Today's date, late in the day

Send this after 9 pm Sydney time, so it is already the next day in UTC:
```
Hi, is there any chance someone could look at a tripping safety switch tomorrow? 11 Test Road, Ryde. 0400 787 878.
```

**After the fix:** "tomorrow" is read in the business's time zone (Sydney), not UTC. It is not treated as past.
