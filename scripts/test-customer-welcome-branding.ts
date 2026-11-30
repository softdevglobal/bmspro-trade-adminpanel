import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node 24 runtime supports hooks; repository uses Node 20 typings.
import { registerHooks } from "node:module";

const state = { emails: [] as any[], sms: [] as any[], profiles: new Map<string, any>(), tenant: "spark", emailOk: true, base: "https://booking.example.test", nextUid: 0 };
(globalThis as typeof globalThis & { __welcomeTest: typeof state }).__welcomeTest = state;
const mocks: Record<string, string> = {
  "server-only": "",
  "@/lib/firebase/admin": `const s=globalThis.__welcomeTest; exports.adminAuth={async getUserByEmail(){throw Object.assign(Error(),{code:'auth/user-not-found'});},async createUser(){return {uid:'customer-'+ ++s.nextUid}}}; exports.adminDb={collection(name){return {doc(id){return {async get(){const data=name==='businesses'?(id==='spark'?{businessName:'Safe Spark Electrical',bookingSlug:'safe-spark',logoUrl:'https://safe-spark.example.test/logo.png'}:id==='other'?{businessName:'Other Trade',bookingSlug:'other-trade'}:{bookingSlug:'unnamed'}):s.profiles.get(id);return {exists:!!data,data:()=>data};},async create(value){s.profiles.set(id,value)},async set(value,options){s.profiles.set(id,options?.merge?{...s.profiles.get(id),...value}:value)}}}}}};`,
  "@/lib/auth/account-access": "exports.verifyAccountIdToken=async()=>{}",
  "@/lib/auth/activation": "exports.inaccessibleInitialPassword=()=> 'test-unused'; exports.issueActivationLink=async()=> 'https://booking.example.test/activate?token=fake'",
  "@/lib/audit/server": "exports.logAuditEvent=async()=>{}",
  "@/lib/customer/scoped-auth": "exports.buildCustomerAuthEmail=async(slug,email)=>slug+'+'+email;exports.isScopedCustomerAuthEmail=()=>false",
  "@/lib/onboarding/services/display": "exports.toMillis=()=>0",
  "firebase-admin/firestore": "exports.FieldValue={serverTimestamp:()=>0}",
  "@/lib/email/zeptomail": "exports.sendEmail=async(input)=>{const s=globalThis.__welcomeTest;s.emails.push(input);return s.emailOk}",
  "@/lib/sms/textbee": "exports.sendSms=async(input)=>{globalThis.__welcomeTest.sms.push(input);return true}",
  "@/lib/email/templates/_shared/platform-logo": "exports.platformBrandLogoSrc=()=>null",
  "@/lib/email/templates/_shared/urls": "exports.appBaseUrl=()=>globalThis.__welcomeTest.base",
};
const suite = new URL("../", import.meta.url);
const hooks = registerHooks({ resolve(specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown) {
  if (specifier in mocks) return { url: "data:text/javascript," + encodeURIComponent(mocks[specifier]), format: "commonjs", shortCircuit: true };
  if (specifier === "@/lib/email/templates") return next(new URL("lib/email/templates/customer-welcome.ts", suite).href, context);
  if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2) + ".ts", suite).href, context);
  if (specifier.startsWith("../lib/") && !specifier.endsWith(".ts")) return next(specifier + ".ts", context);
  return next(specifier, context);
}});

test("enquiry provisioning uses the correct business name, logo and activation instructions", async () => {
  const { ensureCustomerAccount } = await import("../lib/customer/server");
  const inquiry = { email: "customer@example.test", fullName: "Test Customer", phone: "0412345678", context: "onboarding" as const, preserveExistingProfile: true };
  await ensureCustomerAccount({ ...inquiry, businessId: "spark" });
  const email = state.emails.at(-1);
  const sms = state.sms.at(-1);
  assert.equal(email.fromName, "Safe Spark Electrical");
  assert.equal(email.subject, "Your Safe Spark Electrical customer account");
  assert.match(email.htmlBody, /Welcome to Safe Spark Electrical/);
  assert.match(email.htmlBody, /safe-spark\.example\.test\/logo\.png/);
  assert.match(email.htmlBody, /activate\?token=fake/);
  assert.doesNotMatch(email.htmlBody, /BMS Pro Trade|powered by/i);
  assert.equal(sms.businessId, "spark");
  assert.match(sms.message, /Safe Spark Electrical.*activate it and set your password/);
  assert.doesNotMatch(sms.message, /https?:|example\.test|BMS Pro/i);
  assert.equal(state.profiles.get("customer-1").registeredBookingSlug, "safe-spark");

  await ensureCustomerAccount({ ...inquiry, businessId: "other" });
  assert.match(state.sms.at(-1).message, /Other Trade/);
  assert.doesNotMatch(state.emails.at(-1).htmlBody, /Safe Spark/);
  state.emailOk = false;
  const count = state.sms.length;
  await ensureCustomerAccount({ ...inquiry, businessId: "spark" });
  assert.equal(state.sms.length, count, "do not prompt customers to check for a failed activation email");
});

test("existing-account copy links to the tenant account only, never bare /booknow", async () => {
  const { sendCustomerWelcomeEmail } = await import("../lib/email/templates/customer-welcome");
  state.emailOk = true;
  const input = { email: "customer@example.test", phone: "0412345678", businessName: "Safe Spark Electrical", context: "onboarding" as const };
  await sendCustomerWelcomeEmail({ ...input, bookingSlug: "safe-spark" });
  assert.match(state.sms.at(-1).message, /booking\.example\.test\/booknow\/safe-spark\/account$/);
  await sendCustomerWelcomeEmail({ ...input, businessName: null });
  assert.doesNotMatch(state.sms.at(-1).message, /https?:|BMS Pro/i);
  assert.doesNotMatch(state.emails.at(-1).htmlBody, /\/booknow|BMS Pro|Safe Spark/i);
});

test("platform branding is unchanged in other email templates", async () => {
  const { renderEmail } = await import("../lib/email/layout");
  assert.match(renderEmail({ title: "Other email", body: "Body", businessName: "Example" }), /Example · powered by BMS Pro Trade/);
});

import { after } from "node:test";
after(() => hooks.deregister());


test("a new service request receipt uses the business identity, not the platform", async () => {
  const { sendInspectionCustomerNotificationEmail } = await import("../lib/email/templates/inspection-customer-notification");
  await sendInspectionCustomerNotificationEmail({
    type: "request_created",
    customerEmail: "customer@example.test",
    businessName: "Safe Spark Electrical",
    bookingSlug: "safe-spark",
    title: "We received your request",
    body: "Your request is pending review.",
  });
  const email = state.emails.at(-1);
  assert.equal(email.fromName, "Safe Spark Electrical");
  assert.match(email.htmlBody, /Safe Spark Electrical/);
  assert.match(email.htmlBody, /View your request/);
  assert.doesNotMatch(email.htmlBody, /BMS Pro Trade|powered by|View site inspection/i);
});
