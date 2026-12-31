# Trade Mobile App: Customer Contacts and SMS Integration

This document describes how the Trade mobile app should use the customer and Custom Messages APIs for phone-only contacts, SMS consent, and suppression. The backend owns tenant scoping, consent checks, recipient filtering, SMS credits, and TextBee credentials.

## Authentication and API base

Use the normal Trade API base URL for the selected environment. Send the signed-in Trade user's Firebase ID token on every request:

```http
Authorization: Bearer <firebase-id-token>
Content-Type: application/json
```

Do not send a `businessId` to choose the tenant. Trade derives it from the authenticated user's claims. Do not call Firestore or TextBee directly from the mobile app, and never include TextBee keys or webhook secrets in the app.

## Customer list

### `GET /api/customers?limit=50&cursor=<cursor>`

Use this paginated endpoint for the customer directory. `limit` must be an integer from 1 to 100; use the returned `nextCursor` to load the next page.

Example response:

```json
{
  "ok": true,
  "customers": [
    {
      "uid": "customer-document-id",
      "contactOnly": true,
      "fullName": "Alex Customer",
      "email": "",
      "phone": "0412345678",
      "mobile": "412345678",
      "landline": "",
      "phoneType": "mobile",
      "smsConsent": "unknown",
      "smsConsentDate": null,
      "smsSuppressed": false,
      "company": "",
      "createdAt": 1790000000000,
      "updatedAt": 1790000000000
    }
  ],
  "nextCursor": null
}
```

`phoneType` is `mobile`, `landline`, `unverified`, or `null`. `smsConsent` is `unknown`, `granted`, or `denied`. `smsSuppressed` is the contact's saved suppression flag; the Custom Messages API also checks systemwide STOP suppressions that are not exposed in this customer-list response.

### Add a customer contact: `POST /api/customers`

Email and phone are optional individually, but at least one is required. For a phone-only contact, send `sendInvite: false` (or omit it). This saves a contact without making a Firebase customer login and sends no email or SMS.

```json
{
  "fullName": "Alex Customer",
  "email": "",
  "phone": "0412345678",
  "sendInvite": false
}
```

When the owner explicitly asks Trade to invite a customer who has an email, send `sendInvite: true`. That may create/link the portal account and send its invitation email. Do not enable this automatically for imported contacts.

Success returns `{ "ok": true, "customer": { ... }, "inviteSent": false }`. A duplicate returns HTTP `409` with `code: "DUPLICATE"`, `matchedOn`, and the existing customer. Other common responses are `400` for invalid contact details, `401`/`403` for auth or role, `429` for rate limiting, and `500` for server failure.

### Edit a saved contact: `PATCH /api/customers/{uid}`

```json
{
  "fullName": "Alex Customer",
  "email": "",
  "phone": "0412345678",
  "company": "Example Co",
  "notes": "Call after 3 pm",
  "address": null
}
```

The response is `{ "ok": true, "customer": { ... } }`. The customer login email is locked for portal accounts. Do not try to change the login email with this endpoint.

### Remove saved contacts: `DELETE /api/customers`

Owner-only. Send saved customer UIDs, not Custom Messages recipient IDs:

```json
{ "ids": ["customer-document-id"] }
```

The response contains `deleted` and `failed` arrays. Deleting a portal customer revokes that login; historical requests, jobs, quotations, and invoices keep their recorded details.

## Record SMS consent

### `PATCH /api/customers/{uid}/sms`

Owner-only. The mobile app should show the consent status in the customer edit screen and require evidence when changing a customer to `granted`.

```json
{
  "status": "granted",
  "evidence": "Customer agreed by phone on 12 January 2027"
}
```

Allowed statuses: `unknown`, `granted`, and `denied`. When granting consent, `consentDate` must be a real calendar date in `YYYY-MM-DD` format and `evidence` must be at least 10 characters. The endpoint returns `{ "ok": true }`.

Use `unknown` as the default for imported and newly created contacts. Never infer consent from an invoice, an existing phone number, or the fact that a customer has a portal account. A `STOP` reply is stored as a systemwide suppression; changing this endpoint to `granted` does not clear that STOP suppression.

## Custom Messages

### Read recipients, exclusions, balance, and send setting: `GET /api/business/custom-messages`

Owner-only. The API returns only eligible Australian mobile numbers in `customers`. It deduplicates normalized phone numbers and excludes contacts without recorded consent, contacts marked denied/suppressed, invalid/non-mobile numbers, and systemwide STOP suppressions.

```json
{
  "ok": true,
  "customers": [
    { "id": "recipient-key", "fullName": "Alex Customer", "phone": "0412345678" }
  ],
  "excludedContacts": [
    { "id": "customer-document-id", "fullName": "Jamie Customer", "reason": "Consent not recorded" }
  ],
  "balance": {
    "limit": 100,
    "used": 10,
    "remaining": 90,
    "isUnlimited": false,
    "isLow": false,
    "smsPackageId": null,
    "smsPackageName": null
  },
  "bulkSendingEnabled": false
}
```

Use the `id` values from this response for Custom Messages. They are recipient-selection keys and are not necessarily customer UIDs. Show the recipient count from `customers`; that list is already deduplicated and filtered by the server.

### Send: `POST /api/business/custom-messages`

Send either to all eligible recipients or to selected recipient IDs returned by the GET above:

```json
{
  "message": "Your appointment is confirmed.",
  "recipients": ["recipient-key"]
}
```

For all eligible recipients:

```json
{
  "message": "Your appointment is confirmed.",
  "recipients": "all"
}
```

Success returns `{ "ok": true, "sentCount": 1, "requestedCount": 1 }`. `sentCount` means accepted by the SMS gateway; it does not confirm handset delivery. If `bulkSendingEnabled` is `false`, POST returns HTTP `503` and sends nothing. The app must not bypass this by sending directly to TextBee.

## Import behavior

CSV import remains in Trade **Settings → Data export & import → Customers**. Importing creates or matches contacts but sends no email, SMS, welcome message, or activation link. Mobile should display the resulting contacts through `GET /api/customers` and should not create portal accounts for phone-only contacts.

If a mobile CSV-import screen is assigned later, use the existing `/api/business/data-import` preview/job/chunk flow rather than calling `POST /api/customers` once per CSV row. The preview action is `POST` with `{ "dataset": "customers", "action": "preview", "rows": [...] }`; process each 100-row chunk with `{ "dataset": "customers", "action": "import-chunk", "jobId": "...", "offset": 0 }`; poll progress with `GET /api/business/data-import?jobId=...`. Keep the returned `new`, `existing`, and `review` outcomes visible so no source row disappears silently.

## Server configuration (not mobile configuration)

The mobile binary needs none of these secrets. On the Trade server, `CUSTOM_MESSAGE_BULK_ENABLED=false` blocks campaigns; set it to `true` only when the business is ready to send to eligible customers. TextBee API credentials and the webhook signing secret stay server-side. There is no test-recipient setting in this integration.
