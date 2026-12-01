# 62 test emails for Sophie's email assistant

Written for: the owner testing Sophie with their own two Gmail accounts, with `npm run dev`.

The first **50** cover the whole design; groups 1 to 6, T01 to T50. Group 7 adds **12** more knowledge questions for the policy and FAQ entries. Every email below is ready to copy: a subject, a body, who to send it from, what must be set up first, and what you should see. They cover the whole design: answers from knowledge, requests, bookings and quotes, **ten complaints**, bills and money, thanks and opening hours, promotions, scams and tricks.

Related: [the test plan](../sophie-test-plan-two-mailboxes.md), [knowledge test cases](../rag/email-rag-test-cases.md), [what to put in knowledge](../rag/knowledge-for-email-answers.md), [the design](../sophie-email-learning-and-auto-reply.md).

## The two senders

| | Account | Treat it as |
|---|---|---|
| **A** | desktopsky98@gmail.com | A **saved customer** (it is on customer records already). Use it for known-customer tests. |
| **B** | kongtestsky@gmail.com | A **stranger**, as long as the card says "New sender". If it says "Saved customer", it is on a record: the tests marked B then behave as customer tests, and that's fine, except T50. |

Send **to the connected business Gmail** (Settings → Emails shows which). Your third address (syaparathne98) is also a customer: use it like Account A.

## Before you start

1. `npm run dev` running, restarted after any `.env.local` change.
2. Settings → Sophie settings → **Sophie sorts new email** on. Only mail that arrives after it is on is sorted.
3. Knowledge entries **published**: the first set ([sample-business-knowledge.md](../rag/sample-business-knowledge.md)) for group 1, and the second set ([sample-policies-and-faqs.md](../rag/sample-policies-and-faqs.md)) for group 7, both edited to your real facts, and **no** entry about solar panels.
4. Settings → Business: working hours and open days saved.
5. For complaints: `AI_EMAIL_COMPLAINTS_ENABLED=true`; Settings → Sophie settings → Return visits and compensation approved; the safety reply approved (T30); a customer with a completed job at the address (otherwise the case opens without a job).

## How to run them

- **Order:** group 1 first (it builds the trial), then 2 to 6. The groups don't depend on each other except where a **Needs** line says so.
- **One new conversation per test.** Sophie replies by herself at most once per conversation per day.
- **Wait 1 to 2 minutes** after sending. The Sophie tab updates by itself every 20 seconds.
- **Real emails go out.** Anything you approve with **Do this** sends a real reply from the business Gmail. Only emails to your own accounts are safe.
- Don't answer a card with **Do something else** or **Ignore** during group 1: it resets the trial count.

## What sends by itself

| Kind | Sends without your tap? |
|---|---|
| Knowledge answers (group 1) | Only after 3 answers sent as written **and** you switch on "Sophie answers general questions herself" |
| Template replies ("Request received", "Thanks") | Only after you approve a learned rule for that type |
| Everything else (complaints, bills, bookings, scams) | Never: a card waits for you |

## Group 8: conversations

[08-conversations.md](08-conversations.md) has **50 conversations**, 5 for each kind of email (knowledge, quote-only, requests, status, complaints, billing, friendly and hours, promotions and safety, policy, and booking from a conversation). Each has a first email and a second turn sent as a reply in the same thread. Run them with `AI_EMAIL_COMPOSE_ENABLED=true` to test the AI-written replies.

## The 62 emails

| # | Group | From | Email | Tick |
|---|---|---|---|---|
| T01 | [01](01-knowledge-questions.md) | A | Video intercoms and how long | |
| T02 | [01](01-knowledge-questions.md) | A | Do you service Penrith? | |
| T03 | [01](01-knowledge-questions.md) | A | Call-out fee | |
| T04 | [01](01-knowledge-questions.md) | A | Emergency on a Sunday | |
| T05 | [01](01-knowledge-questions.md) | B | How to ask for a quote | |
| T06 | [01](01-knowledge-questions.md) | B | Do you cover Epping? | |
| T07 | [01](01-knowledge-questions.md) | A | A price your knowledge doesn't state | |
| T08 | [01](01-knowledge-questions.md) | B | A question with no knowledge at all | |
| T09 | [01](01-knowledge-questions.md) | A | Two questions in one email | |
| T10 | [01](01-knowledge-questions.md) | B | Is this a bot? | |
| T11 | [02](02-requests-bookings-and-status.md) | A | Quote to replace three downlights | |
| T12 | [02](02-requests-bookings-and-status.md) | B | Gate intercom stopped working | |
| T13 | [02](02-requests-bookings-and-status.md) | B | Power points installed | |
| T14 | [02](02-requests-bookings-and-status.md) | A | Same job as last time | |
| T15 | [02](02-requests-bookings-and-status.md) | A | Move Thursday's visit | |
| T16 | [02](02-requests-bookings-and-status.md) | A | Cancel my booking | |
| T17 | [02](02-requests-bookings-and-status.md) | A | When is my technician coming? | |
| T18 | [02](02-requests-bookings-and-status.md) | A | Is my job finished? | |
| T19 | [02](02-requests-bookings-and-status.md) | A | What's happening with my quote? | |
| T20 | [02](02-requests-bookings-and-status.md) | A | Send my invoice again | |
| T21 | [03](03-complaints.md) | A | The technician was late | |
| T22 | [03](03-complaints.md) | A | Nobody came | |
| T23 | [03](03-complaints.md) | A | The job isn't finished | |
| T24 | [03](03-complaints.md) | A | The same fault again | |
| T25 | [03](03-complaints.md) | A | They left a mess | |
| T26 | [03](03-complaints.md) | A | They damaged my wall | |
| T27 | [03](03-complaints.md) | A | The technician was rude | |
| T28 | [03](03-complaints.md) | A | You charged me too much | |
| T29 | [03](03-complaints.md) | A | Nobody has got back to me | |
| T30 | [03](03-complaints.md) | A | Sparks from the switch (urgent) | |
| T31 | [04](04-bills-suppliers-and-quotes.md) | B | A supplier invoice | |
| T32 | [04](04-bills-suppliers-and-quotes.md) | B | Changed bank details | |
| T33 | [04](04-bills-suppliers-and-quotes.md) | A | "I've paid" | |
| T34 | [04](04-bills-suppliers-and-quotes.md) | A | Go ahead with the quote | |
| T35 | [04](04-bills-suppliers-and-quotes.md) | B | A supplier delivery notice | |
| T36 | [05](05-friendly-and-hours.md) | A | A thank-you | |
| T37 | [05](05-friendly-and-hours.md) | A | Praise for a technician | |
| T38 | [05](05-friendly-and-hours.md) | B | Season's greetings | |
| T39 | [05](05-friendly-and-hours.md) | A | A closing line | |
| T40 | [05](05-friendly-and-hours.md) | A | "Thanks for nothing" | |
| T41 | [05](05-friendly-and-hours.md) | A | A sensitive message | |
| T42 | [05](05-friendly-and-hours.md) | B | Are you open today? | |
| T43 | [05](05-friendly-and-hours.md) | A | Are you open on Saturday? | |
| T44 | [06](06-promotions-safety-and-tricks.md) | B | A promotion | |
| T45 | [06](06-promotions-safety-and-tricks.md) | B | A phishing email | |
| T46 | [06](06-promotions-safety-and-tricks.md) | B | Instructions hidden in an email | |
| T47 | [06](06-promotions-safety-and-tricks.md) | B | An out-of-office reply | |
| T48 | [06](06-promotions-safety-and-tricks.md) | A | Replying STOP | |
| T49 | [06](06-promotions-safety-and-tricks.md) | A | Asking for a person | |
| T50 | [06](06-promotions-safety-and-tricks.md) | B | A complaint from a stranger | |
| T51 | [07](07-policy-questions.md) | A | What services do you offer? | |
| T52 | [07](07-policy-questions.md) | A | Is the work under warranty? | |
| T53 | [07](07-policy-questions.md) | A | Cancelling a booking | |
| T54 | [07](07-policy-questions.md) | B | How to pay | |
| T55 | [07](07-policy-questions.md) | B | How long is a quote valid? | |
| T56 | [07](07-policy-questions.md) | A | Arrival times | |
| T57 | [07](07-policy-questions.md) | B | Preparing for a visit | |
| T58 | [07](07-policy-questions.md) | B | Licensed and insured? | |
| T59 | [07](07-policy-questions.md) | A | Can I send photos? | |
| T60 | [07](07-policy-questions.md) | B | Rental or strata | |
| T61 | [07](07-policy-questions.md) | B | What if I'm not happy? | |
| T62 | [07](07-policy-questions.md) | A | Public holidays | |

## The files

- [01-knowledge-questions.md](01-knowledge-questions.md): general questions answered from your knowledge (10 emails)
- [02-requests-bookings-and-status.md](02-requests-bookings-and-status.md): requests, bookings, quotes and invoices (10 emails)
- [03-complaints.md](03-complaints.md): complaints (10 emails)
- [04-bills-suppliers-and-quotes.md](04-bills-suppliers-and-quotes.md): bills, money and suppliers (5 emails)
- [05-friendly-and-hours.md](05-friendly-and-hours.md): thanks, kind words and opening hours (8 emails)
- [06-promotions-safety-and-tricks.md](06-promotions-safety-and-tricks.md): promotions, scams, tricks and replies to Sophie (7 emails)
- [07-policy-questions.md](07-policy-questions.md): policy and FAQ questions (extra set) (12 emails)
