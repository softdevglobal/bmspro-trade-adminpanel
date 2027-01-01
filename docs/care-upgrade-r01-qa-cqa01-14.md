# NDIS and Support at Home upgrade R01: QA evidence for CQA01–CQA14

Page 33 of the R01 developer handover lists CQA01–CQA14 (scope, catalogue and visits). This record gives, for each one, the build that was tested, the synthetic test (fixture) that proves it, the expected and actual result, the log line, and a place for the reviewer to sign.

Rules followed: every result is an automated test run on synthetic data. No real participant data was used. An uploaded CSV or a new screen is never counted as a pass.

## Builds tested

| Repository | Branch | Commit | Run at (UTC) | Result |
|---|---|---|---|---|
| CarePlus | ndis-and-support-at-home | 726782a, plus the new CQA12 test in tests/shift-handover.test.ts (committed after this run) | 2027-01-01 08:21 | 887 of 887 passed |
| Trade admin panel | ndis-and-support-at-home | 6309883 | 2027-01-01 08:21 | care-catalogue 65/65, ndis-setup 46/46, care-catalogue-emulator 13/13, Firestore rules 677/677, Storage rules 4/4 |
| Trade mobile | ndis-and-support-at-home | 6e99f62 | 2027-01-01 08:22 | 178 of 178 passed (care handover, check-out, missed follow-up, NDIS, session and security tests) |

Tools: Node 26.13.1, Flutter 3.38.4, firebase-tools 15.19.1 emulators (Firestore, Auth, Storage).

## Summary

| ID | Pass condition | Status | Chapter |
|---|---|---|---|
| CQA01 | Two tenants: reject cross-provider participant, clinical, job and storage access. | Pass | C01, C17 (this team) |
| CQA02 | Expired provider scope/unmapped participant blocks routine care; general Trade unaffected. | Pass | C01 (this team) |
| CQA03 | Consent withdrawal or changed authority immediately blocks prior sharing; signed history preserved. | Partial | C01 (this team); sharing and portal: C13–C14 (other developer) |
| CQA04 | NDIS, SAH, private pay require different code, funding and export routes. | Partial | C02 (this team); funding and export routes: C04–C06 (other developer) |
| CQA05 | 998 current + 19 legacy rows with literal Bereavement, exact fields/flags; checksum mismatch rejected. | Pass (synthetic only) | C02 (this team) |
| CQA06 | Duplicate/conflicting date rows quarantine, unknown/blank never interpreted as zero. | Pass | C02 (this team) |
| CQA07 | Dec31/Jan1 service boundary uses approved final version; absent final publication blocks claim. | Pass | C02, C03 (this team) |
| CQA08 | Correct registration tier, geography, payer and official item conditions or HOLD. | Pass | C03 (this team) |
| CQA09 | 90 minutes at $60/h exactly $90; above cap/invalid unit or quote conditions blocked. | Pass | C03 (this team) |
| CQA10 | Travel/cancellation/nonface allowed only with flag and valid evidence, no duplication. | Pass | C03 (this team) |
| CQA11 | Recurring visit, overlap/replacement, leave, travel, credential expiry correctly handled. | Not assessed | C09 rostering (other developer) |
| CQA12 | Reassigned worker cannot sign new care from previously open screen. | Pass | C12 handover (this team) |
| CQA13 | Offline replay once, correct midnight/DST and stale indicator; no inflated auto-checkout. | Partial | C12 (this team); visit app offline: C10 (other developer) |
| CQA14 | Missed visit triggers one backup/escalation; no ordinary delivered claim. | Partial | C03, C12 (this team); backup worker: C09–C10 (other developer) |

"Partial" means the part built by this team is proven and the rest belongs to a chapter that is not built here yet. "Not assessed" means the whole condition belongs to another chapter.

## Evidence

### CQA01: Pass

**Expected:** Two tenants: reject cross-provider participant, clinical, job and storage access.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | two tenants: one provider cannot read or change another provider’s schemes or participants | passed (13.7 ms) |
| CarePlus | Admin review, cross-provider isolation, quarterly controls, attachment quarantine, ZIP and isolated restore | passed (526.5 ms) |
| CarePlus | Incidents reject staff from another provider and staff-assigned owners | passed (20.8 ms) |
| CarePlus | Storage rejects moving an existing record into another provider workspace | passed (5.3 ms) |
| CarePlus | HQA02 one shift, two residents: separate records, no cross-resident or cross-provider access | passed (56.8 ms) |
| Trade Firestore rules | staff cannot move themselves to another business | passed (assertion in a 0-failure run) |
| Trade Firestore rules | cannot read ndis_visit_evidence | passed (assertion in a 0-failure run) |
| Trade Storage rules | Storage rule checks passed | passed (assertion in a 0-failure run) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA02: Pass

**Expected:** Expired provider scope/unmapped participant blocks routine care; general Trade unaffected.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | an expired NDIS registration stops NDIS work; a separate private funder keeps working | passed (54.0 ms) |
| CarePlus | Unsigned or unmapped records are rejected before CarePlus data is created | passed (163.4 ms) |
| Trade ndis-setup | holds NDIS groups when the registration expires, while ordinary work stays available | passed (0.3 ms) |
| Trade ndis-setup | leaves ordinary jobs as Standard Trade, including old and malformed records | passed (0.9 ms) |
| Trade ndis-setup | holds every group while the link is paused | passed (0.1 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA03: Partial

**Expected:** Consent withdrawal or changed authority immediately blocks prior sharing; signed history preserved.

**Notes:** Proven: withdrawn consent stops new visits, withdrawal history is kept, and a representative decision needs checked authority. Not proven: that sharing already given to named people, organisations or the portal stops when consent is withdrawn or the authority changes; that sharing is built in C13–C14. Open question for the clinical lead: the Trade handover channel checks the roster and provider status but not consent, so a rostered worker still sees the handover for an existing visit after service consent is withdrawn.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | withdrawn consent stops new visits and a new consent restores them | passed (30.8 ms) |
| CarePlus | Consent records retain separate purposes and withdrawal history | passed (2.1 ms) |
| CarePlus | Representative decisions require checked authority and cannot become implicit generic consent | passed (3.5 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA04: Partial

**Expected:** NDIS, SAH, private pay require different code, funding and export routes.

**Notes:** Proven: NDIS, Support at Home and internal codes are kept apart and internal codes are never exported. Funding and export routes per payer are C04–C06.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | never accepts a registration group as an item code or the other way round | passed (0.6 ms) |
| Trade care-catalogue | refuses NDIS and internal codes as Support at Home codes but invents no SAH shape | passed (0.1 ms) |
| Trade care-catalogue | never exports internal service codes, claim types, groups or awards | passed (0.1 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA05: Pass (synthetic only)

**Expected:** 998 current + 19 legacy rows with literal Bereavement, exact fields/flags; checksum mismatch rejected.

**Notes:** Synthetic fixtures only. Acceptance on the real file needs the official workbook (.xlsx, SHA-256 starting 40bba04f), which has not been supplied; a PDF printout cannot be imported.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | imports when counts, the item-number mix and every verified example match, and records what was checked | passed (24.5 ms) |
| Trade care-catalogue | rejects a checksum mismatch before anything is read | passed (0.1 ms) |
| Trade care-catalogue | refuses a missing literal Bereavement, a wrong unit or quote, and a missing example | passed (63.5 ms) |
| Trade care-catalogue | reads Yes / No quotes and Y / N / NA flags exactly; NA is never N | passed (0.1 ms) |
| Trade care-catalogue | rejects a file whose row or sheet counts differ from the official counts | passed (0.5 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA06: Pass

**Expected:** Duplicate/conflicting date rows quarantine, unknown/blank never interpreted as zero.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | quarantines rows for the same item with overlapping dates, keeps distinct periods | passed (0.3 ms) |
| Trade care-catalogue | keeps blank, zero and $1 apart and never rounds | passed (0.2 ms) |
| Trade care-catalogue | follows the quote, no price and $1 unit rules; a missing price is never zero | passed (0.6 ms) |
| Trade care-catalogue | finds the one row for an exact code and date; quarantined rows are never used | passed (0.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA07: Pass

**Expected:** Dec31/Jan1 service boundary uses approved final version; absent final publication blocks claim.

**Notes:** The final January 2027 schedule is not published in the system, so 1 January services are held, as designed.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | holds 1 January services until the final schedule is published; never carries old rates over | passed (0.2 ms) |
| Trade care-catalogue | uses the service's local date: 12:30 am 1 January in Sydney is still 31 December UTC | passed (15.5 ms) |
| Trade care-catalogue | holds January services until the final schedule is published; a new January item without a source is unpublished (CQA07) | passed (0.5 ms) |
| Trade care-catalogue | blocks live export for 1 January lines, internal codes and unmapped claim types | passed (0.3 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA08: Pass

**Expected:** Correct registration tier, geography, payer and official item conditions or HOLD.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | uses the region's own limit and never assumes National (CQA08) | passed (0.3 ms) |
| Trade care-catalogue | checks the registration on the service date for NDIA-managed; plan-managed is priced with the registration noted | passed (0.2 ms) |
| Trade care-catalogue | reads the registration on the date from the CarePlus record, strictly | passed (0.2 ms) |
| Trade ndis-setup | holds a group that is not on the registration; no recorded groups never holds | passed (0.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA09: Pass

**Expected:** 90 minutes at $60/h exactly $90; above cap/invalid unit or quote conditions blocked.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | prices 90 minutes at an agreed $60/h as exactly $90.00 under the $64.59 national limit (CQA09) | passed (4.4 ms) |
| Trade care-catalogue | blocks $70/h where the limit applies, as one price exception, and never changes the agreement | passed (0.4 ms) |
| Trade care-catalogue | keeps time exact: whole minutes, one unit form, and no rounding without an approved rule | passed (0.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA10: Pass

**Expected:** Travel/cancellation/nonface allowed only with flag and valid evidence, no duplication.

**Notes:** No reviewed schedule rule sets are loaded yet, so specialised claim types are held until finance supplies them.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | allows travel, cancellation and non-face-to-face only with the flag, a reviewed agreement, the schedule rules and valid records | passed (1.4 ms) |
| Trade care-catalogue | never claims the same record, booking, trip share or worker time twice (no duplicate bundled or separate lines) | passed (1.5 ms) |
| Trade care-catalogue | checks the claim reason against the item flag; the flag is necessary, never sufficient | passed (0.3 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA11: Not assessed

**Expected:** Recurring visit, overlap/replacement, leave, travel, credential expiry correctly handled.

**Notes:** Rostering is the other developer's chapter. The one related test below is listed for reference only and does not prove CQA11.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | Historical visits remain editable after staff deactivation, without permitting new or reassigned work | passed (166.0 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA12: Pass

**Expected:** Reassigned worker cannot sign new care from previously open screen.

**Notes:** The CQA12 test was added for this record: the worker opens the visit, the visit is reassigned, and every request from the old screen is refused (403) with nothing written; the new worker can record care.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | CQA12 a reassigned worker cannot sign new care from a previously open screen | passed (50.2 ms) |
| CarePlus | HQA07 concurrent reassignment and retried accepts give one responsibility and idempotent receipts | passed (86.5 ms) |
| CarePlus | HQA03 ineligible incoming worker cannot receive or accept; manager exception raised | passed (79.4 ms) |
| CarePlus | Trade care handover channel: signed, exact staff and visit mapping, scoped view | passed (141.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA13: Partial

**Expected:** Offline replay once, correct midnight/DST and stale indicator; no inflated auto-checkout.

**Notes:** Proven for handover notes: midnight and daylight-saving times, and a replay saves once; the app recognises a replayed save; an auto check-out reply without a confirmed record is not treated as success. Offline visit recording and the visit stale indicator are C10.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | HQA10 midnight and daylight-saving shifts keep actual and recording time, chronology and local display | passed (5.0 ms) |
| CarePlus | HQA10 + HQA11 late progress note keeps event and recording time apart; a replay saves once | passed (10.5 ms) |
| Mobile | a replayed save is recognised when CarePlus already holds the same draft | passed (8 ms) |
| Mobile | a 2xx without a confirmed record is malformed, not success | passed (8 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA14: Partial

**Expected:** Missed visit triggers one backup/escalation; no ordinary delivered claim.

**Notes:** Proven: a missed visit is never claimed as delivered, a missing handover raises one escalation, and a missed visit needs an owner, due date and reason. Sending one backup worker is C09–C10.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Trade care-catalogue | a standard claim needs the delivered record: actual time on the service date, never more minutes, never a missed visit (CQA14) | passed (1.6 ms) |
| CarePlus | HQA04 missing handover or no substitute: factual finish, unresolved, one escalation, no acceptance | passed (28.9 ms) |
| CarePlus | attention keeps a missed visit listed until its follow-up is done | passed (0.4 ms) |
| CarePlus | missed visit requires an owner, due date and reason | passed (1.0 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

## How to run again

- CarePlus: `npm test`
- Trade: `npm run test:care-catalogue`, `npm run test:ndis-setup`, `npm run test:care-catalogue-emulator`, `npm run test:rules`, `npm run test:security` (the last three start the Firebase emulators)
- Mobile: `flutter test test/care_handover_test.dart test/auto_check_out_test.dart test/missed_follow_up_test.dart test/ndis_test.dart test/ndis_widgets_test.dart test/ndis_session_cache_test.dart test/security_access_test.dart test/session_gate_test.dart`

Record the new commit, date and totals in "Builds tested" after each run. A reviewer signs only results they have seen on the exact build listed.
