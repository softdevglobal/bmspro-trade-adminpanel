# 8. Duplicates, retries and thank-yous (P2)

> **Status: built in code, not yet tested on staging.**
> - Second duplicate key (`lib/ai/email/duplicates.ts`): the same sender, subject and newest words within 10 minutes
>   is the same email, even with a new Message-ID. It is ignored (no AI request, no card, no reply). Only a one-way key
>   of the words is stored, never the words.
> - One reply per decision was already true (the send key is the decision and the template), and a request's id is
>   built from the email, so a re-run adds nothing twice.
> - A plain thank-you is answered once: after Sophie has replied in the conversation, a second "thanks" gets no
>   reply. Thanks together with a question is a different email and is answered.
> - Not done: the calendar being unreadable only changes the *conversation* paths (time picks, requests added by
>   Sophie), which go to the owner. A plain "request received" reply with no calendar is sent without times, never with
>   invented ones. Re-running a decision after a crash relies on the existing per-action results; I did not add a
>   crash test.
> - Tests: `test-ai-email-pipeline.ts`, `test-ai-email-replies.ts`.

## Problem

- A retried or duplicated incoming email must not cause a second reply or a second record.
- A plain "thanks" from the customer must not get another acknowledgement.
- If settings, identity or the calendar can't be read, Sophie must leave the email for the owner, not guess.

## What the code does today

- The triage row's ID is built from the mailbox connection and the email's Message-ID header (`triageId` in
  [lib/ai/email/triage.ts](../../lib/ai/email/triage.ts)), so the same email is sorted once.
- A decision is written once per email (inside a transaction).
- The reply gate allows at most 5 replies a day in one thread, at least 60 seconds apart.
- **Not checked:** the same email arriving with a different Message-ID (some forwarders and providers do this);
  re-running a decision's actions after a crash; thank-you handling.

## Steps

1. **Second key for duplicates.** Also compare sender, subject, sent time and a hash of the latest text. A match
   within a short window is treated as the same email.
2. **One reply per decision.** Give each outgoing reply an ID built from the decision ID and template, and refuse to
   queue a second one with the same ID. Do the same for created customers and requests (they already use the triage
   ID as a marker; add a check before creating).
3. **Thank-yous.** If the latest text is only thanks (the classifier's `friendlyType`) and has no new question or
   action, don't reply. Mark it read and show it in the daily summary.
4. **Missing data means owner.** If the business profile, email settings or calendar can't be read, stop and put a
   card in front of the owner. No defaults.

## Tests

- Unit: the same email delivered twice, once with a different Message-ID, gives one reply and one request.
- Unit: re-running a decision's actions doesn't queue a second reply.
- Unit: "Thanks heaps!" gives no reply; "Thanks, and can you also do Tuesday?" does.
- Unit: a calendar error leaves a card, not a reply.
- Staging: T07.

## Done when

T07 passes on staging.

## Test emails

### REP-1: The same email delivered twice

1. Send this from an approved test inbox:

   Subject: `Smoke alarm replacement`
   ```
   Hi, could someone replace 3 smoke alarms? 7 Test Place, Ryde. 0400 898 989.

   Harper Test
   ```

2. In the staging mailbox, forward the same email back to itself, or ask your mail admin to re-deliver it.

**After the fix:** one reply, one customer, one request. The second copy is recognised as the same email.
**Today:** a copy with the same Message-ID is caught. A copy with a new Message-ID is not.

### REP-2: A crash part-way through

On staging, stop `bms-web` (`pm2 stop bms-web`) just after Sophie's decision for REP-1 is written and before the
reply is sent, then start it again (`pm2 start bms-web`).

**After the fix:** the actions finish once. No second reply is queued, no second request is added.

### REP-3: A plain thank-you

Reply to any thread where Sophie has already answered:
```
Thanks heaps!
```

**After the fix:** no reply. The email is marked read and shows in the daily summary.

### REP-4: A thank-you with a new question

Reply to the same thread:
```
Thanks! Also, can someone come on Tuesday instead?
```

**After the fix:** Sophie replies to the new question.

### REP-5: The calendar can't be read

On staging, make the calendar unreadable for the test business (for example, temporarily revoke its calendar
connection), then send the REP-1 email again with a new subject.

**After the fix:** no reply with made-up times. The owner gets a card saying the calendar couldn't be read. Put the
calendar connection back afterwards.
