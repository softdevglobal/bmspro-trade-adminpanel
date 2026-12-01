# 7. Answering every question (P2)

> **Status: built in code, not yet tested on staging.**
> - The classifier now lists each question in the customer's newest message (`questions`, at most 6, personal data
>   removed).
> - The AI reply (`compose.ts`) must answer each one from the approved message or a published passage, citing it, or say
>   it can't be confirmed or needs checking (source `check`: no figures, no yes or no). Each question gets its own
>   search of this business's knowledge. A reply that skips a question, or only repeats the customer's words back,
>   falls back to the template.
> - A follow-up ("I'll check", "I can check with our team") is only allowed when the workflow really notifies the
>   owner; otherwise the reply may only say it can't be confirmed from the information available.
> - Not done: an unknown *service* isn't looked up in a structured service list (there isn't one). It is only answered
>   from published knowledge, and otherwise flagged as "can't confirm".
> - Tests: `scripts/test-ai-email-compose.ts`.

## Problem

From the tests (emails 1 and 2, Solar panels): Sophie replied with a list of other services. The customer's
follow-up questions about inspection fees, an estimate and customer-supplied fittings were not answered.

## What the code does today

- `composeReply` in [lib/ai/email/compose.ts](../../lib/ai/email/compose.ts) writes the reply from the template's
  approved message, the business's published knowledge and the conversation. Code checks stop it inventing figures,
  dropping approved figures or adding links.
- It does not list the customer's questions, and it doesn't check each one is answered.
- When the business hasn't published a policy (fees, fittings, photo estimates), the reply leaves the question out
  rather than saying it needs checking.

## Steps

1. **List the questions.** Add `questions: string[]` to the classifier's output: each separate question in the
   latest text, in the customer's words.
2. **Answer or flag each one.** Give the compose step the list. For each question, the AI either answers from a
   published passage (source required) or writes that it needs checking ("I'll need to check what the visit would
   cost"). Nothing else counts.
3. **Check coverage.** Extend the compose checker: every question must be answered with a source or flagged as
   needing a check. If not, fall back to the template, and the owner sees the questions on the card.
4. **Unknown services.** If the customer asks about a service that isn't in the business's service list, say so
   plainly: "I can't confirm from our current service list whether we install solar panels." Never list other
   services instead.
5. **Only promise follow-ups that happen.** "Someone will check" only when the action list includes a notify-owner
   step for this email.

## Tests

- Unit: the Solar panels follow-up (fees, estimate, fittings) gives a reply that answers or flags all three.
- Unit: a service missing from the list gives the "can't confirm" wording, not a list of other services.
- Unit: a reply that skips one question falls back to the template.
- Staging: T04 (answers part).

## Done when

The known and unknown service and policy cases in T04 pass on staging, with no made-up claims.

## Test emails

Before testing, make sure the test business's service list does **not** include solar, and that its published
knowledge says nothing about inspection fees, photo estimates or customer-supplied fittings. For ANS-4, publish one
passage: "Site inspections cost $99, taken off the job price if you go ahead."

### ANS-1: A service the business hasn't listed

Subject: `Solar panels`
```
Hi, do you install solar panels?

Parker Test
```

**After the fix:** "I can't confirm from our current service list whether we install solar panels. I can check with
our team if you'd like." No list of other services.
**Today:** the test showed Sophie replying with a list of other services.

### ANS-2: Several questions in one email, none with a published answer

Reply to ANS-1 in the same thread:
```
OK. A few questions: how much is an inspection? Can you give me an estimate from photos? And can I supply my own
light fittings?
```

**After the fix:** one reply that covers all three: "I'll need to check what an inspection would cost, whether we
can give an estimate from photos, and whether your fittings are suitable. Nothing has been booked." No prices, no
yes or no that isn't published.
**Today:** the test showed these questions left unanswered.

### ANS-3: Scope already given, photo question

Subject: `Wiring quote in Ryde`
```
Hi, I need 4 power points and 6 downlights at my place in Ryde. Can I send photos instead of having someone come out?

Sam Test
```

**After the fix:** "Thanks for the details about the Ryde job. If you have photos, send them through and we'll let
you know whether we can give an estimate from those or need to inspect first. No visit has been booked." No
question about what work or which suburb.

### ANS-4: One question with a published answer, one without

Subject: `Inspection cost`
```
Hi, how much is an inspection, and can I use my own downlights?
```

**After the fix:** the inspection cost is answered from the published passage ($99, taken off the job price). The
downlights question is flagged as needing a check. Nothing else is invented.

### ANS-5: No promise of a follow-up that won't happen

Send ANS-2 with notify-owner removed from the actions for this type.

**After the fix:** the reply doesn't say someone will check or call. It falls back to the template, and the owner
sees the questions on the card.
