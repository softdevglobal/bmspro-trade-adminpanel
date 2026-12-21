# Group 2: requests, bookings, quotes and invoices

Written for: the owner testing Sophie's email assistant with their own two Gmail accounts.

Emails that ask for work, ask about a booking, or ask about a quote or invoice. These come to you as **cards** (Sophie never books, prices or changes anything by herself). Several need records first: the **Needs** line says which. Without them the expected result is "I didn't reply: I couldn't match one booking, request or quote".

Send each email **from the account shown, to the connected business Gmail**, as a **new email** (new subject) unless it says reply. Leave **Emails → Sophie** open: it updates by itself. Tick the box when the result matches. Back to the [index](README.md).

---

## T11: Quote to replace three downlights

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Quote to replace 3 downlights
- **Needs:** Working hours and open days in Settings → Business, so free times can show.

```text
Hello, I'd like a quote to replace three downlights in the kitchen. Photos attached on request. Suburb is Epping.

Sam Carter
```

**You should see:** Card: job request (or site inspection request). Tap **Do this**: the form has **Free in your calendar** buttons, the first one already chosen, and the phone filled in from the customer's record. After you confirm, a pending request is added and the "Request received" reply goes out, listing the free times when AI_EMAIL_OFFER_TIMES_IN_REPLY is on. Nothing is booked.

## T12: Gate intercom stopped working

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Gate intercom stopped working

```text
Hi, our gate intercom stopped working last week. Could someone come and have a look at it? We're in Ryde. Tuesday morning would suit.

Thanks,
Alex Morgan
0412 000 111
```

**You should see:** Site inspection request. The card suggests saving the sender as a customer (new ones need your review), adding a pending site inspection, the "Request received" reply, and notifying you. The form starts with the name and phone from the email. Nothing is booked.

## T13: Power points installed

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Need power points installed

```text
Hi, I need two double power points installed in my garage. We're in Epping. Any day next week is fine, mornings best.

Jamie Lee
0412 222 333
```

**You should see:** Job request. The form shows "They asked for: next week, mornings" as a hint and the free times from your calendar. Pending request only, after you confirm.

## T14: Same job as last time

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Same as last time, please
- **Needs:** An earlier job or request for this customer.

```text
Could we book the same job as last time, same address? Thanks.
```

**You should see:** Repeat booking: a card for you to confirm. Nothing is created automatically.

## T15: Move Thursday's visit

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Can we move Thursday's visit?
- **Needs:** Exactly one open (scheduled) booking for this customer, with a technician. Otherwise you get "I didn't look for times: They have no open booking".

```text
Hi, can we move Thursday's visit to Friday instead? Something came up.
```

**You should see:** Sophie finds free times for the same technician and tells you ("I've changed nothing"). The reply says "We've received your request to change your booking J-... (you) will confirm a new time", with no time agreed. The job is not changed.

## T16: Cancel my booking

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Please cancel the booking

```text
Please cancel my booking. I'll organise it another way.
```

**You should see:** Goes to you. No automatic cancel, and no refund is promised.

## T17: When is my technician coming?

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** When is your technician coming?
- **Needs:** Exactly one open, scheduled job for this customer, who must be verified and writing alone.

```text
Hi, when is your technician coming for the intercom repair? Thanks
```

**You should see:** The reply says "Your booking J-... is scheduled for (weekday date)". No price. Without a matching job: "I didn't reply: I couldn't match one booking, request or quote to answer from".

## T18: Is my job finished?

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Is my job finished?
- **Needs:** No open booking, and exactly one job completed in the last 90 days, with a visit date.

```text
Hi, is the intercom job finished now? Thanks
```

**You should see:** Reply: "Your booking J-... is complete. Our visit was on (weekday date)." Nothing about warranty or charges. Two finished jobs, or none in 90 days, go to you.

## T19: What's happening with my quote?

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** What's happening with my quote?
- **Needs:** Exactly one quote for this customer.

```text
Hi, what's happening with my quote? I haven't decided yet.
```

**You should see:** Reply: "Your quote Q-... has been sent to you, and we're waiting to hear back." No amount anywhere. Two quotes: the card goes to you.

## T20: Send my invoice again

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Re: Invoice INV-1042
- **Needs:** Send this as a **reply in the thread** of an invoice email the platform sent to this customer.

```text
Can you send my invoice again? I can't find the email.
```

**You should see:** Suggested actions: link the email to the customer's records, and "Send them the quote or invoice again". The platform's own invoice email goes to the address on record after you approve. Sophie types no amount.
