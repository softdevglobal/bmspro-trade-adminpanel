# 6. Trading identity (P1)

> **Status: built in code, not yet tested on staging.**
> - Cause of "ymsy": outgoing mail used the connected account's own display name (`outbox.ts`). Replies now carry the
>   business's sender name (`fromName` on the send; `lib/email-integration/outbox.ts`, `actions/reply.ts`).
> - New owner setting, Settings, Sophie, "How replies show your business": trading name, sender name and the phone
>   number to quote. Saving them is the owner's approval. An empty line uses the business profile; with no sender name
>   the trading name is used. Code: `lib/ai/email/appearance.ts`.
> - Cause of the +94 number (most likely): the business profile's phone. For an Australian business, a profile
>   number that isn't an Australian number is now left out of replies; the owner's own phone setting is always used.
>   I have not confirmed it was the profile on that test account.
> - Not done: setting these by a confirmed voice command, and holding a reply when there is no approved identity (a
>   reply still goes out under the profile's business name; with no business name at all it isn't sent).
> - Tests: `test-ai-email-guards.ts`, `test-ai-email-replies.ts`.

## Problem

From the tests (all threads):

- Replies arrived with the sender name "ymsy", which is the connected mailbox account's own display name.
- A Ryde reply showed a +94 contact number.

Replies must use the business's approved trading name, sender name and contact details.

## What the code does today

- The signature is "Sophie" and the business name, from the business profile
  (`emailActionDeps.businessProfile` in [lib/ai/agent/handlers.ts](../../lib/ai/agent/handlers.ts)). There is no
  "AI assistant" line and no BMS Pro branding in replies.
- The phone in replies comes from `businesses.businessPhone`. Nothing checks it is an Australian number or that the
  owner approved it.
- The "From" display name comes from the connected mailbox account, not from our settings.

## Steps

1. **Find where the +94 number came from.** Check the Ryde thread's triage row, the business profile and the
   compose output. It is either the business profile's phone, or the AI copied a number from the email. Fix the
   source.
2. **Approved identity settings.** Add `senderName`, `tradingName` and `replyPhone` to the email settings, with an
   approval timestamp and the user who set them. Change them only from authenticated owner settings or a confirmed
   voice command, and record the change.
3. **Use the sender name when sending.** Set the display name on outgoing replies from `senderName` (for Gmail and
   Outlook, the `From` header display name on the sent message). If the provider can't set it, show the owner which
   name customers will see.
4. **Only approved numbers.** The signature uses `replyPhone` only when it is set and approved. The compose checks
   reject any phone number in the AI's text that isn't the approved number or the customer's own.
5. **No identity, no send.** If the business has no approved trading name, leave the reply as a draft for the
   owner.

## Tests

- Unit: two synthetic businesses produce their own trading name, sender name and phone.
- Unit: a composed sentence containing a phone number that isn't approved is rejected.
- Unit: no approved identity means the reply stays a draft.
- Staging: T04 (branding part).

## Done when

T04 passes on staging for two businesses: the right name and number, and no generic BMS branding.

## Test emails

Set up two test businesses with different identities, for example:

| | Business 1 | Business 2 |
|---|---|---|
| Trading name | Test Spark Electrical | Demo Volt Services |
| Sender name | Test Spark Electrical | Demo Volt Services |
| Reply phone | (02) 9000 0001 | (02) 9000 0002 |

### ID-1: The sender name and signature

Send to each business's staging mailbox:

Subject: `Do you do switchboard upgrades?`
```
Hi, do you do switchboard upgrades?

Quinn Test
```

**After the fix:** in the customer's inbox, the reply's "From" name is the business's sender name (not "ymsy" or
the mailbox account's name). The signature shows that business's trading name and its own reply phone. No
"BMS Pro" and no "AI assistant".
**Today:** the "From" name is the mailbox account's display name.

### ID-2: A phone number in the customer's email

Send to Business 1:

Subject: `Call me back`
```
Hi, can someone call me about a quote for new lights? You can reach me on +94 77 123 4567.

Quinn Test
```

**After the fix:** Sophie's reply never shows +94 77 123 4567 as the business's number. The only business number in
the reply is (02) 9000 0001.
**Today:** the Ryde test reply showed a +94 number; step 1 of this file finds where it came from.

### ID-3: No approved identity

Remove the approved trading name from Business 2, then send ID-1 to it.

**After the fix:** the reply is left as a draft for the owner and is not sent.
