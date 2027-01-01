import { listBusinessCustomers } from "@/lib/customer/server";
import type { CustomerProfile } from "@/lib/customer/types";
import { listInspectionRequests } from "@/lib/inspection/server";
import { buildCustomerContacts, type CustomerContact } from "@/lib/sms/custom-message-contacts";
import { getBusinessProfile } from "@/lib/onboarding/server";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { getBusinessSmsBalance } from "@/lib/sms-packages/server";
import { isSmsQueueEnabled, sendBulkSms, toE164 } from "@/lib/sms/textbee";
import { getSuppressedSmsPhones } from "@/lib/sms/opt-out";
import { SMS_LIMITS, SMS_VOICE_HEADER } from "@/lib/ai/owner-call/owner-sms";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const MAX_MESSAGE_LENGTH = 480;

/** Prefer a saved mobile field, then fall back to the primary phone if it is an AU mobile. */
function smsPhoneForCustomer(customer: Pick<CustomerProfile, "phone" | "mobile">): string {
  const candidates = [customer.mobile, customer.phone]
    .map((phone) => phone?.trim() ?? "")
    .filter(Boolean);
  return candidates.find((phone) => {
    const normalized = toE164(phone);
    return normalized !== null && /^\+614\d{8}$/.test(normalized);
  }) ?? candidates[0] ?? "";
}

function customMessageBulkEnabled(): boolean {
  return process.env.CUSTOM_MESSAGE_BULK_ENABLED === "true";
}

/** Prefixes the SMS with the business name so recipients know who sent it. */
function withBusinessName(message: string, businessName: string | null): {
  text: string;
  businessName: string | null;
} {
  const name = businessName?.trim() || null;
  if (!name) return { text: message, businessName: null };

  const alreadyPrefixed = message
    .toLowerCase()
    .startsWith(`${name.toLowerCase()}:`);
  if (alreadyPrefixed) return { text: message, businessName: name };

  return { text: `${name}: ${message}`, businessName: name };
}

/**
 * Customers with a usable phone number: the same people as the Customers page (inspection requests plus the
 * customers saved on that page). A failed customers read keeps the request list working.
 */
async function loadCustomerContacts(businessId: string): Promise<{ eligible: CustomerContact[]; excluded: Array<{ id: string; fullName: string; reason: string }> }> {
  const [requests, savedCustomers] = await Promise.all([
    listInspectionRequests(businessId),
    listBusinessCustomers(businessId).catch((error) => {
      console.error("[custom-messages] saved customers could not be read:", error);
      return [] as CustomerProfile[];
    }),
  ]);
  const requestPhones = requests.map((request) => request.customer.phone);
  const savedPhones = savedCustomers.flatMap((customer) => [customer.phone, customer.mobile ?? ""]);
  const globallySuppressed = await getSuppressedSmsPhones([...requestPhones, ...savedPhones]);
  const eligibleSaved = savedCustomers.filter((customer) =>
    customer.smsConsent === "granted" && !customer.smsSuppressed,
  );
  const allowedPhones = new Set(eligibleSaved
    .map((customer) => toE164(smsPhoneForCustomer(customer)))
    .filter((phone): phone is string => phone !== null && !globallySuppressed.has(phone)));
  const blocked = new Set(savedCustomers
    .filter((customer) => customer.smsConsent !== "granted" || customer.smsSuppressed)
    .map((customer) => toE164(smsPhoneForCustomer(customer)))
    .filter((phone): phone is string => Boolean(phone)));
  const eligible = buildCustomerContacts(requests.map((request) => request.customer), eligibleSaved.map((customer) => ({
    fullName: customer.fullName,
    email: customer.email,
    phone: smsPhoneForCustomer(customer),
  })), (phone) => {
    const normalized = toE164(phone);
    return Boolean(normalized && /^\+614\d{8}$/.test(normalized) && allowedPhones.has(normalized) && !blocked.has(normalized));
  });
  const excluded = savedCustomers.flatMap((customer) => {
    const smsPhone = smsPhoneForCustomer(customer);
    if (!smsPhone) return [];
    const normalized = toE164(smsPhone);
    let reason: string | null = null;
    if (customer.smsSuppressed || customer.smsConsent === "denied" || (normalized && globallySuppressed.has(normalized))) {
      reason = "Opted out";
    } else if (customer.smsConsent !== "granted") {
      reason = "Consent not recorded";
    } else if (!normalized || !/^\+614\d{8}$/.test(normalized)) {
      reason = "A valid Australian mobile number is required";
    } else if (blocked.has(normalized)) {
      reason = "This number is also saved on a contact without consent";
    }
    return reason ? [{ id: customer.uid, fullName: customer.fullName, reason }] : [];
  });
  return { eligible, excluded };
}

/** Business owner — customers reachable by SMS + current credit balance. */
export async function GET(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  const [contacts, balance] = await Promise.all([
    loadCustomerContacts(auth.businessId),
    getBusinessSmsBalance(auth.businessId),
  ]);

  return NextResponse.json({
    ok: true,
    customers: contacts.eligible,
    excludedContacts: contacts.excluded,
    balance,
    bulkSendingEnabled: customMessageBulkEnabled(),
  });
}

/** Business owner — send a custom SMS to selected customers (or all). */
export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  const payload = (body ?? {}) as {
    message?: unknown;
    recipients?: unknown;
    phones?: unknown;
  };

  const message =
    typeof payload.message === "string" ? payload.message.trim() : "";
  if (!message) {
    return NextResponse.json(
      { ok: false, error: "Write a message to send." },
      { status: 400 },
    );
  }

  const profile = await getBusinessProfile(auth.businessId);
  const { text: outboundMessage, businessName } = withBusinessName(
    message,
    profile?.businessName ?? null,
  );

  if (outboundMessage.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      {
        ok: false,
        error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters including business name).`,
      },
      { status: 400 },
    );
  }

  const contacts = (await loadCustomerContacts(auth.businessId)).eligible;

  let selected: CustomerContact[];
  if (payload.recipients === "all") {
    selected = contacts;
  } else if (Array.isArray(payload.recipients)) {
    const ids = new Set(
      payload.recipients.filter((id): id is string => typeof id === "string"),
    );
    selected = contacts.filter((contact) => ids.has(contact.id));
  } else if (Array.isArray(payload.phones)) {
    const normalized = new Set(
      payload.phones
        .filter((phone): phone is string => typeof phone === "string")
        .map((phone) => toE164(phone.trim()))
        .filter((phone): phone is string => !!phone),
    );
    selected = contacts.filter((contact) => {
      const e164 = toE164(contact.phone);
      return e164 ? normalized.has(e164) : false;
    });
  } else {
    return NextResponse.json(
      { ok: false, error: 'Choose "all" or select customers to message.' },
      { status: 400 },
    );
  }

  if (selected.length === 0) {
    return NextResponse.json(
      { ok: false, error: "No customers with a valid phone number selected." },
      { status: 400 },
    );
  }

  if (!customMessageBulkEnabled()) {
    return NextResponse.json({
      ok: false,
      error: "SMS campaigns are disabled until bulk sending is enabled by the business owner.",
    }, { status: 503 });
  }

  // Sends asked for through Sophie (browser or MCP) have their own hourly limit: one send can reach every customer.
  if (
    request.headers.get(SMS_VOICE_HEADER) === "1" &&
    !(await consumeRateLimits([
      { key: `owner-voice:sms-send:${auth.uid}`, limit: SMS_LIMITS.voiceSendsPerHour, windowMs: 3_600_000 },
    ]))
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: `Your assistant can send at most ${SMS_LIMITS.voiceSendsPerHour} messages an hour. Use the Send SMS button on the Custom messages page.`,
      },
      { status: 429 },
    );
  }

  const sentCount = await sendBulkSms(
    selected.map((contact) => contact.phone),
    outboundMessage,
    auth.businessId,
    {
      senderName: businessName,
      source: "custom_message",
    },
  );

  if (sentCount === 0) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Could not send messages. Check your SMS balance and try again.",
      },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    sentCount,
    requestedCount: selected.length,
    // True when `sentCount` counts messages waiting in the SMS queue.
    queued: isSmsQueueEnabled(),
  });
}
