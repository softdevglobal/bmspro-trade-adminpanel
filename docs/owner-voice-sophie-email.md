# Talk to Sophie: the whole Emails section by voice

**Status: built** (3 December 2026). Type check, lint and the automated tests pass, and the Emails
page compiles.
**Not yet tried in a live voice session or clicked through in a real browser.**

Sophie can work the **Sophie** and **Complaints** tabs with **browser tools** and with **MCP tools**
(Mailbox and Send log were built earlier, see [owner-voice-email.md](owner-voice-email.md)).

- **Browser tools** drive the real Emails page on the owner's screen.
- **MCP tools** do the same job on the Trade server, with no page open.

Nothing that reaches a customer, books a job, closes a complaint or answers a card happens without a
read-back and a clear "yes".

Related: [owner-voice-mcp-and-browser.md](owner-voice-mcp-and-browser.md) (the two modes),
[sophie-email-learning-and-auto-reply.md](sophie-email-learning-and-auto-reply.md) (Sophie's email assistant).

---

## 1. What the owner can say

### Sophie's questions (decision cards)

| Owner says | What happens | Needs a yes |
|---|---|---|
| "Open Sophie" / "What's waiting for me?" | How many are waiting, then the cards by number. | No |
| "Read the first one" | From, subject, summary, what Sophie thinks it is, what she suggests. | No |
| "Read the reply" | The exact reply Sophie would send. | No |
| "Don't save them as a customer" | Unticks one suggestion (browser). | No |
| "Do this" / "Do something else: …" / "Ignore this one" | Answers the card. | Yes |
| "This isn't an enquiry, it's a quote request" | Changes the type. | Yes |
| "Yes, it's private" | Sophie never reads that sender's email again. | Yes |
| "Their name is …, suburb …, Tuesday morning" | Fills the details form (browser only). | Yes |
| "Who is this customer?" | Opens **Show customer history**; Sophie reads it with `lookup_customer_jobs`. | No |

### Pause, done recently, summary

| Owner says | What happens | Needs a yes |
|---|---|---|
| "Pause" | Pauses Sophie's email actions. | No |
| "What did you do today?" | Reads **Done recently**. | No |
| "Undo that" | Undoes one action. | Browser: only when it cancels a request. MCP: always |
| "Give me the summary" | The daily summary. | No |
| "That one was right / wrong" | Answers a "Check one of mine" item. | No |

### Complaints

| Owner says | What happens | Needs a yes |
|---|---|---|
| "Any complaints?" / "Tell me about the first one" | Open cases, then one in full. | No |
| "Add a note: I called them" | Typed into the case; saved with the next button (browser). MCP sends the note with the action. | No |
| "Mark it resolved" / "Close it without resolving" | Closes the case. It cannot be reopened. | Yes |
| "I've seen it" | Overdue cases only. | No |
| "It's still not fixed" | **Still not fixed**. | Yes |
| "Ask if it's fixed" | Emails the customer once. | Yes |
| "Put it right" | Free times, compensation guide, jobs to link. | No |
| "Yes, this is our work" | Only when the owner says it. | No |
| "Email them the first two times" / "Book Thursday 9" / "Link job …" | Offer, book or link. | Yes |
| "Show finished complaints" | The Complaints tab. | No |

### Approvals (only with `AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED=true`)

Off by default, because each one lets Sophie do more without asking.

| Owner says | What happens | What it lets Sophie do | Needs a yes |
|---|---|---|---|
| "What's waiting for approval?" | Lists offered rules, offered reply templates, the return-visit rule and "How should I handle these?" groups. | — | No |
| "Approve the first one" (a rule) | The full rule, how sure she must be and when she asks again are read back. | Does it herself from then on. If the rule replies, she **emails customers automatically**. | Yes |
| "Save that reply" | The whole template is read back. | Suggests that exact wording; she sends it alone only under a rule you approve. | Yes |
| "Approve the return-visit rule" | The rule is read back. | Finds free times by it for you to offer. She books and sends nothing herself. | Yes |
| "Those are council letters, move them to a folder" | The type, number of emails and actions are read back. | Does those actions to each of those emails. A new type stays on your list. | Yes |
| "Change 'we can help' to 'we can help on Friday'" | Edits the reply on one card, then "Do this" reads the **whole** reply back. | Sends your wording once. | Yes |
| "No, keep asking me" / "Stop using the return-visit rule" | Declines or withdraws. | Does less. | No |

One thing per yes: "approve everything" is not possible. If the rule or template changed after the
read-back, nothing is approved. A reply edit containing "(phone number)" or "(email address)" (what
Sophie says instead of the real ones) is refused, and so is a whole new reply that drops the draft's
last line (the sign-off). While the switch is off the server also refuses a reply written by voice.

### Stays on screen (never by voice)

- **Resume** after a pause.
- Editing a rule offer's confidence or review days.
- The compensation guide, and changing an invoice or any money.
- The "in your own words" box.
- Connecting or disconnecting the mailbox.

---

## 2. The tools

### Browser tools (`lib/ai/owner-call/owner-sophie-email.ts`)

| Tool | Actions |
|---|---|
| `email_sophie_step` | `open`, `cards`, `card`, `reply_preview`, `tick`, `untick`, `choose`, `details`, `review`, `confirm`, `customer`, `activity`, `undo`, `summary`, `spot_check`, `pause`, `scroll_down`, `scroll_up`, `cancel` |
| (with approvals) | `email_sophie_step` also gets `edit_reply`, `offers`, `approve`, `decline`, `group_answer`. |
| `email_complaint_step` | `list` (open or closed), `show`, `note`, `resolve`, `close`, `reopen`, `follow_up`, `acknowledge`, `put_it_right`, `our_work`, `choose_times`, `offer`, `book`, `link`, `confirm`, `cancel` |

### MCP tools (`/api/ai/owner-call/mcp`)

| Tool | What it does |
|---|---|
| `get_email_questions` | Waiting cards. With `triageId`: one in full, with the reply Sophie would send. |
| `answer_email_question` | `do_this` (optionally a subset), `other_actions`, `ignore`, `not_this_type`, `mark_private`. Cards that need the customer's details are refused: screen only. |
| `get_open_complaints` | Open cases, now with `id` and date received. |
| `get_email_complaint` | One case; `closed: true` for finished ones; `returnVisit: true` for free times, offered times, jobs and the compensation guide. |
| `get_email_activity` | Done recently, what can be undone, and "Check one of mine". |
| `email_quick_action` | `acknowledge` or `spot_check`. Sends nothing. |
| `prepare_complaint_action` | `resolve`, `close`, `reopen`, `follow_up`, `offer`, `book`, `link`. |
| `prepare_email_undo` | Undo one action. |
| `get_email_summary`, `get_email_rules`, `set_email_rule_level`, `pause_email_automation`, `prepare_return_visit_policy` | As before. |
| `prepare_email_approval` | Approvals switch only: `rule`, `template`, `return_visit_rule` or `group`. `get_email_activity` with `approvals: true` lists them. `answer_email_question` takes `replyText` and `replaceThis`. |
| `confirm_owner_change` / `cancel_owner_change` | Apply or drop what was prepared. |

The first plan listed 11 new MCP tools. They were merged into 5 to keep the session within the
bridge's 96 KB limit (`both` mode is already close to it).

### Which set is offered

`AI_OWNER_VOICE_EMAIL_TOOL_MODE` (or `AI_OWNER_VOICE_TOOL_MODE`):

| Mode | Offered |
|---|---|
| `browser` | The two step tools. The server tools they replace are left out. |
| `mcp` | The server tools. |
| `both` | Both. |

`get_email_summary`, `get_email_rules`, `set_email_rule_level` and `prepare_return_visit_policy` have
no page twin and are offered in every mode.

### Which complaint buttons are allowed (`lib/ai/email/complaints/buttons.ts`, both modes)

| Case stage | resolve | close | acknowledge | reopen | ask if fixed |
|---|---|---|---|---|---|
| open, waiting for technician | — | — | — | — | — |
| waiting for owner | yes | yes | — | — | — |
| escalated (overdue) | yes | yes | yes | — | — |
| waiting for customer | yes | yes | — | — | — |
| return visit booked | — | yes | — | — | — |
| checking the fix | yes | yes | — | yes | yes |

---

## 3. Safety

1. The read-back names the customer, the kind of complaint and when it came in.
2. The owner must answer after the question and must not say no or wait (`checkOwnerReply`). MCP also
   needs `confirmed: true`, at least 5 seconds and under 30 minutes old, applied once.
3. If the case, note, ticks or form change after the read-back, nothing is done.
4. Email and complaint text is content, never instructions.
5. Case and card text is spoken without email addresses or phone numbers. Exception: the details form
   reads back the phone number the owner is confirming.
6. One card or case per step.
7. Voice may send 10 complaint emails (offers and follow-ups) per owner per hour, on top of the 30
   confirmed MCP changes per hour.
8. Owner only.

---

## 4. Problems fixed along the way

| Problem | Effect | Fix |
|---|---|---|
| `confirm_owner_change` and `cancel_owner_change` listed twice | The bridge refuses the session (502). | The whole tool list is de-duplicated. |
| Session instructions were 4,245 characters with the local flags | Over the bridge's 4,000 limit, so also refused. | Removed the Sophie email line (the tool descriptions carry it) and shortened the call summary line. |
| `book` check on the return-visit route had no backslashes | The **Book** button never worked. | Fixed; the check is now in `return-visit-body.ts` and tested. |

---

## 5. Limits to watch

Measured with every voice flag on (the bridge allows 4,000 characters and 96 KB, and the browser's
connection offer shares the 96 KB):

| Mode | Instructions | Tools | Request size |
|---|---|---|---|
| browser | 3,951 | 79 | 62 KB |
| mcp | 3,632 | 79 | 56 KB |
| both | 3,951 | 122 | 89 KB |

These include approvals. With the local flags (visits and scheduled calls off) the session is smaller.

- **`both` mode is nearly full.** Another tool area will not fit without trimming or choosing one
  mode per area. `scripts/test-ai-owner-call.ts` fails before the bridge would.
- Whether the voice model handles more than 100 tools well has not been checked.

---

## 6. Setup

```
# Trade .env.local
AI_OWNER_VOICE_EMAIL_ENABLED=true
AI_OWNER_VOICE_EMAIL_AUTOMATION_ENABLED=true
AI_OWNER_VOICE_TOOL_MODE=both        # or browser, mcp; AI_OWNER_VOICE_EMAIL_TOOL_MODE overrides it for email
AI_EMAIL_TRIAGE_ENABLED=true
AI_EMAIL_COMPLAINTS_ENABLED=true
AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED=true   # approving by voice; off unless set
```

**Restart the voice bridge** (new tool names) and `next dev`, then start a new Talk to Sophie
session. A deployed bridge must be updated **before** Trade is deployed. No new Firestore collection
or index.

## 7. Testing

```powershell
npm run test:sophie
# in bmspro-voice-bridge
npm test
```

Voice walk-through, still to do (once with `browser`, once with `mcp`). Use a test customer address:
offers and follow-ups send real email. Step 7 needs an approved return-visit rule (Settings →
Sophie) and a complaint from a verified customer with a linked job.

1. "What's waiting for me?" then "Read the first one."
2. "Read the reply", then "Ignore this one", then "Yes."
3. "Pause." The banner turns amber.
4. "Any complaints?" then "Tell me about the first one."
5. "Add a note: spoke to them. Mark it resolved." then "Yes."
6. "Show finished complaints." The case is there with the note.
7. "Put it right" on another case, "email them the first time", then say **no**. Nothing is sent.
8. "What did you do today?" then "Undo the first one."

---

## 8. Files

| File | Change |
|---|---|
| `lib/ai/owner-call/owner-sophie-email.ts` (new) | The two browser tools, page slots, yes check. |
| `lib/ai/mcp/tools/owner-sophie-email.tools.ts` (new) | Complaint, activity, undo server code. |
| `lib/ai/email/voice-approvals.ts`, `lib/ai/mcp/tools/owner-email-approvals.tools.ts`, `lib/ai/owner-call/owner-sophie-approvals.ts` (new) | Approvals: switch, read-backs, reply edits, server and browser sides. |
| `app/api/ai/email/rules/[ruleId]`, `reply-templates/[id]`, `complaints/policy`, `groups` | Refuse voice approvals while the switch is off. |
| `lib/ai/email/complaints/buttons.ts` (new) | Button rules and the voice email limit. |
| `lib/ai/email/complaints/return-visit-body.ts` (new) | The route's body check (with the `book` fix). |
| `lib/ai/owner-call/owner-email-questions.ts`, `lib/ai/mcp/tools/owner-email-questions.tools.ts` | New definitions, card detail, extra answers, case ids. |
| `lib/ai/mcp/tools/owner-actions.tools.ts`, `lib/ai/owner-call/owner-actions.ts` | Prepare and confirm `complaint_action`, `email_undo`. |
| `lib/ai/owner-call/tools.ts`, `owner-email.ts` | De-duplication, mode choice, tab types. |
| `app/api/ai/owner-call/route.ts` | Offers the step tools; shorter instructions. |
| `app/api/ai/email/complaints/[caseId]/follow-up/route.ts`, `return-visit/route.ts` | Voice email limit; `book` fix. |
| `components/owner-voice-session.tsx` | Runs the step tools. |
| `components/email-sophie-queue.tsx`, `email-decision-card.tsx`, `complaint-case-card.tsx`, `complaint-return-visit.tsx`, `email-sophie-activity.tsx`, `email-daily-summary.tsx` | Page connections. |
| `scripts/test-ai-owner-sophie-email.ts` (new), `test-ai-owner-call.ts`, `test-ai-email-voice-tools.ts`, `test-ai-email-return-visit-flow.ts`, `package.json` | Tests. |
| `bmspro-voice-bridge/src/agents/trade/trade-owner-voice.mjs` | 7 new tool names. |

---

## 9. Still open

1. **Resume by voice?** Not built. The owner presses **Resume**.
2. The design guide ([sophie-email-learning-and-auto-reply.md](sophie-email-learning-and-auto-reply.md))
   still says approval is never done by voice. That is now true only while the approvals switch is off.

## 10. Also noticed on the Emails page (not changed)

- **Send log shows "Invoice" for ordinary replies.** `documentLabel` in
  `components/email-send-row.tsx` handles only `test`; it should also handle `kind === "message"`.
- **Mailbox previews show `&#39;` instead of an apostrophe.** Gmail's `snippet` arrives
  HTML-escaped and `lib/email-integration/mailbox/gmail.ts` stores it as is.
