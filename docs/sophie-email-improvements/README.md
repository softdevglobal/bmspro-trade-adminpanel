# Sophie email improvements

The plan for the developer handoff "Sophie Email Recommendations" (1 December 2026). Each file in this folder
covers one area: what the tests showed, what our code does today, the steps to fix it, and when it counts as done.

**Ground rules while this work is open**

- The pilot stays in owner-approved draft mode. Keep `AI_EMAIL_GROUNDED_AUTO_SEND_ENABLED=false` and leave the
  owner's "Sophie books requests from conversations" switch off on staging.
- "In our code" is not "proven on staging". An item is closed only after its staging test in
  [10-staging-sign-off.md](10-staging-sign-off.md) passes on the real staging mailbox.
- Use synthetic customers and approved test inboxes only.

## Where we are

Steps 1 to 9 are built in code and covered by unit tests (`npm run test:ai-email`, 410 passing). Step 10, the staging
sign-off, is the part that is left, and it can only be done on the staging mailbox. Nothing has been run on the staging mailbox yet, so none of this is signed off.

| # | Area | Priority | Today | File |
|---|---|---|---|---|
| 1 | Customer isolation in a thread | P0 | **Built, needs staging test** | [01-customer-isolation.md](01-customer-isolation.md) |
| 2 | Quote-only and current intent | P1 | **Built, needs staging test** | [02-quote-and-current-intent.md](02-quote-and-current-intent.md) |
| 3 | Past and unclear dates | P1 | **Past dates built**; unclear dates not | [03-dates.md](03-dates.md) |
| 4 | Service area and exclusions | P1 | **Built, needs staging test** | [04-service-area.md](04-service-area.md) |
| 5 | Appointment choices | P1 | **Built, needs staging test** | [05-appointment-choices.md](05-appointment-choices.md) |
| 6 | Trading identity | P1 | **Built, needs staging test** | [06-trading-identity.md](06-trading-identity.md) |
| 7 | Answering every question | P2 | **Built, needs staging test** | [07-answer-completeness.md](07-answer-completeness.md) |
| 8 | Duplicates and thank-yous | P2 | **Built, needs staging test** | [08-replay-and-thank-you.md](08-replay-and-thank-you.md) |
| 9 | Owner decisions before the pilot | Before pilot | **Built, needs staging test** | [09-owner-settings.md](09-owner-settings.md) |
| 10 | Staging tests and sign-off | Release gate | Not started | [10-staging-sign-off.md](10-staging-sign-off.md) |

The code review on Trade PR #188 has three open findings that map onto this plan: customer-data scoping (step 1),
quoted history overriding the current request (step 2), and appointment options losing their order (step 5).

## Order of work

1. **Customer isolation (P0).** Release blocker. Nothing else ships to the pilot until this passes T05.
2. **Past dates** and **service area.** Both stop Sophie offering times she shouldn't. They share the
   "ask instead of offering times" reply path, so build them together.
3. **Current intent:** trim quoted history before classifying.
4. **Appointment choices:** save the offered list against the sent message and recheck availability.
5. **Trading identity:** sender display name and the contact number.
6. **Owner settings** (step 9) so each business can fill in what steps 4 and 7 read.
7. **Answer completeness**, then **duplicates and thank-yous.**
8. Run the staging sign-off (step 10) one test at a time; stop on a material failure.

## Test emails

Files 01–08 each end with a **Test emails** section: ready-to-send emails (sender, subject, body), what Sophie
should do after the fix, and what she does today. The IDs are ISO, QTE, DATE, AREA, APPT, ID, ANS and REP. Use
synthetic names and approved test inboxes only, and send one thread at a time.

## How every step is checked

- Unit tests in `scripts/test-ai-email-*.ts` (`npm run test:ai-email`), using the fake Firestore.
- `rm -rf .next/dev/types && npx tsc --noEmit -p .`
- The matching staging test (T01–T07) in [10-staging-sign-off.md](10-staging-sign-off.md), with before and after
  records, not only screenshots of the email.
