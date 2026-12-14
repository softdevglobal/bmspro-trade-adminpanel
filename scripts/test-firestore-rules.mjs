/**
 * Firestore security rules tests.
 *
 * Run with `npm run test:rules`, which starts the Firestore emulator, loads
 * firestore.rules into it, and executes this file.
 *
 * The cases here are the tenant-isolation guarantees the rules exist to provide,
 * written so a regression fails loudly:
 *
 *   - one tenant cannot read another tenant's documents
 *   - customers cannot reach business-owner data
 *   - staff cannot reach super-admin-only collections
 *   - nobody can escalate their own role by writing their user document
 *   - a token's email is not an identity claim
 */
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import { collection, doc, getDoc, getDocs, query, where, setDoc, deleteDoc, updateDoc, serverTimestamp } from "firebase/firestore";

const PROJECT_ID = "demo-bms-security-test";

const BUSINESS_A = "biz-a";
const BUSINESS_B = "biz-b";

const ownerA = { role: "owner", businessId: BUSINESS_A };
const ownerB = { role: "owner", businessId: BUSINESS_B };
const staffA = { role: "staff", businessId: BUSINESS_A };
const superAdmin = { role: "super_admin", superAdmin: true };
const customer = {};

let passed = 0;
let failed = 0;
const failures = [];

async function expect(name, promise) {
  try {
    await promise;
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${error.message?.split("\n")[0]}`);
  }
}

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: {
    rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    host: "127.0.0.1",
    port: 8080,
  },
});

/** Seed with rules disabled: this is fixture data, not a behaviour under test. */
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();

  await setDoc(doc(db, "businesses", BUSINESS_A), {
    ownerUid: "owner-a",
    isActive: true,
    status: "active",
  });
  await setDoc(doc(db, "businesses", BUSINESS_B), {
    ownerUid: "owner-b",
    isActive: true,
    status: "active",
  });

  for (const [businessId, suffix] of [
    [BUSINESS_A, "a"],
    [BUSINESS_B, "b"],
  ]) {
    await setDoc(doc(db, "jobs", `job-${suffix}`), {
      businessId,
      customerId: `customer-${suffix}`,
      customer: { email: "shared@example.com" },
    });
    await setDoc(doc(db, "invoices", `invoice-${suffix}`), { businessId });
    await setDoc(doc(db, "items", `item-${suffix}`), { businessId });
    await setDoc(doc(db, "quotations", `quote-${suffix}`), { businessId });
    await setDoc(doc(db, "requests", `request-${suffix}`), {
      businessId,
      customerId: `customer-${suffix}`,
      customer: { email: "shared@example.com" },
    });
    await setDoc(doc(db, "customer_notifications", `notif-${suffix}`), {
      businessId,
      customerId: `customer-${suffix}`,
      customerEmail: "shared@example.com",
      read: false,
    });
    await setDoc(doc(db, "business_notifications", `bnotif-${suffix}`), {
      businessId,
      read: false,
    });
  }

  // A collection with no explicit rule: reachable only through the super-admin
  // catch-all at the bottom of firestore.rules.
  await setDoc(doc(db, "platform_settings", "stripe"), { secretRef: "x" });
});

const asOwnerA = testEnv.authenticatedContext("owner-a", ownerA).firestore();
const asOwnerB = testEnv.authenticatedContext("owner-b", ownerB).firestore();
const asStaffA = testEnv.authenticatedContext("staff-a", staffA).firestore();
const asSuperAdmin = testEnv.authenticatedContext("root", superAdmin).firestore();
const asCustomerA = testEnv.authenticatedContext("customer-a", customer).firestore();
const anonymous = testEnv.unauthenticatedContext().firestore();

console.log("\ntenant isolation — owner A cannot reach tenant B");
for (const [collection, id] of [
  ["jobs", "job-b"],
  ["invoices", "invoice-b"],
  ["items", "item-b"],
  ["quotations", "quote-b"],
  ["requests", "request-b"],
  ["business_notifications", "bnotif-b"],
]) {
  await expect(
    `owner A denied ${collection}/${id}`,
    assertFails(getDoc(doc(asOwnerA, collection, id))),
  );
}

console.log("\ntenant isolation — owner A reaches its own tenant");
for (const [collection, id] of [
  ["jobs", "job-a"],
  ["invoices", "invoice-a"],
  ["items", "item-a"],
  ["quotations", "quote-a"],
  ["requests", "request-a"],
  ["businesses", BUSINESS_A],
]) {
  await expect(
    `owner A allowed ${collection}/${id}`,
    assertSucceeds(getDoc(doc(asOwnerA, collection, id))),
  );
}
await expect(
  "owner A denied tenant B business document",
  assertFails(getDoc(doc(asOwnerA, "businesses", BUSINESS_B))),
);

console.log("\ntoken email is not an identity claim");
// Both tenants' jobs carry customer.email "shared@example.com". An owner whose
// own login uses that address must still be confined to their own tenant.
const asOwnerBWithCustomerEmail = testEnv
  .authenticatedContext("owner-b", { ...ownerB, email: "shared@example.com" })
  .firestore();
await expect(
  "matching token email does not grant another tenant's job",
  assertFails(getDoc(doc(asOwnerBWithCustomerEmail, "jobs", "job-a"))),
);
await expect(
  "matching token email does not grant another tenant's request",
  assertFails(getDoc(doc(asOwnerBWithCustomerEmail, "requests", "request-a"))),
);
await expect(
  "matching token email does not grant a customer notification",
  assertFails(
    getDoc(doc(asOwnerBWithCustomerEmail, "customer_notifications", "notif-a")),
  ),
);

console.log("\ncustomers cannot reach business-owner data");
for (const [collection, id] of [
  ["invoices", "invoice-a"],
  ["items", "item-a"],
  ["quotations", "quote-a"],
  ["business_notifications", "bnotif-a"],
  ["businesses", BUSINESS_A],
]) {
  await expect(
    `customer denied ${collection}/${id}`,
    assertFails(getDoc(doc(asCustomerA, collection, id))),
  );
}
await expect(
  "customer reads own notification",
  assertSucceeds(getDoc(doc(asCustomerA, "customer_notifications", "notif-a"))),
);
await expect(
  "customer denied another customer's notification",
  assertFails(getDoc(doc(asCustomerA, "customer_notifications", "notif-b"))),
);
await expect(
  "customer reads own job",
  assertSucceeds(getDoc(doc(asCustomerA, "jobs", "job-a"))),
);
await expect(
  "customer denied another customer's job",
  assertFails(getDoc(doc(asCustomerA, "jobs", "job-b"))),
);

console.log("\nstaff boundaries");
await expect(
  "staff reads own tenant's job",
  assertSucceeds(getDoc(doc(asStaffA, "jobs", "job-a"))),
);
await expect(
  "staff denied other tenant's job",
  assertFails(getDoc(doc(asStaffA, "jobs", "job-b"))),
);
await expect(
  "staff denied super-admin-only collection",
  assertFails(getDoc(doc(asStaffA, "platform_settings", "stripe"))),
);
await expect(
  "owner denied super-admin-only collection",
  assertFails(getDoc(doc(asOwnerA, "platform_settings", "stripe"))),
);
await expect(
  "super admin reads super-admin-only collection",
  assertSucceeds(getDoc(doc(asSuperAdmin, "platform_settings", "stripe"))),
);

console.log("\nprivilege escalation via own user document");
await expect(
  "cannot self-create a user document carrying a role",
  assertFails(
    setDoc(doc(asStaffA, "users", "staff-a"), {
      role: "owner",
      businessId: BUSINESS_B,
    }),
  ),
);
await expect(
  "cannot self-create a user document carrying a businessId",
  assertFails(
    setDoc(doc(asStaffA, "users", "staff-a"), { businessId: BUSINESS_B }),
  ),
);
await expect(
  "can register own FCM token",
  assertSucceeds(
    setDoc(doc(asStaffA, "users", "staff-a"), {
      fcmToken: "token",
      fcmTokenUpdatedAt: 1,
      platform: "ios",
    }),
  ),
);
await expect(
  "cannot add a role to an existing user document",
  assertFails(updateDoc(doc(asStaffA, "users", "staff-a"), { role: "owner" })),
);
await expect(
  "cannot read another user's document",
  assertFails(getDoc(doc(asStaffA, "users", "owner-b"))),
);

console.log("\nusers edit their own profile details only");
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, "users", "profile-staff"), { role: "staff", businessId: BUSINESS_A, name: "Old" });
  await setDoc(doc(db, "users", "profile-owner"), { role: "owner", businessId: BUSINESS_A, name: "Owner" });
});
const asProfileStaff = testEnv.authenticatedContext("profile-staff", staffA).firestore();
const asProfileOwner = testEnv.authenticatedContext("profile-owner", ownerA).firestore();
await expect(
  "staff can change their own name and phone (as the app saves them)",
  assertSucceeds(
    setDoc(doc(asProfileStaff, "users", "profile-staff"), {
      displayName: "Nimal",
      name: "Nimal",
      phone: "0412345678",
      contactPhone: "0412345678",
      updatedAt: serverTimestamp(),
    }, { merge: true }),
  ),
);
await expect(
  "staff cannot set an empty name",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-staff"), { name: "" })),
);
await expect(
  "staff cannot change role alongside their name",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-staff"), { name: "Nimal", role: "owner" })),
);
await expect(
  "staff cannot move themselves to another business",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-staff"), { businessId: BUSINESS_B })),
);
await expect(
  "staff cannot set owner-only fields",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-staff"), { abn: "12345678901" })),
);
await expect(
  "updatedAt must be the server time",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-staff"), { name: "Nimal", updatedAt: 1 })),
);
await expect(
  "users cannot edit someone else's profile",
  assertFails(updateDoc(doc(asProfileStaff, "users", "profile-owner"), { name: "Hacked" })),
);
await expect(
  "owners can change ABN, address and logo",
  assertSucceeds(
    setDoc(doc(asProfileOwner, "users", "profile-owner"), {
      name: "Owner Two",
      abn: "12345678901",
      address: "1 Test Street",
      locationText: "1 Test Street",
      logoUrl: "https://firebasestorage.googleapis.com/v0/b/x/o/logo.png",
      updatedAt: serverTimestamp(),
    }, { merge: true }),
  ),
);
await expect(
  "owners cannot set a non-https logo",
  assertFails(updateDoc(doc(asProfileOwner, "users", "profile-owner"), { logoUrl: "javascript:alert(1)" })),
);

console.log("\nleave requests stay inside the requester's tenant");
await expect(
  "staff files leave in own tenant",
  assertSucceeds(
    setDoc(doc(asStaffA, "leaveRequests", "leave-ok"), {
      requesterUid: "staff-a",
      businessId: BUSINESS_A,
      status: "pending",
    }),
  ),
);
await expect(
  "staff cannot file leave into another tenant",
  assertFails(
    setDoc(doc(asStaffA, "leaveRequests", "leave-cross"), {
      requesterUid: "staff-a",
      businessId: BUSINESS_B,
      status: "pending",
    }),
  ),
);
await expect(
  "staff cannot file leave on someone else's behalf",
  assertFails(
    setDoc(doc(asStaffA, "leaveRequests", "leave-spoof"), {
      requesterUid: "staff-b",
      businessId: BUSINESS_A,
      status: "pending",
    }),
  ),
);
await expect(
  "staff cannot self-approve leave",
  assertFails(
    setDoc(doc(asStaffA, "leaveRequests", "leave-approved"), {
      requesterUid: "staff-a",
      businessId: BUSINESS_A,
      status: "approved",
    }),
  ),
);

console.log("\nwrites remain server-side only");
await expect(
  "owner cannot write a job",
  assertFails(setDoc(doc(asOwnerA, "jobs", "job-a"), { businessId: BUSINESS_A })),
);
await expect(
  "owner cannot write an invoice",
  assertFails(
    setDoc(doc(asOwnerA, "invoices", "invoice-a"), { businessId: BUSINESS_A }),
  ),
);
await expect(
  "owner cannot delete a job",
  assertFails(deleteDoc(doc(asOwnerA, "jobs", "job-a"))),
);
await expect(
  "owner cannot modify its own business document",
  assertFails(
    updateDoc(doc(asOwnerA, "businesses", BUSINESS_A), { isActive: false }),
  ),
);

console.log("\nanonymous access");
for (const [collection, id] of [
  ["jobs", "job-a"],
  ["invoices", "invoice-a"],
  ["businesses", BUSINESS_A],
  ["customer_notifications", "notif-a"],
  ["platform_settings", "stripe"],
]) {
  await expect(
    `anonymous denied ${collection}/${id}`,
    assertFails(getDoc(doc(anonymous, collection, id))),
  );
}
await expect(
  "anonymous reads the public plan catalogue",
  assertSucceeds(getDoc(doc(anonymous, "subscription_plans", "plan-1"))),
);


console.log("\nparticipant onboarding stays behind the business-scoped API");
await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "participant_onboarding", BUSINESS_A, "records", "participant-a"), {
    participantName: "Participant A", status: "draft", updatedAt: "2026-10-07T00:00:00.000Z",
  });
});
for (const [name, db] of [
  ["owner", asOwnerA], ["other tenant owner", asOwnerB], ["staff", asStaffA],
  ["super admin", asSuperAdmin], ["customer", asCustomerA], ["anonymous", anonymous],
]) {
  await expect(name + " cannot directly read participant onboarding",
    assertFails(getDoc(doc(db, "participant_onboarding", BUSINESS_A, "records", "participant-a"))));
  await expect(name + " cannot directly write participant onboarding",
    assertFails(setDoc(doc(db, "participant_onboarding", BUSINESS_A, "records", "participant-a"), { participantName: "Changed" })));
}

console.log("\nactivation and attendance integrity");
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, "users", "pending-owner"), { role: "owner", businessId: BUSINESS_A, activationRequired: true });
  await setDoc(doc(db, "customers", "pending-customer"), { activationRequired: true });
  await setDoc(doc(db, "jobs", "pending-customer-job"), { businessId: BUSINESS_A, customerId: "pending-customer" });
  await setDoc(doc(db, "staff_check_ins", "check-in-a"), { staffId: "staff-a", businessId: BUSINESS_A, ownerUid: "owner-a", checkInTime: new Date() });
  await setDoc(doc(db, "users", "inactive-agent"), { role: "call_center", isActive: false, status: "inactive" });
  await setDoc(doc(db, "conversations", "active-room"), { userId: "owner-a" });
});
const pendingOwnerDb = testEnv.authenticatedContext("pending-owner", ownerA).firestore();
await expect("pending owner cannot read tenant data even with owner claims", assertFails(getDoc(doc(pendingOwnerDb, "businesses", BUSINESS_A))));
await expect("pending owner cannot clear activation state", assertFails(updateDoc(doc(pendingOwnerDb, "users", "pending-owner"), { activationRequired: false })));
const pendingCustomerDb = testEnv.authenticatedContext("pending-customer", {}).firestore();
await expect("pending customer cannot read own booking", assertFails(getDoc(doc(pendingCustomerDb, "jobs", "pending-customer-job"))));
await expect("staff cannot move attendance to another tenant", assertFails(updateDoc(doc(asStaffA, "staff_check_ins", "check-in-a"), { businessId: BUSINESS_B })));
await expect("staff cannot forge attendance timestamps or owner", assertFails(updateDoc(doc(asStaffA, "staff_check_ins", "check-in-a"), { checkInTime: new Date(0), ownerUid: "owner-b" })));
await expect("staff cannot create unsupported attendance records", assertFails(setDoc(doc(asStaffA, "staff_check_ins", "forged"), { staffId: "staff-a", businessId: BUSINESS_A, unexpected: true })));
const inactiveAgentDb = testEnv.authenticatedContext("inactive-agent", { role: "call_center" }).firestore();
await expect("inactive agent cannot read conversations with stale role claim", assertFails(getDoc(doc(inactiveAgentDb, "conversations", "active-room"))));
for (const collection of ["account_activations", "security_rate_limits", "payment_checkout_sessions", "payment_receipts"]) {
  await expect("client cannot alter " + collection, assertFails(setDoc(doc(asSuperAdmin, collection, "forged"), { businessId: BUSINESS_A })));
}

console.log("\nbusiness-mailbox data is server-only (Admin SDK)");
const EMAIL_FIXTURES = [
  ["email_connections", "conn-a"],
  ["email_connection_credentials", "conn-a"],
  ["email_outbox", "outbox-a"],
  ["email_events", "event-a"],
  ["email_oauth_states", "state-a"],
  ["email_messages", "message-a"],
  ["email_sync_state", "sync-a"],
];
await testEnv.withSecurityRulesDisabled(async (context) => {
  for (const [collection, id] of EMAIL_FIXTURES) {
    await setDoc(doc(context.firestore(), collection, id), { businessId: BUSINESS_A });
  }
});
for (const [name, db] of [
  ["owner", asOwnerA], ["other tenant owner", asOwnerB], ["staff", asStaffA],
  ["super admin", asSuperAdmin], ["customer", asCustomerA], ["anonymous", anonymous],
]) {
  for (const [collection, id] of EMAIL_FIXTURES) {
    await expect(`${name} cannot read ${collection}`,
      assertFails(getDoc(doc(db, collection, id))));
    await expect(`${name} cannot write ${collection}`,
      assertFails(setDoc(doc(db, collection, id), { businessId: BUSINESS_A, status: "accepted" })));
  }
}

console.log("\nNDIS visit evidence revisions are server-only (Admin SDK)");
await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "ndis_visit_evidence", "job-a__r1"), { businessId: BUSINESS_A, jobId: "job-a", revision: 1, status: "approved" });
});
for (const [name, db] of [
  ["owner", asOwnerA], ["staff", asStaffA], ["super admin", asSuperAdmin], ["anonymous", anonymous],
]) {
  await expect(`${name} cannot read ndis_visit_evidence`,
    assertFails(getDoc(doc(db, "ndis_visit_evidence", "job-a__r1"))));
  await expect(`${name} cannot change or delete an evidence revision`,
    assertFails(setDoc(doc(db, "ndis_visit_evidence", "job-a__r1"), { businessId: BUSINESS_A, status: "draft" })));
}

console.log("\ncached sessions respect current account and business status");
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, "users", "owner-a"), { role: "owner", businessId: BUSINESS_A });
  await setDoc(doc(db, "users", "staff-a"), { role: "staff", businessId: BUSINESS_A });
  await setDoc(doc(db, "customers", "customer-a"), { registeredBusinessId: BUSINESS_A });
  await setDoc(doc(db, "jobs", "assigned-a"), {
    businessId: BUSINESS_A, assignedTo: { uid: "staff-a" }, customerId: "customer-a",
  });
  await setDoc(doc(db, "services", "service-a"), { businessId: BUSINESS_A });
});

const operationalRecords = [
  ["jobs", "job-a"], ["invoices", "invoice-a"], ["items", "item-a"],
  ["quotations", "quote-a"], ["requests", "request-a"],
  ["business_notifications", "bnotif-a"], ["services", "service-a"],
];
await expect("active owner can list tenant jobs", assertSucceeds(getDocs(query(collection(asOwnerA, "jobs"), where("businessId", "==", BUSINESS_A)))));
await expect("active staff can list permitted tenant jobs", assertSucceeds(getDocs(query(collection(asStaffA, "jobs"), where("businessId", "==", BUSINESS_A)))));
await expect("active customer can list own tenant jobs", assertSucceeds(getDocs(query(collection(asCustomerA, "jobs"), where("businessId", "==", BUSINESS_A), where("customerId", "==", "customer-a")))));
for (const state of [{ status: "suspended", isActive: true }, { status: "active", isActive: false }]) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "businesses", BUSINESS_A), state);
  });
  for (const [collection, id] of operationalRecords) {
    await expect(`cached owner blocked from ${collection} after business restriction`,
      assertFails(getDoc(doc(asOwnerA, collection, id))));
    await expect(`super admin can inspect restricted ${collection}`,
      assertSucceeds(getDoc(doc(asSuperAdmin, collection, id))));
  }
  await expect("cached staff blocked from assigned job", assertFails(getDoc(doc(asStaffA, "jobs", "assigned-a"))));
  await expect("cached staff cannot list tenant jobs", assertFails(getDocs(query(collection(asStaffA, "jobs"), where("businessId", "==", BUSINESS_A)))));
  await expect("cached customer blocked from own job", assertFails(getDoc(doc(asCustomerA, "jobs", "job-a"))));
  await expect("cached customer cannot mark a notification read", assertFails(updateDoc(doc(asCustomerA, "customer_notifications", "notif-a"), { read: true })));
  await expect("cached staff cannot submit leave", assertFails(setDoc(doc(asStaffA, "leaveRequests", "restricted-leave"), {
    businessId: BUSINESS_A, requesterUid: "staff-a", status: "pending",
  })));
  await expect("other active business retains access", assertSucceeds(getDoc(doc(asOwnerB, "jobs", "job-b"))));
}
await testEnv.withSecurityRulesDisabled(async (context) => {
  await updateDoc(doc(context.firestore(), "businesses", BUSINESS_A), { status: "active", isActive: true });
});
for (const patch of [
  { status: "suspended" }, { status: "inactive" }, { status: "disabled" },
  { disabled: true }, { suspended: true }, { isActive: false },
]) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "staff-a"), { role: "staff", businessId: BUSINESS_A, ...patch });
  });
  await expect("restricted staff denied despite cached role claim " + JSON.stringify(patch),
    assertFails(getDoc(doc(asStaffA, "jobs", "assigned-a"))));
}
await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "users", "staff-a"), { role: "staff", businessId: BUSINESS_A, isActive: true });
});
await expect("reactivated staff retains assignment access", assertSucceeds(getDoc(doc(asStaffA, "jobs", "assigned-a"))));
await expect("reactivated customer retains own job access", assertSucceeds(getDoc(doc(asCustomerA, "jobs", "job-a"))));
await expect("reactivated owner retains workspace access", assertSucceeds(getDoc(doc(asOwnerA, "businesses", BUSINESS_A))));

await testEnv.cleanup();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`\nFailing cases:\n  - ${failures.join("\n  - ")}\n`);
  process.exit(1);
}
console.log("");
