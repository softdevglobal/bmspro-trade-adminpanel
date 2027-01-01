# NDIS and Support at Home upgrade R01: QA evidence for CQA15–CQA29

Page 34 of the R01 developer handover lists CQA15–CQA29 (claims, finance and payroll). These conditions belong to chapters C04–C08 (NDIS claims, Support at Home, the finance ledger and payroll), which another developer is building. Those chapters are not in this code yet, so none of these conditions can pass here.

Three conditions have a catalogue part that this team built (C02). That part is proven by the tests below. The rest of each condition stays open for the C04–C08 work.

Rules followed: automated tests on synthetic data only. No payments, wages, tax filings or claims were made. Finance and payroll specialists still need to check the source tables and the current external templates.

## Build tested

| Repository | Branch | Commit | Run at (UTC) | Result |
|---|---|---|---|---|
| Trade admin panel | ndis-and-support-at-home | f05187f | 2027-01-01 08:28 | care-catalogue 65/65 passed |

Tools: Node 26.13.1. Run again with `npm run test:care-catalogue`.

## Summary

| ID | Pass condition | Status | Chapter |
|---|---|---|---|
| CQA15 | Correct funding-type payment route and version-specific template; no incorrect government claim. | Partial (catalogue side only) | C02 (this team); payment routes and claims: C04 (other developer) |
| CQA16 | 90-day warning uses actual delivery date; exception preserves original date. | Not assessed | C04 (other developer) |
| CQA17 | Source changed after validation; reapprove exact version; settled claim amendment not overwrite. | Partial (catalogue side only) | C02 (this team); claim reapproval and amendment: C04 (other developer) |
| CQA18 | Simultaneous approval/replay produces one claim and one reservation only. | Not assessed | C04, C07 (other developer) |
| CQA19 | Lost submit response remains unknown; official receipt checked before retry. | Not assessed | C04 (other developer) |
| CQA20 | SAH eKit missing/stale blocks export; valid official sample mapping byte/field parity. | Partial (catalogue side only) | C02 (this team); SAH export and parity: C05–C06 (other developer) |
| CQA21 | Historical vs Oct 1 SAH personal care category applied on delivery date. | Not assessed | C05 (other developer) |
| CQA22 | Wrong NAPS ID or service, budget source, wraparound or Notice of Decision blocked. | Not assessed | C05 (other developer) |
| CQA23 | SAH valid $100 actual, account estimate $40: exact units/price, overspend flagged no fake claim. | Not assessed | C05–C06 (other developer) |
| CQA24 | SAH $80 govt $20 contribution receipt, exact balances, duplicate event is no-op. | Not assessed | C06–C07 (other developer) |
| CQA25 | Zero-service month statement generated; actual agency balances and contributions reconcile. | Not assessed | C06 (other developer) |
| CQA26 | Part pay, rejection, refund/amend receipt linked without duplicate or lost original. | Not assessed | C04, C07 (other developer) |
| CQA27 | Unapproved award profile blocks pay export; NDIS price not worker pay. | Not assessed | C08 (other developer) |
| CQA28 | Actual care/travel/break/penalties & minimum engagement match approved payroll fixture. | Not assessed | C08 (other developer) |
| CQA29 | Payroll batch export/replay, employee/contractor distinction and supervised amendment. | Not assessed | C08 (other developer) |

"Partial (catalogue side only)" means the catalogue part is proven and the claim, SAH or payroll part is not built here. "Not assessed" means the whole condition belongs to C04–C08.

## Evidence for the catalogue parts

### CQA15: Partial (catalogue side only)

**Expected:** Correct funding-type payment route and version-specific template; no incorrect government claim.

**Notes:** Proven: with no official template loaded, every claim type is held; a claim type maps only to the exact external code, never an internal alias; live export is blocked for 1 January lines, internal codes and unmapped claim types. Not proven: the payment route per funding type and the claim itself (C04). The official claim templates have not been supplied.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | has no official template yet, so every claim type is held | passed (0.2 ms) |
| Trade care-catalogue | maps only to the exact external code and never to an internal alias | passed (0.1 ms) |
| Trade care-catalogue | blocks live export for 1 January lines, internal codes and unmapped claim types | passed (0.3 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA17: Partial (catalogue side only)

**Expected:** Source changed after validation; reapprove exact version; settled claim amendment not overwrite.

**Notes:** Proven: a catalogue version is published only with the exact approved digest, and readback fails when any stored row, cell or count changes, including the source checks. Not proven: reapproving a claim after its source changed, and amending a settled claim without overwriting it (C04).

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | moves DRAFT → VALIDATED → PUBLISHED only with the exact approved digest and a finance note | passed (0.2 ms) |
| Trade care-catalogue | passes for the stored rows and fails when any row, cell or count changes | passed (1.7 ms) |
| Trade care-catalogue | checks the source again at readback | passed (47.3 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA20: Partial (catalogue side only)

**Expected:** SAH eKit missing/stale blocks export; valid official sample mapping byte/field parity.

**Notes:** Proven: with no published Support at Home reference, a service date is held (SAH_REFERENCE_UNVERIFIED). Not proven: byte and field parity with an official sample (C06). The SAH eKit has not been supplied.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | holds on missing, ambiguous, retired, draft or invalid input | passed (0.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

## Inputs still needed before C04–C08 can pass

- Official NDIS claim templates (bulk payment request and plan manager invoice formats).
- The Support at Home eKit, with an official sample for field and byte parity.
- The finance rounding rule and reviewed claim rule sets.
- Approved award profiles and rates, and an approved payroll fixture.
