# 10. Staging tests and sign-off

Run on the real staging mailbox, with synthetic customers and approved test inboxes only. Live auto-send stays
off.

## Before each run, record

- The staging deployment and the commit the web app and `bms-crons` are running (`pm2 describe bms-web`, and
  `git rev-parse HEAD` on the server).
- The test business's settings (email settings, identity, service area).
- For each email: the fixture used, the message ID, the classifier result, the draft the owner approved, the
  request or job state before and after, and any audit event.

Capture records before and after, not only screenshots of the email.

## Tests

| Test | Covers | Pass if |
|---|---|---|
| T01 Quote-only | Step 2 | The 26-downlight request with and without a subject, in plain text and HTML. The office footer is not the site. A quote reply only: no job, booking, slot offer, activation or dispatch. |
| T02 Current intent | Steps 1, 2 | The customer later asks for a real visit in the same thread. The quoted "quote only" doesn't cancel it. Only this customer's details for this job are reused. |
| T03 Past date and coverage | Steps 3, 4 | Both past-date cases get a clarifying reply with no substitute times. Out-of-area is final for that site. A changed suburb is checked separately. |
| T04 Answers and branding | Steps 6, 7 | Known and unknown service and policy cases (solar, fees, materials, estimates), with no made-up claims. Two synthetic businesses show their own trading name, sender and contact details, with no BMS branding. |
| T05 Customer isolation | Step 1 | A synthetic thread with two people shows no carry-over of the other person's details in the reply, the extracted fields or the records, for both businesses. |
| T06 Appointment choices | Step 5 | Two same-day sessions stay separate after sending. An ordinal reply maps to the stored option. Stale options trigger a fresh check. Nothing is confirmed without review. |
| T07 Duplicates and fallback | Step 8 | A duplicate delivery creates no second reply or record. If settings, identity or the calendar can't be read, the email is left for the owner. |

## Order

1. T05 first. Stop the pilot if it fails.
2. T01 (all four SE-001 variants), then T02.
3. T03, T06, T04, T07.
4. One genuine inspection request end to end.
5. Then SE-002 onwards, one thread at a time. Stop on a material failure.

## Sign-off

- SE-001 closes only when all four T01 variants pass on staging.
- The pilot widens only after T05 passes and there are no open critical booking or routing failures.
- No production claim without a separate runtime sign-off.
