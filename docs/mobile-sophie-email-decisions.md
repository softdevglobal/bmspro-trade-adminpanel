# Mobile app: Sophie's "needs your decision" emails

For the mobile app developers. It covers the notifications, the screens, the API calls, and what the
Trade server still has to add.

**Status: specification.** The decision APIs and some of the notifications exist today. The parts
listed in section 8 are **not built**.

---

## 1. The goal and the gap

The owner should hear about every email Sophie needs a decision on, on their phone, and answer it there.

**Today most of these cards send no notification.**

| Card label | `urgency` | Examples | Push today |
|---|---|---|---|
| Urgent | `now` | Safety or urgent mail | At once |
| Today | `today` | Mail that should be answered today | At most one per 30 minutes; the rest go into one `email_waiting` summary push |
| When you can | `routine` | Job match alerts, LinkedIn notices | **None** |
| For your information | `info` | Account notices, order confirmations, statements | **None** |

A card's label comes only from `urgency`, not from its type. A complaint marked "Urgent" is `now`.

**Proposed behaviour** (needs the server change in 8.1):

| `urgency` | In the app | Phone notification |
|---|---|---|
| `now` | In the list, badge | One per card, at once |
| `today` | In the list, badge | As today (one per 30 minutes, then a summary) |
| `routine`, `info` | In the list, badge | One grouped "N emails are waiting for you", at most every 30 minutes |

A separate push for every promotion would bury the complaints. If the owner wants one anyway, see
open question 1.

---

## 2. Getting notifications to the phone

Notifications are sent with Firebase Cloud Messaging (FCM), to the **business owner only**.

1. Ask for notification permission after sign-in.
2. Save the device token on the signed-in user's own document, `users/{uid}`. Firestore rules allow
   only these fields: `fcmToken`, `fcmTokenUpdatedAt`, `platform`, `deviceInfo`.
3. Save it again whenever FCM issues a new token.
4. On sign-out, set `fcmToken` to `""`.
5. **Android:** create the notification channel `appointments` with high importance. Every Trade push
   names that channel today.

Each message has a `notification` block (title, body) and a `data` block. `data` also repeats `title`,
`body` and `message`. All values are strings. In the foreground, show an in-app banner and refresh the
list.

---

## 3. Notification types

`data.link` is a **web** path. Route on `data.type` and the id, not on `link`.

| `data.type` | Extra data | Sent when | Open in the app |
|---|---|---|---|
| `email_card` | `triageId` | A card needs the owner, or Sophie tells the owner under a rule | That decision card. If it is no longer waiting, "Done recently" |
| `email_waiting` | `count` | Summary of `today` cards not pushed separately | Decision list |
| `email_safety` | `triageId` | A safety email. Repeats every 15 minutes, up to 8 times, until answered | That card, styled as urgent |
| `email_reschedule` | `triageId` | A customer asks to move a visit | That card or "Done recently" |
| `email_invoice` | `invoiceId` | Sophie did something about an invoice from an email | That invoice |
| `complaint_overdue` | `caseId` | A complaint passed its reply-by time | That complaint |
| `complaint_follow_up` | `caseId` | A return visit is finished: ask if it is fixed | That complaint |
| `email_summary` | — | The evening summary | Summary screen |
| `email_digest` | `count` | New mail, when Sophie is **not** sorting for this business | Mail list |

`staff_question` goes to the **staff** app and is not part of this document.

Example `email_card` (made-up data):

```json
{
  "notification": { "title": "New email needs your decision", "body": "Sam Example: Technician very late" },
  "data": { "type": "email_card", "triageId": "<40 hex characters>", "link": "/dashboard/emails?tab=sophie" }
}
```

Urgent cards use the title "Urgent email needs you". The body is only the sender (40 characters) and
subject (80). **Never email text.**

---

## 4. Screens

1. **Decision list:** every waiting card, urgent first, with a badge showing the count.
2. **Decision card:** below.
3. **Done recently**, with Undo.
4. **Complaints:** open and finished.
5. **Daily summary.**
6. A **Pause** switch for Sophie, with a banner while paused.

The assistant's name can be changed per business, so don't hard-code "Sophie" in app text.

### The decision card

| Field from the API | Show |
|---|---|
| `manual` (text or null) | Heading "I need your help with this one" and this text; otherwise "New email · needs your decision" |
| `urgency` | Badge: Urgent, Today, When you can, For your information |
| `sender.name`, `sender.address` | "From: Name <address>" |
| `identity`, `customerName` | For example "Saved customer, verified · Name" |
| `subject`, `summary` | Subject and Sophie's summary. `summary` is null for private mail |
| `safetyReply` | Red box "Safety: …" |
| `knowledge` | `ready`: "I wrote an answer from your knowledge" and the sources. `none`: show `note` |
| `replyCommand` | `stop`: they replied STOP. `person`: they asked for a person |
| `flags` | Small red chips |
| `kindLabel`, `confidence` | "I think this is: Complaint (95% sure)" |
| `why`, `ruleNote` | "Why: …" and "Why I'm asking: …" |
| `askPrivate` | "This looks personal. Mark this sender as private?" |
| `suggestions[]` | Ticked checkboxes. Heading: "I would:" if `shadow`, "Your rule says:" if `fromRule`, else "I suggest:" |
| `freeTimes` | Tappable free times in the details form |
| `shadow` | Footer: "Practice mode: Sophie doesn't act on email yet. Your answer teaches her." |
| not `shadow` | Footer: "If nobody answers: it stays here and is in tonight's summary. Nothing is sent." |
| `neverReply` | Add: "Sophie never replies to this sender automatically." |

### Buttons

| Button | When | Sends |
|---|---|---|
| **Do this** ("That's right" if `shadow`) | Suggestions exist; disabled when none are ticked | `confirm` with the ticked actions |
| **Do something else** | Always, unless `askPrivate` | `other_actions` from the `actions` list |
| **Ignore this one** | Unless `askPrivate` | `ignore` |
| **This isn't a/an {type}** | Unless `askPrivate`. For `unknown` or no type, label it "Choose a type" | `change_kind` |
| **Yes, private** / **No, it's business** | `askPrivate` only | `mark_private`, or show the type picker |
| **Read the reply** | A suggestion has `action.kind` = `reply` | Reply preview |
| **Show customer history** | `customerName` is set | — |

---

## 5. API

Base URL: the Trade server. Header on every call: `Authorization: Bearer <Firebase ID token>` of the
**owner**. Other roles get 403.

### Read the cards

`GET /api/ai/email/cards`

```json
{
  "available": true, "enabled": true, "paused": false, "sophieBooks": false,
  "cards": [ { "triageId": "…", "urgency": "info", "sender": { "name": "…", "address": "…" }, "subject": "…",
               "kind": "system", "kindLabel": "Automatic notice", "confidence": 1,
               "suggestions": [ { "action": { "kind": "ignore" }, "label": "Ignore it" } ] } ],
  "kinds":   [ { "kind": "complaint", "label": "Complaint" } ],
  "actions": [ { "action": { "kind": "mark_read" }, "label": "Mark it as read" } ]
}
```

There is no single-card endpoint: after a notification tap, load this list and find `triageId`. Send
action objects back exactly as received.

If `available` is false, hide the feature. If `enabled` is false, tell the owner to switch on
"Sophie sorts new email" in Settings.

### Answer a card

`POST /api/ai/email/cards/{triageId}/decide`

```json
{ "choice": "confirm", "actions": [ { "kind": "ignore" } ] }
{ "choice": "confirm", "actions": [ … ], "details": { … }, "editedReply": { "template": "…", "body": "…" } }
{ "choice": "change_kind", "kind": "complaint" }
{ "choice": "other_actions", "actions": [ { "kind": "mark_read" } ] }
{ "choice": "ignore" }
{ "choice": "mark_private" }
```

Reply: `{ "ok": true, "confirmedKind", "actionsStatus", "sameInARow", "ruleOffer" }`.
`actionsStatus: "pending"` means "Saved. Sophie is doing it now."

**Details form.** If not `shadow` and the chosen actions include `save_customer`, `create_inspection`
or `create_job_request` (for `change_kind`, the new type's usual actions may), the owner must confirm
the details first. Start from `prefill`:

```json
{ "fullName": "…", "phone": "",
  "address": { "street": "", "suburb": "", "state": "", "postcode": "" },
  "preferredSlots": [ { "date": "YYYY-MM-DD", "timeRange": "morning" } ],
  "title": "…", "description": "" }
```

Name is required; phone is optional. A request also needs the work and a preferred day. The server
returns 400 with a message to show.

**Editing the reply.** `editedReply.body` (10 to 3,000 characters) is sent to the customer exactly as
written, so start from the full preview text.

### Read the reply first

`POST /api/ai/email/cards/{triageId}/reply-preview` with `{ "template": "<suggestion's action.template>" }`
returns `{ "subject", "body" }`.

### Errors

| Response | What the app does |
|---|---|
| 401 | Refresh the token and retry once |
| 403 | "Business owner access required" |
| 404 | The card is gone: remove it and reload |
| 409 "This email was already handled." | Answered on another device: remove it |
| 409 with `code: "rule_changed"` | Reload the list and show the card again |
| 409 (preview) | Show the `error` text |
| 400 | Show the `error` text and keep the form |

### The other screens

| Need | Call |
|---|---|
| Pause / resume | `GET` and `PATCH /api/ai/email/settings` with `{ "paused": true }` |
| Done recently | `GET /api/ai/email/activity` |
| Undo | `POST /api/ai/email/actions/{triageId}.{actionKind}/undo`. Confirm first for `create_inspection` and `create_job_request`: the customer may be emailed |
| Daily summary | `GET /api/ai/email/summary` |
| Open complaints / finished | `GET /api/ai/email/complaints` / `?closed=1` |
| Resolve, close, seen, still not fixed | `PATCH /api/ai/email/complaints/{caseId}` `{ "action": "resolve" \| "close" \| "acknowledge" \| "reopen", "note"? }` |
| Ask if it's fixed (**sends an email**) | `POST /api/ai/email/complaints/{caseId}/follow-up` |
| Return visit | `GET` and `POST /api/ai/email/complaints/{caseId}/return-visit` (`preview`, `offer`, `book`, `link`) |

### Other things that wait for the owner

These are not cards and **send no notification today**. Show them above the decision list.

| Item | Read | Answer | Show before the owner agrees |
|---|---|---|---|
| "Sophie learnt something": an offered rule | `GET /api/ai/email/rules` → `offers` | `PATCH /api/ai/email/rules/{ruleId}` `{ "action": "approve" \| "decline", "version" }`. To change it first: `{ "action": "edit", "version", "minConfidence", "reviewDays" }` | The rule's `sentence`. Approving means she does it without asking; if it replies, she emails customers |
| "Sophie noticed how you reply": an offered template | `GET /api/ai/email/reply-templates` → `offers` | `PATCH /api/ai/email/reply-templates/{id}` `{ "action": "approve" \| "decline", "version" }` | The whole `body` |
| "How should I handle these?" | `GET /api/ai/email/summary` → `summary.newKinds` (types and actions: `GET /api/ai/email/kinds`) | `POST /api/ai/email/groups` `{ "triageIds", "kind" or "newKind": { "name", "description" }, "actions"? }`. `actions` is required with `newKind` | How many emails, and what will be done. Actions needing customer details are refused here |
| "Check one of mine" | `summary.spotChecks` | `POST /api/ai/email/spot-checks/{triageId}` `{ "verdict": "right" \| "wrong" }` | The line shown |
| Return-visit rule to approve | `GET /api/ai/email/complaints/policy` | `PATCH` the same path `{ "action": "approve", "version" }` or `{ "action": "withdraw" }` | `returnVisitText` |

A 409 on any of these means it changed or was already answered: reload it.

The web also has "Or tell me in your own words" under **Do something else**
(`POST /api/ai/email/own-words` `{ "text" }` returns the actions and a read-back to confirm). It is
optional for the first mobile version.

Do not send the `x-bms-voice` header; it is for voice control on the web.

Complaint button rules by case stage are in
[owner-voice-sophie-email.md](owner-voice-sophie-email.md), section 2.

---

## 6. Safety rules for the app

1. **No "Do this" button on the notification itself.** It can email a customer. A tap opens the card.
2. No email text in notifications or on the lock screen beyond what the server sends.
3. Confirm before anything that emails a customer or books a visit.
4. Treat email subjects and summaries as outside content: show them as plain text, never as links or markup.
5. After an answer, remove the card and its notification from the phone.

## 7. Testing

- One card of each urgency; a tap from closed, background and foreground.
- A card answered on the web while open on the phone (expect the "already handled" 409).
- A card needing details; a private sender; a card Sophie could not sort (`manual`).
- Sign out, then check no more notifications arrive.
- Use test addresses: "Do this" can send real email.

---

## 8. Trade server changes (not built)

| # | Change | Where |
|---|---|---|
| 8.1 | Grouped push for `routine` and `info` cards (today they return early) | `notifyNewCard` in `lib/ai/email/cards.ts`, `app/api/cron/email-digest/route.ts`, tests |
| 8.2 | The same for a card a rule hands back to the owner | `pushReturnedCard` in `lib/ai/email/actions/index.ts` |
| 8.3 | A tag (Android) and collapse id (iOS) per `triageId`, so repeats replace each other and the app can remove them | `lib/notifications/push.ts` |
| 8.4 | A silent "this card was answered" push, so other devices clear it | decide route, `push.ts` |
| 8.5 | Real badge count (iOS is always sent `1`) | `push.ts` |
| 8.6 | An email notification channel instead of `appointments` (the app must create it first) | `push.ts` |
| 8.7 | Optional: owner's choice of what notifies, and quiet hours. Quiet hours must never apply to `email_safety` | settings |

## 9. Known limits

- **One phone per owner.** There is one `fcmToken` per user, so signing in on a second phone replaces it.
- Admins who are not the owner get none of these.
- Email sorting and the digest run on schedules (every 5 and 30 minutes), so a push can be a few
  minutes behind the email. On a local `next dev` machine those schedules don't run by themselves.
- Offers such as "approve this rule" send no notification.

## 10. Open questions

1. Should `routine` and `info` cards notify one by one, grouped (proposed), or not at all?
2. Does the app already show the in-app notification list (`business_notifications`)? If so, should
   email decisions appear there too?
3. Should quiet hours be added?

## 11. Also noticed

The web card writes "This isn't a automatic notice" and "This isn't a not sure"
(`components/email-decision-card.tsx`). The app should use "a" or "an" correctly, as in section 4.
