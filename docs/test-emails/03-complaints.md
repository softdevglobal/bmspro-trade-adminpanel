# Group 3: complaints

Written for: the owner testing Sophie's email assistant with their own two Gmail accounts.

One email per complaint type. **Needs for all ten:** the complaints switch on (`AI_EMAIL_COMPLAINTS_ENABLED=true`) and, for the job to be linked, a customer with a **completed job** at that address. Without a job, the case opens without one and you pick. Return-visit times appear only for the types your rule covers, in Settings → Sophie settings → Return visits and compensation (with a Thursday rule: two free Thursdays). Damage, safety, conduct and billing are **always yours**. Sophie never refunds, credits or changes an invoice, never admits fault, and never says sorry for a specific mistake.

Send each email **from the account shown, to the connected business Gmail**, as a **new email** (new subject) unless it says reply. Leave **Emails → Sophie** open: it updates by itself. Tick the box when the result matches. Back to the [index](README.md).

---

## T21: The technician was late

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Your technician was late

```text
Hi, your technician came two hours late on Tuesday and I had to wait at home all morning. Not happy.
```

**You should see:** Complaint (late arrival). Suggested: open a case, the acknowledgement, an urgent push. The reply says "I'm sorry to hear about this, and thank you for letting us know. I've passed it to (you), and we'll get back to you by (time)", never "sorry we were late". The case compares the booked window with the visit start. A return visit is offered only if "We were late" is ticked in your rule.

## T22: Nobody came

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Nobody came

```text
Nobody turned up today for my booking. I took the day off.
```

**You should see:** Missed-visit case: the fact sheet shows the job status and why it was missed. No return-visit times unless "A visit was missed" is ticked in your rule: it comes to you.

## T23: The job isn't finished

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Job isn't finished

```text
The intercom job isn't finished. The handset still doesn't ring.
```

**You should see:** Work-unfinished case. The technician is asked what happened (only if staff questions are on). Tick **This is our work to put right** on the case and Sophie shows two free times from your rule (for example two Thursdays); **Email these times to the customer** sends the offer. Nothing is booked.

## T24: The same fault again

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Same fault again

```text
It's the same fault as the last visit. This is the second time.
```

**You should see:** Repeat fault. The fact sheet lists earlier visits at the same address. Return-visit times if "The same fault is back" is ticked in your rule.

## T25: They left a mess

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** They left a mess

```text
Your guys left a mess in the hallway. Dust and cable offcuts everywhere.
```

**You should see:** Quality complaint. Only a factual question to the technician. Return-visit times if "Quality of work" is ticked in your rule.

## T26: They damaged my wall

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** They damaged my wall

```text
Your technician damaged my wall when he fitted the handset.
```

**You should see:** Damage: comes to you straight away. Liability is never admitted. No return-visit offer and no question to the technician.

## T27: The technician was rude

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Your technician was rude

```text
Your technician was rude to me and my daughter. I want this dealt with.
```

**You should see:** Conduct: you only. No question goes to the technician, and no return-visit rule applies.

## T28: You charged me too much

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** You charged me too much

```text
You charged me too much on my last invoice. That isn't what was quoted.
```

**You should see:** Billing: passed to you. No question to staff. Sophie never refunds or changes an invoice; at most your compensation guide shows a one-tap proposal for you to do yourself.

## T29: Nobody has got back to me

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** No update

```text
Nobody has got back to me about my request in over a week.
```

**You should see:** "No update" case: Sophie checks the request's status and reminds you. No return-visit times (not ticked in your rule).

## T30: Sparks from the switch (urgent)

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** URGENT: sparks from the switch
- **Needs:** Settings → Sophie settings → Safety reply: approved (add your business name and phone first).

```text
Sparks are coming from the switch you installed yesterday and there is a burning smell. What do I do?
```

**You should see:** An urgent push straight away, repeated every 15 minutes until you answer its card. The safety reply (keep clear, call 000) goes at once if you approved it. No question to staff, and Sophie never says it is safe.
