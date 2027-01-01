# NDIS and Support at Home upgrade R01: QA evidence for CQA30–CQA42

Page 35 of the R01 developer handover lists CQA30–CQA42 (care, privacy and release). This record gives, for each one, the build tested, the synthetic tests that prove it, the actual result and a place for the reviewer to sign.

Rules followed: automated tests on synthetic data only. No real patient data and no payment operations. A new screen is never counted as a pass.

## Builds tested

| Repository | Branch | Commit | Run at (UTC) | Result |
|---|---|---|---|---|
| CarePlus | ndis-and-support-at-home | 9a83878 | 2027-01-01 08:33 | 887 of 887 passed |
| Trade admin panel | ndis-and-support-at-home | 34f4833 | 2027-01-01 08:33 | care-handover 5/5, CarePlus outbound policy 7/7, CarePlus list 6/6 |
| Trade mobile | ndis-and-support-at-home | 6e99f62, plus the sign-out test now also checking NDIS answers and 304 copies (test/security_verification_test.dart, committed after this run) | 2027-01-01 08:33 | 114 of 114 passed (security, session cache, 304 store, NDIS session, care handover, CarePlus list) |

Tools: Node 26.13.1, Flutter 3.38.4.

## Summary

| ID | Pass condition | Status | Chapter |
|---|---|---|---|
| CQA30 | RN/EN/worker/admin role and participant-specific competence control actual clinical writes. | Not assessed | C11 nursing (other developer) |
| CQA31 | Refused/missed med fact recorded; no AI dosing/auto-sign; current appropriate plan. | Not assessed | C11 nursing (other developer) |
| CQA32 | Clinical deterioration uses approved escalation immediately; responsible person and receipt. | Not assessed | C11 nursing (other developer) |
| CQA33 | No successor / backup worker / correction handover requires explicit current rev acknowledgement and independent alarm response. | Pass in code | C12 handover (this team) |
| CQA34 | NDIS 24h/5-business-day vs SIRS P1/P2 scheme/date policy; manager assessment and receipt. | Not assessed | C13 incidents (other developer) |
| CQA35 | Authorised family/representative consent revocation denies future access. | Not assessed | C14 portal (other developer) |
| CQA36 | Delayed A HTTP/304/image after switch B cannot render old participant data. | Pass | C17 security (this team) |
| CQA37 | No clinical notes in ordinary jobs, invoice, push, generic logs or AI provider traces. | Partial | C12, C17 (this team) |
| CQA38 | Display errors/truncation, paginate large datasets and reconcile totals. | Pass | C12, C17 (this team) |
| CQA39 | Lost network and event retry exact one receipt; stale version conflict and recover pending. | Pass for handover flows | C12 (this team); other API endpoints: C16 (other developer) |
| CQA40 | Synthetic intake→care plan→visit→signed notes→review→claim draft→simulated receipt→audit. | Not assessed | All chapters; needs C04 claims and C07 ledger (other developer) |
| CQA41 | Signed target web/mobile/app API exact version, CI + backup/restore and rollback proof. | Not assessed | Release (team) |
| CQA42 | Useful-screen p95 and actual cloud billed reads/cost, finance and qualified clinical provider acceptance. | Not assessed | Release (team) |

"Not assessed" means the condition belongs to a chapter this team is not building, or to the release team. Where tests already exist they are listed for reference.

## Evidence

### CQA30: Not assessed

**Expected:** RN/EN/worker/admin role and participant-specific competence control actual clinical writes.

**Notes:** The tests below already exist in CarePlus and are listed for reference only; the chapter owner confirms whether they meet the condition. Finding for the chapter owner: in CarePlus only a provider administrator can create, activate or stop a medication plan, so plan authority follows the admin role, not a clinical role.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | HQA13 role and verified capability govern clinical notes; drafts are never auto-signed | passed (12.6 ms) |
| CarePlus | activation checks consent, assigned competence, prescriber timing and PRN completeness | passed (8.0 ms) |
| CarePlus | staff cannot activate plans; active orders cannot be overwritten or duplicated | passed (2.1 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA31: Not assessed

**Expected:** Refused/missed med fact recorded; no AI dosing/auto-sign; current appropriate plan.

**Notes:** The tests below already exist in CarePlus and are listed for reference only; the chapter owner confirms whether they meet the condition.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | duplicate scheduled entries are blocked but a later attempt after a refusal is explicit and signed | passed (2.6 ms) |
| CarePlus | actual errors and omissions remain recordable against stopped or expired instructions | passed (0.8 ms) |
| CarePlus | HQA08 medication is linked by reference only; no dose order through a note | passed (16.5 ms) |
| CarePlus | signed administration facts cannot be edited; corrections are appended and attributed | passed (5.6 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA32: Not assessed

**Expected:** Clinical deterioration uses approved escalation immediately; responsible person and receipt.

**Notes:** The tests below already exist in CarePlus and are listed for reference only; the chapter owner confirms whether they meet the condition.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | HQA05 urgent concern escalates at once, links an incident, and flags a missing receipt | passed (26.5 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA33: Pass in code

**Expected:** No successor / backup worker / correction handover requires explicit current rev acknowledgement and independent alarm response.

**Notes:** Proven: no substitute gives one escalation and no acceptance; a critical correction or plan revision makes an old acceptance stale so the current revision must be accepted again; an ineligible worker cannot accept; the missed-handover monitor still raises unsigned handovers after an outage of more than 72 hours. For the live alarm to run on its own, the CarePlus scheduler job for the handover scan must exist; it is still to be created in the CarePlus cloud console.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | HQA04 missing handover or no substitute: factual finish, unresolved, one escalation, no acceptance | passed (28.3 ms) |
| CarePlus | HQA06 critical correction or plan revision invalidates stale acceptance; original kept | passed (45.2 ms) |
| CarePlus | HQA03 ineligible incoming worker cannot receive or accept; manager exception raised | passed (41.8 ms) |
| CarePlus | Pilot QA: a shared visit needs a signed handover from every rostered worker | passed (26.2 ms) |
| CarePlus | Pilot QA: after an outage of more than 72 hours, older unsigned handovers are still raised | passed (28.4 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA34: Not assessed

**Expected:** NDIS 24h/5-business-day vs SIRS P1/P2 scheme/date policy; manager assessment and receipt.

**Notes:** The tests below already exist in CarePlus and are listed for reference only; the chapter owner confirms whether they meet the condition. No test was found for the aged care SIRS Priority 1 / Priority 2 timeframes or the 5-business-day NDIS notice.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | Each non-restrictive reportable category has a 24-hour notification target | passed (0.7 ms) |
| CarePlus | Restrictive practice with harm or another reportable category uses the urgent target | passed (0.3 ms) |
| CarePlus | Unassessed and not-reportable incidents do not claim statutory notification deadlines | passed (0.1 ms) |
| CarePlus | Staff can record escalation but cannot claim manager assessments or external notification | passed (0.2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA35: Not assessed

**Expected:** Authorised family/representative consent revocation denies future access.

**Notes:** The tests below already exist in CarePlus and are listed for reference only; the chapter owner confirms whether they meet the condition. Finding for the chapter owner: a representative (nominee) account is allowed in while its CarePlus membership is active. Its access is not tied to the participant still being active or to the consent record, so revoking consent does not by itself stop access; an administrator has to turn off the membership, which takes effect on the next request.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | Representative decisions require checked authority and cannot become implicit generic consent | passed (0.9 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA36: Pass

**Expected:** Delayed A HTTP/304/image after switch B cannot render old participant data.

**Notes:** Proven in CarePlus (request epoch) and in the app (304 copies, session data cache and NDIS answers are tied to the session; a late reply is dropped). The sign-out test checks that every clearing step runs, including decoded pictures, NDIS answers and 304 copies.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | A delayed response cannot populate the workspace after an account change | passed (0.3 ms) |
| Mobile | a reply that arrives after an account switch is not kept | passed (1 ms) |
| Mobile | another account, business or role never sees the old data | passed (2 ms) |
| Mobile | sign out forgets everything without asking screens to reload | passed (1 ms) |
| Mobile | a reply that arrives after an account switch is not kept or shown | passed (5 ms) |
| Mobile | a cached scheduling answer is used only in the session that asked | passed (21 ms) |
| Mobile | the sign out path runs every step | passed (1 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA37: Partial

**Expected:** No clinical notes in ordinary jobs, invoice, push, generic logs or AI provider traces.

**Notes:** Proven: lock-screen text is generic; tasks, audit titles and previews carry no clinical details; ordinary trade jobs never get a handover; the CarePlus assistant context omits participant details; Trade sends no ordinary job or directory updates to CarePlus and its handover proxy never returns CarePlus bodies. Not covered by a test: invoices and general server logs. Handover and progress notes are kept only in CarePlus and are not stored in Trade, but no automated test checks invoices or logs.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| Mobile | lock-screen text is generic for every type | passed (1 ms) |
| CarePlus | HQA12 generic tasks, audit titles and Operations previews carry no clinical details | passed (12.0 ms) |
| CarePlus | Trade care handover channel: signed, exact staff and visit mapping, scoped view | passed (61.7 ms) |
| CarePlus | Workspace context keeps provider facts and omits contact and participant details | passed (17.9 ms) |
| Trade | Trade actions and ordinary directory updates are paused | passed (0.1 ms) |
| Trade | NDIS visit status references allow cancellation and missed visits without personal details | passed (0.1 ms) |
| Trade | CarePlus refusals keep their status; failures never expose the body | passed (1.4 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA38: Pass

**Expected:** Display errors/truncation, paginate large datasets and reconcile totals.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | A provider with over 1000 visits loads every page exactly once without another tenant | passed (37.0 ms) |
| CarePlus | Record pages are byte bounded as well as count bounded, and always advance | passed (3.9 ms) |
| CarePlus | Pagination manifest, resource access and malformed cursors are enforced | passed (8.1 ms) |
| CarePlus | HQA14 supervisor queue: queried, no-receiver and coverage figures reconcile to receipts | passed (104.2 ms) |
| Trade | a large business list keeps every record that needs action and says it is not complete | passed (12.7 ms) |
| Trade | a failed attention read marks the list incomplete instead of breaking it | passed (0.5 ms) |
| Mobile | a cut list says how many are shown of how many | passed (2 ms) |
| Mobile | a list that could not be fully read says records may be missing | passed (2 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA39: Pass for handover flows

**Expected:** Lost network and event retry exact one receipt; stale version conflict and recover pending.

**Notes:** Proven for handovers and progress notes: retries give one receipt, a replay saves once, a stale acceptance must be renewed, and the app recognises a replayed save. The wider API (C16) is the other developer's.

| Suite | Fixture (test name) | Actual |
|---|---|---|
| CarePlus | HQA07 concurrent reassignment and retried accepts give one responsibility and idempotent receipts | passed (26.2 ms) |
| CarePlus | HQA10 + HQA11 late progress note keeps event and recording time apart; a replay saves once | passed (10.4 ms) |
| CarePlus | HQA06 critical correction or plan revision invalidates stale acceptance; original kept | passed (45.2 ms) |
| Mobile | a replayed save is recognised when CarePlus already holds the same draft | passed (2 ms) |
| Mobile | new action IDs are in the form CarePlus accepts | passed (7 ms) |
| Mobile | an expired token is refreshed once and the request sent again | passed (1 ms) |

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA40: Not assessed

**Expected:** Synthetic intake→care plan→visit→signed notes→review→claim draft→simulated receipt→audit.

**Notes:** The claim draft and simulated receipt steps do not exist yet, so the end-to-end run cannot be done.

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA41: Not assessed

**Expected:** Signed target web/mobile/app API exact version, CI + backup/restore and rollback proof.

**Notes:** Release proof is a team step: signed store builds, a green CI run on the exact commit, a backup and restore drill, and a rollback drill. As of 29 December 2026 the GitHub Actions runs were failing for account billing reasons, so CI evidence cannot be produced until that is fixed.

Reviewer: ____________________  Date: __________  Accepted / Not accepted

### CQA42: Not assessed

**Expected:** Useful-screen p95 and actual cloud billed reads/cost, finance and qualified clinical provider acceptance.

**Notes:** Needs measurement on the exact deployment and dataset, and sign-off by finance and a qualified clinical provider.

Reviewer: ____________________  Date: __________  Accepted / Not accepted

## How to run again

- CarePlus: `npm test`
- Trade: `npm run test:care-handover`, `npx tsx --test scripts/test-careplus-outbound-policy.ts`, `npm run test:careplus-outbox-list`
- Mobile: `flutter test test/security_verification_test.dart test/security_hardening_test.dart test/security_access_test.dart test/conditional_get_test.dart test/session_data_cache_test.dart test/ndis_session_cache_test.dart test/care_handover_test.dart test/careplus_records_list_test.dart`
