# 1. Customer isolation in a thread (P0)

> **Status: built in code, not yet tested on staging.** Done: steps 1 to 4 and the owner card in step 5 (more than one
> sender in a thread). Not done: comparing the site address with the address on the customer's record.
> Code: `lib/ai/email/conversation.ts` (`threadDetails`, `threadHasOtherSenders`, `threadPendingRequest`),
> `triage.ts` (stores `senderKey` on each row), `actions/reply.ts` (`conversationTurns`).
> Tests: `scripts/test-ai-email-guards.ts`. Rows written before this change have no stored sender, so they count as
> "someone else": an old thread goes to the owner once, instead of being merged.

> **Dry run done in code (not staging):** ISO-1, ISO-2 and ISO-4 below run through the real sorting and action code with a
> fake mailbox, calendar and classifier (`scripts/test-ai-email-scenarios.ts`, part of `npm run test:ai-email`), and
> pass. ISO-3 (the forwarded email) is not covered, because it depends on how the live AI reads a forward. All four
> still have to be run on the staging mailbox.

## Problem

A thread can have more than one person in it: a tenant and a landlord, a customer and their partner, a forwarded
email. Sophie must never use one person's name, phone number or address for another person's request.

## What the code does today

- Every query is filtered by `businessId`, so one business never sees another business's mail. That part is fine.
- `threadDetails` in [lib/ai/email/conversation.ts](../../lib/ai/email/conversation.ts) reads every sorted email
  in the thread and merges the extracted name, phone, address, suburb and service, newest first. **It does not
  check who sent each email.** It also doesn't check which mailbox connection the email came through.
- `buildRuleDetails` in [lib/ai/email/rule-details.ts](../../lib/ai/email/rule-details.ts) checks that the
  *current* sender is trusted, but uses the merged details from everyone.
- Result: if a second participant writes their phone number or address in the thread, it can end up on the saved
  customer and the pending request.

## Steps

1. **Store the sender on each triage row.** When a triage row is written (`triage.ts`), keep the normalised
   sender address and the mailbox connection ID next to `result.extracted`. Old rows without them are treated as
   "unknown sender" and never merged.
2. **Filter `threadDetails`.** Only merge rows with the same `businessId`, the same connection ID and the same
   normalised sender address as the current email. Leave everything else out.
3. **Filter `threadPendingRequest` the same way,** so a time pick only applies to a request created from the same
   customer's emails.
4. **Filter the AI's conversation context.** `conversationTurns` in
   [lib/ai/email/actions/reply.ts](../../lib/ai/email/actions/reply.ts) feeds earlier messages to the compose
   step. Keep only messages from this customer and Sophie's own replies to them.
5. **Unclear ownership goes to the owner.** If the thread has more than one external sender, or the site address
   in the email differs from the address on the customer's record, don't add a request automatically: put a card
   in front of the owner ("Two people are writing in this thread; check whose job this is").
6. **Extraction:** keep the classifier rule that footer, signature and office addresses are never the work site.

## Tests

- Unit: a thread with emails from A and B. A's request is built only from A's details; B's phone and address
  never appear in the merged details, the customer record or the request.
- Unit: an old row with no stored sender is ignored.
- Unit: a thread with two external senders produces an owner card, not an automatic request.
- Staging: T05 in [10-staging-sign-off.md](10-staging-sign-off.md), for two synthetic businesses.

## Done when

T05 passes on staging: reply text, extracted fields and resulting records show no carry-over between people or
businesses.

## Test emails

Use two approved test inboxes, called **Inbox A** and **Inbox B** below, and synthetic names only. Send each email
as a reply in the same thread unless it says "new thread". Wait for Sophie's reply (or the owner card) before
sending the next one.

### ISO-1: A second person adds their details to the thread

**Email 1** (from Inbox A, new thread)
Subject: `Switchboard check`
```
Hi, can someone come and check our switchboard? It keeps tripping.

Thanks,
Jordan Test
```

**Email 2** (from Inbox B, reply-all in the same thread, CC Inbox A)
```
Hi, I'm Jordan's landlord. My number is 0400 111 222 and the property is 14 Example Road, Ryde.

Casey Landlord
```

**Email 3** (from Inbox A, reply in the same thread)
```
My mobile is 0400 333 444.
```

**After the fix:** Sophie doesn't add a request. Two people are writing in this thread, so the owner gets a card:
"Two people are writing in this thread; check whose job this is." Casey's phone and address do not appear on
Jordan's customer record, any request or any reply.
**Today:** the merged details can take Casey's address and use it for Jordan's request.

### ISO-2: The same customer gives their details over several emails

**Email 1** (from Inbox A, new thread)
Subject: `Downlights in the kitchen`
```
Hi, do you install downlights? I'd like 6 in the kitchen.

Jordan Test
```

**Email 2** (from Inbox A, reply)
```
I'm at 22 Sample Street, Ryde. Mobile 0400 333 444.
```

**After the fix:** both emails come from the same sender, so their details are merged. Sophie has the name, phone,
work and site, and she adds a pending request (or offers it on a card, if conversation booking is off).
**Today:** same. This is the control case: it must keep working.

### ISO-3: A forwarded email from someone else

**Email 1** (from Inbox A, new thread)
Subject: `Fwd: Power points`
```
Hi, forwarding this from my neighbour, can you help her too?

---------- Forwarded message ---------
From: Riley Neighbour
Hi, I need 3 new power points at 30 Other Avenue, Ryde. Call me on 0400 555 666.
```

**After the fix:** Sophie doesn't save Riley as Jordan, and she doesn't put Riley's address or phone on a request
for Jordan. The owner gets a card.
**Today:** the forwarded address and phone can be read as Jordan's.

### ISO-4: Two businesses (run for both test businesses)

Send ISO-2 to the staging mailbox of **Business 1**, then the same emails to **Business 2**.

**After the fix:** each business gets its own customer record and request. Nothing from one shows up in the other's
mailbox, customers, requests or replies.
**Today:** expected to pass (every query is filtered by business). Check it anyway; it is part of T05.
