# 2. Quote-only requests and the customer's current intent (P1)

> **Status: built in code, not yet tested on staging.** Done: steps 1 to 3 (`lib/ai/email/latest-text.ts`; the classifier
> reads the newest words, with the quoted history as background only). Steps 4 and 5 are built too: a quote or enquiry reply
> leaves out a work site, work or suburb this customer already gave earlier in the thread (never another person's), and
> the AI may not bring up a site visit in a quote reply unless the approved message or the customer did.
> Tests: `scripts/test-ai-email-guards.ts`.

## Problem

From the tests (email 4, SE-001):

- A quote reply implied that a site visit follows a quote request.
- A later reply asked again for the scope and suburb the customer had already given.
- Quoted history ("quote only at this stage") can override a new request in the same thread, and the reverse.

## What the code does today

- `asksForQuoteOnly` and `applyCodeChecks` in [lib/ai/email/classify.ts](../../lib/ai/email/classify.ts) switch a
  quote-only email to `quote_request`. That type replies with `quote_request_received` and notifies the owner: no
  job, no visit times, no customer activation. Covered by unit tests.
- The classifier rule says the office or signature address is never the work site, and `quotedSite` rejects
  office and PO box addresses.
- The time-choice check strips quoted text. **The classifier still reads the whole body, quoted history
  included.**
- Plain-text, HTML and no-subject variants of SE-001 have not been tested.

## Steps

1. **One shared "latest text" function.** Move the quote-stripping used by the time-choice check into one helper
   (for example `latestText(body)` in `lib/ai/email/`). It removes "On … wrote:" blocks, `>` lines, forwarded
   headers and Outlook "From: … Sent: …" blocks.
2. **Classify the latest text.** Pass the latest text to the classifier as the main input, and the quoted history
   as clearly marked background. Run `asksForQuoteOnly` on the latest text only.
3. **A new request replaces "quote only".** If the latest text asks for a visit or inspection, classify it as
   that, even if earlier mail said "quote only".
4. **Don't ask for known details.** Before the `details_needed` or `enquiry_received` reply, check the thread's
   details for this customer (after step 1's isolation) and leave out anything already given.
5. **Quote wording.** Check `quote_request_received` and the compose prompt never say or imply a visit. Add a
   compose check that rejects "visit", "inspect" or "come out" in a quote reply unless the customer asked for one.

## Tests

- Unit: SE-001 as plain text, as HTML, and with an empty subject. All give `quote_request`, the office address is
  not the site, and no job, slot, activation or visit wording appears.
- Unit: a thread where the first email says "quote only" and the second asks for a visit gives an inspection
  request.
- Unit: a reply where the customer already gave scope and suburb never asks for them again.
- Staging: T01 and T02.

## Done when

T01 (all four SE-001 variants) and T02 pass on staging.

## Test emails

Send from an approved test inbox. "Plain text" and "HTML" mean the email format your mail app sends: in Gmail, use
"Plain text mode" for plain text, and add some bold text for HTML.

### QTE-1: SE-001, plain text, with a subject

Subject: `Quote for 26 downlights`
```
Hi, I'm following up on my call. Could you please send me a quote for installing 26 downlights?
I'm after a quote only at this stage.

Thanks,
Alex Test
Alex Test | Example Business | 10 Sample Street, Lynbrook (office)
```

**After the fix:** a quote reply that asks for the installation address. No job, no request, no visit times, no
account activation. The office address in the footer is not used as the site.
**Today:** passes in unit tests; not yet run on staging.

### QTE-2: SE-001, plain text, no subject

Same body as QTE-1, with the subject left empty.

**After the fix:** the same as QTE-1.

### QTE-3: SE-001, HTML

Same as QTE-1, sent as HTML, with **quote only** in bold.

**After the fix:** the same as QTE-1.

### QTE-4: SE-001, HTML, no subject

Same as QTE-3, with the subject left empty.

**After the fix:** the same as QTE-1.

### QTE-5: The customer asks for a visit later in the same thread

**Email 1:** QTE-1.

**Email 2** (reply in the same thread, keep the quoted text your mail app adds)
```
Actually, could someone come and look first? The site is 20 Sample Street, Lynbrook. My mobile is 0400 777 888.
```

**After the fix:** the latest text asks for a visit, so it is an inspection request. The quoted "quote only" below
it doesn't cancel it. The site is 20 Sample Street, not the office address. Only Alex's own details are used.
**Today:** the classifier reads the quoted "quote only" too, and may keep it as a quote request.

### QTE-6: Details already given aren't asked for again

**Email 1** (new thread)
Subject: `How do I get a quote?`
```
Hi, how do I get a quote? I need 4 new power points and 6 downlights at my place in Ryde.

Sam Test
```

**After the fix:** the reply doesn't ask what work is needed or which suburb: Sam already said. It may ask for the
street address and a phone number. It doesn't say or imply that a site visit follows.
**Today:** the test showed Sophie asking again for scope and suburb, and implying a visit.
