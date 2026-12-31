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

// A refusal must come from the rules deciding "no", never from the rules
// failing to evaluate: hitting the 1,000-expression limit or reading a field
// that isn't there could just as well refuse a request that should pass.
const EVALUATION_ERROR = /maximum of \d+ expressions|is undefined on object|Null value error/;

async function expect(name, promise) {
  try {
    const result = await promise;
    const reason = typeof result?.message === "string" ? result.message : "";
    if (EVALUATION_ERROR.test(reason)) {
      throw new Error(`refused by an evaluation error, not by the rules: ${reason.replace(/\s+/g, " ").slice(0, 600)}`);
    }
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

// Reusing a local emulator must not turn create tests into updates.
await testEnv.clearFirestore();

/** Seed with rules disabled: this is fixture data, not a behaviour under test. */
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();

  // The rules match each owner and staff session against its user record, and a
  // platform admin against an active super_admins record.
  for (const [uid, claims] of [["owner-a", ownerA], ["owner-b", ownerB], ["staff-a", staffA]]) {
    await setDoc(doc(db, "users", uid), { role: claims.role, businessId: claims.businessId });
  }
  await setDoc(doc(db, "super_admins", "root"), { isActive: true });
  await setDoc(doc(db, "super_admins", "suspension-platform-admin"), { isActive: true });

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

  // Owner-scoped work (ownerUid): with a businessId, and an older one without.
  await setDoc(doc(db, "jobs", "owner-job-a"), { ownerUid: "owner-a", businessId: BUSINESS_A });
  await setDoc(doc(db, "jobs", "owner-job-legacy"), { ownerUid: "owner-a" });
  await setDoc(doc(db, "bookingRequests", "booking-request-a"), { ownerUid: "owner-a" });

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

console.log("\ntenant isolation — owner A cannot list, create, change or delete tenant B's records");
const TENANT_B_RECORDS = [
  ["jobs", "job-b"],
  ["invoices", "invoice-b"],
  ["items", "item-b"],
  ["quotations", "quote-b"],
  ["requests", "request-b"],
];
const tenantBSnapshot = async () => {
  const rows = {};
  await testEnv.withSecurityRulesDisabled(async (context) => {
    for (const [name, id] of TENANT_B_RECORDS) {
      rows[`${name}/${id}`] = (await getDoc(doc(context.firestore(), name, id))).data();
      rows[`${name}/${id}-from-a`] = (await getDoc(doc(context.firestore(), name, `${id}-from-a`))).data() ?? null;
    }
  });
  return JSON.stringify(rows);
};
const tenantBBefore = await tenantBSnapshot();
for (const [name, id] of TENANT_B_RECORDS) {
  await expect(`owner A cannot list tenant B's ${name}`,
    assertFails(getDocs(query(collection(asOwnerA, name), where("businessId", "==", BUSINESS_B)))));
  await expect(`owner A cannot update ${name}/${id}`, assertFails(updateDoc(doc(asOwnerA, name, id), { note: "changed by A" })));
  await expect(`owner A cannot delete ${name}/${id}`, assertFails(deleteDoc(doc(asOwnerA, name, id))));
  await expect(`owner A cannot create a ${name} record in tenant B`,
    assertFails(setDoc(doc(asOwnerA, name, `${id}-from-a`), { businessId: BUSINESS_B })));
}
const tenantBAfter = await tenantBSnapshot();
await expect("tenant B's records are unchanged afterwards",
  tenantBAfter === tenantBBefore ? Promise.resolve() : Promise.reject(new Error("a tenant B record changed")));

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
await expect(
  "super admin still writes a super-admin-only collection",
  assertSucceeds(setDoc(doc(asSuperAdmin, "platform_settings", "stripe"), { secretRef: "y" })),
);
await expect(
  "super admin client cannot change another account's role",
  assertFails(updateDoc(doc(asSuperAdmin, "users", "owner-a"), { role: "staff" })),
);
await expect(
  "super admin client cannot create a user record",
  assertFails(setDoc(doc(asSuperAdmin, "users", "new-account"), { role: "owner", businessId: BUSINESS_A })),
);

console.log("\nowner-scoped jobs and booking requests (ownerUid)");
await expect("owner reads own owner-scoped job", assertSucceeds(getDoc(doc(asOwnerA, "jobs", "owner-job-a"))));
await expect("owner reads own older job without a businessId", assertSucceeds(getDoc(doc(asOwnerA, "jobs", "owner-job-legacy"))));
await expect("owner lists own jobs by ownerUid", assertSucceeds(getDocs(query(collection(asOwnerA, "jobs"), where("ownerUid", "==", "owner-a")))));
await expect("owner lists own booking requests by ownerUid", assertSucceeds(getDocs(query(collection(asOwnerA, "bookingRequests"), where("ownerUid", "==", "owner-a")))));
await expect("other owner cannot read an owner-scoped job", assertFails(getDoc(doc(asOwnerB, "jobs", "owner-job-legacy"))));
await expect("other owner cannot list jobs by another ownerUid", assertFails(getDocs(query(collection(asOwnerB, "jobs"), where("ownerUid", "==", "owner-a")))));
await expect("other owner cannot list booking requests by another ownerUid", assertFails(getDocs(query(collection(asOwnerB, "bookingRequests"), where("ownerUid", "==", "owner-a")))));
await expect("staff cannot list jobs by the owner's ownerUid", assertFails(getDocs(query(collection(asStaffA, "jobs"), where("ownerUid", "==", "owner-a")))));
await expect("customer cannot read an owner-scoped job", assertFails(getDoc(doc(asCustomerA, "jobs", "owner-job-a"))));

console.log("\nprivilege escalation via own user document");
// These start from an account that has no user record yet.
await testEnv.withSecurityRulesDisabled(async (context) => {
  await deleteDoc(doc(context.firestore(), "users", "staff-a"));
});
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

await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "users", "staff-a"), { role: staffA.role, businessId: staffA.businessId });
});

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
for (const collection of ["account_activations", "security_rate_limits", "payment_checkout_sessions", "payment_receipts", "ai_voice_submissions", "ai_did_mappings"]) {
  await expect("client cannot alter " + collection, assertFails(setDoc(doc(asSuperAdmin, collection, "forged"), { businessId: BUSINESS_A })));
}

console.log("\nSales Agent and Super Agent link data is server-only (Admin SDK)");
for (const [name, db] of [["owner", asOwnerA], ["other owner", asOwnerB], ["super admin", asSuperAdmin], ["anonymous", anonymous]]) {
  for (const path of [`ai_usage_accounts/${BUSINESS_A}`, `ai_usage_accounts/${BUSINESS_A}/events/usage-1`, `ai_usage_accounts/${BUSINESS_A}/sessions/session-1`, `ai_usage_accounts/${BUSINESS_A}/allowance_history/change-1`, `ai_usage_accounts/${BUSINESS_A}/package_history/change-1`, `ai_usage_accounts/${BUSINESS_A}/periods/period-1`]) {
    await expect(`${name} cannot read usage ledger ${path}`, assertFails(getDoc(doc(db, path))));
    await expect(`${name} cannot alter usage ledger ${path}`, assertFails(setDoc(doc(db, path), { allowanceMinutes: 999999, serviceMs: 0 })));
  }
}
for (const collection of ["internal_trade_sales_leads", "internal_sales_suppression", "internal_sales_outbound_leases", "ai_agent_link_actions", "ai_agent_link_outbox"]) {
  await expect("super admin client cannot read " + collection, assertFails(getDoc(doc(asSuperAdmin, collection, "any"))));
  await expect("super admin client cannot write " + collection, assertFails(setDoc(doc(asSuperAdmin, collection, "forged"), { businessId: BUSINESS_A })));
  await expect("owner cannot read " + collection, assertFails(getDoc(doc(asOwnerA, collection, "any"))));
}
console.log("\nCare funding catalogue versions and rows are server-only (Admin SDK)");
for (const [name, db] of [["owner", asOwnerA], ["super admin", asSuperAdmin], ["anonymous", anonymous]]) {
  for (const path of ["care_catalogue_versions/ndis-0123456789abcdef", "care_catalogue_versions/ndis-0123456789abcdef/rows/current-support-items-2"]) {
    await expect(`${name} cannot read ${path}`, assertFails(getDoc(doc(db, path))));
    await expect(`${name} cannot write ${path}`, assertFails(setDoc(doc(db, path), { status: "PUBLISHED", prices: { NSW: 1 } })));
  }
}
await expect("owner cannot link their business to a Sales lead",assertFails(updateDoc(doc(asOwnerA, "businesses", BUSINESS_A), { salesLeadRef: "a".repeat(64) })));
await expect("owner cannot mark Sales events as sent", assertFails(updateDoc(doc(asOwnerA, "businesses", BUSINESS_A), { "salesEvents.paid": { status: "sent" } })));

console.log("\nbusiness-mailbox and Sophie engine data is server-only (Admin SDK)");
const EMAIL_FIXTURES = [
  ["email_connections", "conn-a"],
  ["email_connection_credentials", "conn-a"],
  ["email_outbox", "outbox-a"],
  ["email_events", "event-a"],
  ["email_oauth_states", "state-a"],
  ["email_messages", "message-a"],
  ["email_sync_state", "sync-a"],
  // Sophie's engine: event queue and audit log.
  ["ai_agent_events", "email.received:message-a"],
  ["ai_agent_actions", "action-a"],
  ["ai_email_settings", BUSINESS_A],
  ["ai_email_private_senders", "sender-key-a"],
  ["ai_email_blocked_senders", "sender-key-b"],
  ["ai_email_triage", "triage-a"],
  ["ai_email_examples", "decision-a"],
  ["ai_email_decisions", "decision-a"],
  ["ai_email_summaries", "business-a_2026-11-26"],
  ["ai_email_rules", "rule-a"],
  ["ai_email_kinds", "business-a_council_letters"],
  ["ai_email_reply_threads", "thread-a"],
  ["ai_email_reply_optouts", "sender-a"],
  ["ai_email_style_samples", "business-a"],
  ["ai_complaint_cases", "case-a"],
  ["ai_staff_questions", "question-a"],
  ["ai_reply_templates", "template-a"],
  ["ai_reply_samples", "business-a_promotion"],
  ["email_bill_items", "bill-a"],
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

console.log("\naccount suspension — current profiles override stale tokens");
const accountCases = [
  ["owner", "users", ownerA, "invoices", "invoice-a"],
  ["staff", "users", staffA, "requests", "suspension-staff-request"],
  ["customer", "customers", {}, "requests", "suspension-customer-request"],
  ["platform admin", "users", superAdmin, "platform_settings", "stripe"],
  ["call centre", "users", { role: "call_center" }, "conversations", "active-room"],
];
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, "requests", "suspension-staff-request"), {
    businessId: BUSINESS_A, assignedTo: { uid: "suspension-staff" },
  });
  await setDoc(doc(db, "requests", "suspension-customer-request"), {
    businessId: BUSINESS_A, customerId: "suspension-customer",
  });
});
for (const [role, collection, claims, targetCollection, targetId] of accountCases) {
  const uid = `suspension-${role.replaceAll(" ", "-")}`;
  const db = testEnv.authenticatedContext(uid, claims).firestore();
  const activeProfile = {
    role: claims.role ?? "customer", status: "active", isActive: true,
    ...(claims.businessId ? { businessId: claims.businessId } : {}),
    ...(collection === "customers" ? { registeredBusinessId: BUSINESS_A } : {}),
  };
  for (const state of [
    { status: "suspended" }, { status: "disabled" }, { status: "inactive" },
    { suspended: true }, { disabled: true }, { isActive: false },
    { activationRequired: true }, { mustChangePassword: true },
    { emailVerificationRequired: true },
  ]) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), collection, uid), { ...activeProfile, ...state });
    });
    await expect(`${role} denied with ${JSON.stringify(state)} and unchanged token`,
      assertFails(getDoc(doc(db, targetCollection, targetId))));
    if (collection === "users") {
      await expect(`${role} cannot update FCM while blocked ${JSON.stringify(state)}`,
        assertFails(updateDoc(doc(db, "users", uid), { fcmToken: "blocked" })));
    }
  }
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), collection, uid), activeProfile);
  });
  await expect(`${role} access restored with same token after reactivation`,
    assertSucceeds(getDoc(doc(db, targetCollection, targetId))));
  if (collection === "users") {
    await expect(`${role} can update FCM after reactivation`,
      assertSucceeds(updateDoc(doc(db, "users", uid), { fcmToken: "active" })));
  }
}

console.log("\ntenant suspension — claims, profile links and resource ownership");
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, "users", "profile-only-owner"), { role: "owner", businessId: BUSINESS_A });
  await setDoc(doc(db, "customers", "linked-customer"), { registeredBusinessId: BUSINESS_A });
  await setDoc(doc(db, "requests", "linked-customer-request"), { businessId: BUSINESS_B, customerId: "linked-customer" });
  await setDoc(doc(db, "requests", "customer-a-request"), { businessId: BUSINESS_A, customerId: "customer-a" });
});
const profileOnlyOwner = testEnv.authenticatedContext("profile-only-owner", {}).firestore();
const linkedCustomer = testEnv.authenticatedContext("linked-customer", {}).firestore();
for (const state of [{ status: "suspended", isActive: true }, { status: "active", isActive: false }]) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "businesses", BUSINESS_A), state);
  });
  for (const [name, db, collection, id] of [
    ["owner with stale claims", asOwnerA, "invoices", "invoice-a"],
    ["staff with stale claims", asStaffA, "invoices", "invoice-a"],
    ["owner linked only by profile", profileOnlyOwner, "invoices", "invoice-a"],
    ["customer linked by registeredBusinessId", linkedCustomer, "requests", "linked-customer-request"],
    ["customer owning a suspended tenant record", asCustomerA, "requests", "customer-a-request"],
  ]) {
    await expect(`${name} denied for tenant ${JSON.stringify(state)}`, assertFails(getDoc(doc(db, collection, id))));
  }
  await expect("suspended tenant owner cannot mark notification read",
    assertFails(updateDoc(doc(asOwnerA, "business_notifications", "bnotif-a"), { read: true })));
  await expect("suspended tenant owner cannot file leave request",
    assertFails(setDoc(doc(asOwnerA, "leaveRequests", "blocked-leave"), {
      businessId: BUSINESS_A, requesterUid: "owner-a", status: "pending",
    })));
  await expect("owner can still read own profile for access-status UI",
    assertSucceeds(getDoc(doc(profileOnlyOwner, "users", "profile-only-owner"))));
  await expect("unaffected tenant stays accessible", assertSucceeds(getDoc(doc(asOwnerB, "invoices", "invoice-b"))));
  await expect("active platform admin can inspect suspended business", assertSucceeds(getDoc(doc(asSuperAdmin, "businesses", BUSINESS_A))));
}
await testEnv.withSecurityRulesDisabled(async (context) => {
  await updateDoc(doc(context.firestore(), "businesses", BUSINESS_A), { status: "active", isActive: true });
});
await expect("tenant access restored without token refresh", assertSucceeds(getDoc(doc(asOwnerA, "invoices", "invoice-a"))));
const pendingClaim = testEnv.authenticatedContext("pending-claim", { role: "pending_owner", businessId: BUSINESS_A }).firestore();
await expect("pending-owner token denied even without a profile", assertFails(getDoc(doc(pendingClaim, "businesses", BUSINESS_A))));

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
