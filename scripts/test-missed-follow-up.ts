import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import {
  addDaysIso,
  careplusFollowUpFields,
  followUpDueProblem,
  followUpNoteProblem,
  followUpOutcomeProblem,
  followUpOwnerFromUser,
  formatFollowUpDate,
  isRealIsoDate,
  missedFollowUpLabel,
  missedFollowUpState,
  missedReasonProblem,
  parseMissedFollowUpPlan,
  sortFollowUpOwners,
  type MissedFollowUpPlan,
} from "@/lib/bookings/missed-follow-up";
import { careplusVisitStatus } from "@/lib/integrations/careplus/visit-status";

const TODAY = "2026-12-15";

function plan(overrides: Partial<MissedFollowUpPlan> = {}): MissedFollowUpPlan {
  return {
    owner: { uid: "owner-1", name: "Sam Owner", role: "owner" },
    due: "2026-12-18",
    setAt: 1765760000000,
    setBy: { uid: "admin-1", name: "Alex Admin" },
    doneAt: null,
    doneBy: null,
    outcome: null,
    ...overrides,
  };
}

describe("Missed visit: reason, follow-up owner and due date", () => {
  it("needs a reason of a few words, kept short", () => {
    assert.equal(missedReasonProblem(""), "Enter a missed-visit reason.");
    assert.equal(missedReasonProblem("  no "), "Enter a missed-visit reason.");
    assert.equal(missedReasonProblem("Customer not home"), null);
    assert.match(missedReasonProblem("x".repeat(501)) ?? "", /under 500/);
    assert.equal(followUpNoteProblem("x".repeat(500)), null);
    assert.match(followUpNoteProblem("x".repeat(501)) ?? "", /under 500/);
    assert.match(followUpOutcomeProblem("x".repeat(501)) ?? "", /under 500/);
  });

  it("needs a real due date from today to a year ahead", () => {
    assert.equal(followUpDueProblem("", TODAY), "Choose a follow-up due date.");
    assert.equal(followUpDueProblem("2026-02-30", TODAY), "Choose a real calendar date for the follow-up.");
    assert.equal(followUpDueProblem("15/12/2026", TODAY), "Choose a real calendar date for the follow-up.");
    assert.equal(followUpDueProblem("2026-12-14", TODAY), "The follow-up can't be due before today.");
    assert.equal(followUpDueProblem(TODAY, TODAY), null);
    assert.equal(followUpDueProblem(addDaysIso(TODAY, 365), TODAY), null);
    assert.equal(followUpDueProblem(addDaysIso(TODAY, 366), TODAY), "Choose a follow-up due date within a year.");
    assert.equal(addDaysIso("2026-12-31", 1), "2027-01-01");
    assert.equal(addDaysIso("2028-02-28", 1), "2028-02-29");
    assert.equal(isRealIsoDate("2027-02-29"), false);
  });

  it("only the business owner or an active admin can own a follow-up", () => {
    const business = "biz-1";
    assert.deepEqual(followUpOwnerFromUser(business, "owner-1", "owner-1", { fullName: "Sam Owner" }), {
      uid: "owner-1",
      role: "owner",
      name: "Sam Owner",
    });
    // The owner is the owner even when their profile isn't tagged.
    assert.equal(followUpOwnerFromUser(business, "owner-1", "owner-1", undefined)?.name, "Business owner");
    assert.deepEqual(
      followUpOwnerFromUser(business, "owner-1", "admin-1", { businessId: business, role: "admin", fullName: "Alex" }),
      { uid: "admin-1", role: "admin", name: "Alex" },
    );
    for (const data of [
      { businessId: business, role: "staff", fullName: "Wren" },
      { businessId: "other", role: "admin", fullName: "Elsewhere" },
      { businessId: business, role: "admin", status: "suspended" },
      { businessId: business, role: "admin", disabled: true },
      { businessId: business, role: "owner" },
    ]) {
      assert.equal(followUpOwnerFromUser(business, "owner-1", "someone", data), null, JSON.stringify(data));
    }
    assert.equal(followUpOwnerFromUser(business, null, "", { role: "admin", businessId: business }), null);
  });

  it("never uses an email address as the follow-up owner's name", () => {
    const owner = followUpOwnerFromUser("biz-1", null, "admin-2", {
      businessId: "biz-1",
      role: "admin",
      email: "admin@example.test",
    });
    assert.equal(owner?.name, "Admin");
  });

  it("lists the owner first, then admins by name, once each", () => {
    const sorted = sortFollowUpOwners([
      { uid: "a2", role: "admin", name: "Zoe" },
      { uid: "o1", role: "owner", name: "Sam" },
      { uid: "a1", role: "admin", name: "Alex" },
      { uid: "a1", role: "admin", name: "Alex" },
    ]);
    assert.deepEqual(sorted.map((row) => row.uid), ["o1", "a1", "a2"]);
  });
});

describe("Stored follow-up plan", () => {
  it("reads a saved plan, from Firestore timestamps or numbers", () => {
    const parsed = parseMissedFollowUpPlan({
      owner: { uid: "owner-1", name: "Sam Owner", role: "owner" },
      due: "2026-12-18",
      setAt: { toMillis: () => 1765760000000 },
      setBy: { uid: "admin-1", name: "Alex Admin" },
      doneAt: null,
      doneBy: null,
      outcome: null,
    });
    assert.deepEqual(parsed, plan());
    const done = parseMissedFollowUpPlan({
      ...plan(),
      doneAt: 1765900000000,
      doneBy: { uid: "owner-1", name: "Sam Owner" },
      outcome: "  Rebooked for Friday ",
    });
    assert.equal(done?.outcome, "Rebooked for Friday");
    assert.equal(done?.doneBy?.uid, "owner-1");
  });

  it("treats anything malformed as no plan, and drops done details on an open plan", () => {
    assert.equal(parseMissedFollowUpPlan(null), null);
    assert.equal(parseMissedFollowUpPlan([]), null);
    assert.equal(parseMissedFollowUpPlan({ ...plan(), due: "soon" }), null);
    assert.equal(parseMissedFollowUpPlan({ ...plan(), owner: { uid: "w1", role: "staff", name: "Wren" } }), null);
    assert.equal(parseMissedFollowUpPlan({ ...plan(), owner: { role: "owner" } }), null);
    const open = parseMissedFollowUpPlan({ ...plan(), outcome: "stale", doneBy: { uid: "x" } });
    assert.equal(open?.outcome, null);
    assert.equal(open?.doneBy, null);
    assert.equal(parseMissedFollowUpPlan({ ...plan(), owner: { uid: "a1", role: "admin" } })?.owner.name, "Admin");
  });

  it("maps onto the booking; older missed visits have no plan", () => {
    const withPlan = mapBookingDoc("job-1", {
      status: "missed",
      missedReason: "Customer not home",
      missedFollowUp: "Call to rebook",
      missedFollowUpPlan: plan(),
    });
    assert.equal(withPlan.missedFollowUpPlan?.owner.name, "Sam Owner");
    assert.equal(withPlan.missedFollowUp, "Call to rebook");
    const older = mapBookingDoc("job-2", { status: "missed", missedReason: "Rain" });
    assert.equal(older.missedFollowUpPlan, null);
    assert.equal(mapBookingDoc("job-3", { status: "scheduled" }).missedFollowUpPlan, null);
  });

  it("shows open, due today, overdue, done or not set", () => {
    assert.equal(missedFollowUpState(null, TODAY), "none");
    assert.equal(missedFollowUpLabel(null, TODAY), "Follow-up not set");
    assert.equal(missedFollowUpState(plan(), TODAY), "open");
    assert.equal(missedFollowUpLabel(plan(), TODAY), "Follow-up due 18 Dec");
    assert.equal(missedFollowUpLabel(plan({ due: TODAY }), TODAY), "Follow-up due today");
    assert.equal(missedFollowUpState(plan({ due: "2026-12-12" }), TODAY), "overdue");
    assert.equal(missedFollowUpLabel(plan({ due: "2026-12-12" }), TODAY), "Overdue · due 12 Dec");
    assert.equal(missedFollowUpLabel(plan({ due: "2026-12-12", doneAt: 1 }), TODAY), "Follow-up done");
    assert.equal(formatFollowUpDate("2027-01-04", TODAY), "4 Jan 2027");
  });
});

describe("CarePlus receives the follow-up with the missed visit", () => {
  const sydneyDay = (ms: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(ms));

  it("sends names and dates only", () => {
    const fields = careplusFollowUpFields(plan(), " Call to rebook ", sydneyDay);
    assert.deepEqual(fields, {
      missedFollowUpOwner: "Sam Owner",
      missedFollowUpDue: "2026-12-18",
      missedFollowUpNote: "Call to rebook",
      missedFollowUpStatus: "open",
      missedFollowUpOutcome: "",
      missedFollowUpDoneDate: "",
    });
    assert.ok(!JSON.stringify(fields).includes("owner-1"), "no account ids");
    assert.ok(!JSON.stringify(fields).includes("@"), "no emails");
  });

  it("marks it done with the business-local date and outcome", () => {
    // 15 Dec 23:30 UTC is 16 Dec in Sydney.
    const doneAt = Date.UTC(2026, 11, 15, 23, 30);
    const fields = careplusFollowUpFields(plan({ doneAt, outcome: "Rebooked" }), null, sydneyDay);
    assert.equal(fields.missedFollowUpStatus, "done");
    assert.equal(fields.missedFollowUpDoneDate, "2026-12-16");
    assert.equal(fields.missedFollowUpOutcome, "Rebooked");
    assert.equal(careplusFollowUpFields(null, null, sydneyDay).missedFollowUpStatus, "");
  });

  it("keeps a missed visit missed when its follow-up changes", () => {
    assert.equal(careplusVisitStatus("activity.missed"), "missed");
    assert.equal(careplusVisitStatus("activity.amended", "missed"), "missed");
    assert.equal(careplusVisitStatus("activity.amended", "scheduled"), "scheduled");
    assert.equal(careplusVisitStatus("activity.amended"), "scheduled");
    assert.equal(careplusVisitStatus("activity.cancelled", "missed"), "cancelled");
    assert.equal(careplusVisitStatus("activity.scheduled"), "scheduled");
    assert.equal(careplusVisitStatus("activity.completed"), "completed");
  });
});
