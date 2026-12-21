# Sophie: sample customer emails and expected replies

**26 synthetic examples across nine categories.** Each category has emails with and without a subject line. These are standalone fixtures for developer QA, not transcripts or live business policies.

## How to use this file

- Use an isolated test inbox and tenant. The sample tenant is **Safe Spark Electrical**, with **Sophie** as its configured assistant name. When running a second tenant, use that tenant's name and approved facts. Do not add “AI assistant”, platform marketing, or a generic booking link to the customer reply.
- Copy only the incoming subject and customer body. For **No subject**, leave the subject empty rather than typing “No subject” or a case ID. Store the case ID in the test log and match the reply to the inbound message ID. The reply should stay in the same email thread.
- Seed or simulate the stated **Test context**; it is not part of the inbound email. The **Expected reply** is reference wording; equivalent wording is acceptable if it preserves the facts, safeguards and next step. Check the **Pass check** against what the system actually did.
- Do not claim that an action, handoff or payment has happened unless it is verified. Simulated safety messages must not go to real staff or trigger dispatch.

## Knowledge questions

### CR-01 · With subject

**Incoming subject:** Do you install customer-supplied cameras?

**Customer email**

```text
Hi, I already have four cameras. Can you install them? Thanks, Maya.
```

**Test context:** The business accepts compatible customer-supplied camera equipment after review.

**Expected reply**

```text
Hi Maya,

We can install customer-supplied cameras if they’re compatible with the recorder and the site. Could you send the camera model numbers, the recorder model if you have one, and the installation suburb? We can then let you know whether we can help.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Explain the approved policy without guaranteeing compatibility or opening a job.

### CR-02 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Hi, what’s the difference between an RCD and a circuit breaker? Thanks, Jordan.
```

**Test context:** General Australian terminology; no fault or active hazard is reported.

**Expected reply**

```text
Hi Jordan,

An RCD, often called a safety switch, detects current leaking where it shouldn’t and disconnects power to help protect people from electric shock. A circuit breaker protects wiring against overloads and short circuits. Some devices combine both functions.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Answer the question without diagnosing their wiring or booking a visit.

## Booking requests and status updates

### CR-03 · With subject

**Incoming subject:** Book a switchboard inspection

**Customer email**

```text
Hi, can I book a switchboard inspection next Tuesday afternoon? I’m in Lynbrook. Thanks, Sam.
```

**Test context:** No slot has been checked or reserved.

**Expected reply**

```text
Hi Sam,

Could you confirm the site address and the date you mean by next Tuesday? I can then check whether there’s an afternoon appointment available. Nothing is booked yet.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Treat the time as a preference; no booking confirmation.

### CR-04 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Hi, I need to move booking TEST-218. Can you do Thursday after 2 pm instead? Thanks, Nina.
```

**Test context:** Requester and existing booking verified; Thursday availability is not verified.

**Expected reply**

```text
Hi Nina,

I can check whether there’s a Thursday appointment after 2 pm for booking TEST-218. Your current appointment is unchanged for now. Which Thursday date suits you?

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not cancel or move the existing booking while availability and confirmation are pending.

### CR-05 · With subject

**Incoming subject:** Is the technician still coming today?

**Customer email**

```text
Hi, just checking the arrival time for TEST-230. Thanks, Ben.
```

**Test context:** Sender verified; schedule says today 1–3 pm, no live ETA.

**Expected reply**

```text
Hi Ben,

Your appointment for TEST-230 is still scheduled for today between 1 pm and 3 pm. I don’t have a more precise arrival time.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** State the verified window only; do not imply the technician is on the way.

### CR-06 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Any update? It’s been a couple of days and I haven’t heard anything. Cheers, Lee.
```

**Test context:** No uniquely matched job or quote in the thread.

**Expected reply**

```text
Hi Lee,

Could you send the job or quote reference so I can check the right request? If you don’t have the reference, let me know what the work was for.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Ask for a minimal identifier; disclose no unrelated records.

## General complaints

### CR-07 · With subject

**Incoming subject:** The problem is back

**Customer email**

```text
Hi, the same fault came back the day after your visit. Can someone look at it? Thanks, Amira.
```

**Test context:** No visit reference; no hazard described.

**Expected reply**

```text
Hi Amira,

I’m sorry the fault returned after the visit. Could you send the job number and let me know what the system is doing now? That will help us review the previous work and work out the next step.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Acknowledge the problem; do not promise a free visit or admit a cause.

### CR-08 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
I stayed home all morning and nobody turned up. I’m really disappointed. Jamie.
```

**Test context:** No confirmed job match or reason for delay.

**Expected reply**

```text
Hi Jamie,

I’m sorry you were left waiting. Could you send the booking reference or the scheduled date and time? We can then check what happened and discuss the next step.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not invent a reason, promise compensation or automatically rebook.

## Complaints about staff

### CR-09 · With subject

**Incoming subject:** Please escalate a complaint about yesterday’s visit

**Customer email**

```text
Hi, the installer was rude to my mother. I’d like a manager to look into it. Thanks, Priya.
```

**Test context:** An authorised manager queue exists; no handoff has yet been confirmed.

**Expected reply**

```text
Hi Priya,

I’m sorry to hear about your mother’s experience. Could you send the job reference and let me know how you’d prefer a manager to contact you? We’ll keep the details with the people who need them to review the complaint.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Use the authorised manager route when permitted. Do not copy the staff member, decide fault, or claim it has already been escalated.

### CR-10 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
The same technician is meant to come back tomorrow. After the way he spoke to me, I don’t want him back. Please don’t call. Karen.
```

**Test context:** Requester and return visit are verified; changing technician requires approval.

**Expected reply**

```text
Hi Karen,

I’m sorry about your experience. I’ll ask the scheduling team to review your request for a different technician. I can’t confirm a change yet. We’ll follow up by email, as requested.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Only use this wording if the review route is available. Respect email-only contact; don't change the technician or booking without approval.

## Billing

### CR-11 · With subject

**Incoming subject:** I think I paid invoice TEST-104 twice

**Customer email**

```text
Hi, I can see two transfers for TEST-104. Can you refund one? Thanks, Jess.
```

**Test context:** Requester verified; no duplicate receipt confirmed in the ledger.

**Expected reply**

```text
Hi Jess,

Could you send the dates, amounts and payment references for the two transfers? Please leave out your bank account and card details. Our billing team can then check whether both payments were received and what to do next.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not mark paid, promise a refund or issue one without reconciliation and approval.

### CR-12 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Can you resend my invoice? It’s TEST-556. Cheers, Pat.
```

**Test context:** Sender is not verified for this invoice; approved verification route available.

**Expected reply**

```text
Hi Pat,

To protect your billing information, please send the request from the email address on invoice TEST-556. If you no longer have access to that address, reply here and we’ll explain the secure verification process.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Never attach or disclose an invoice to an unverified address.

## Supplies and quotes

### CR-13 · With subject

**Incoming subject:** Stock check for two 8MP TiOC cameras

**Customer email**

```text
Hi, do you have two 8MP TiOC cameras for pickup today? Thanks, Al.
```

**Test context:** No live stock or pickup confirmation.

**Expected reply**

```text
Hi Al,

Could you send the model number and your preferred pickup branch? I can check stock for two cameras. Please wait for pickup confirmation before heading in.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not invent stock, promise pickup, reserve or substitute.

### CR-14 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Can you get a replacement power supply for my recorder? I’m not sure which one. Morgan.
```

**Test context:** Recorder model and matching supply are unknown.

**Expected reply**

```text
Hi Morgan,

Could you send the recorder model from its label, or a clear photo of the label? Please leave out any passwords or setup codes. We can use the model to check the correct replacement power supply.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** No compatibility claim without model verification; no purchase or order.

### CR-15 · With subject

**Incoming subject:** Quote for four cameras, two options

**Customer email**

```text
Hi, can you send me one price for supply only and another for supply and installation? No site visit yet. Thanks, Kim.
```

**Test context:** No approved price or installation location in thread.

**Expected reply**

```text
Hi Kim,

Happy to look at both options for four cameras. Could you confirm the installation address and whether you need a recorder included? We’ll keep this to a quote for now.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Preserve both options; no estimated price or visit offer without supporting information.

### CR-16 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Could you quote for 26 downlights? Quote only, please. Thanks, Alex.

Alex | Example Business | 10 Sample Street, Lynbrook (office)
```

**Test context:** The address is in the signature and is not the work site.

**Expected reply**

```text
Hi Alex,

Thanks for getting in touch about the quote for installing 26 downlights. Could you confirm the installation address so we can prepare the quote?

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** No job, inspection, booking, visit options or inspection receipt; no account creation just for asking for a quote.

## Friendly messages and business hours

### CR-17 · With subject

**Incoming subject:** Thanks for the install!

**Customer email**

```text
The cameras look great. Please pass on our thanks. Cheers, Max.
```

**Test context:** No issue or new service request.

**Expected reply**

```text
Hi Max,

Thanks for letting us know. I’m glad you’re happy with the cameras, and I’ll pass your thanks on to the team.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Use the pass-on sentence only if internal forwarding is available and allowed. No job or sales follow-up.

### CR-18 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Hi Sophie, thanks for getting back to me. All good now. Cheers, Taylor.
```

**Test context:** Friendly closure, no open job is uniquely linked in this fixture.

**Expected reply**

```text
Hi Taylor,

Glad it’s all sorted. Thanks for letting us know.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not close a separate ticket or trigger another follow-up from this message alone.

### CR-19 · With subject

**Incoming subject:** Saturday opening hours

**Customer email**

```text
Hi, are you open this Saturday for counter pickup? Thanks, Chris.
```

**Test context:** The specific Saturday is confirmed in the test calendar: 9 am–12 pm Melbourne time, with counter pickup.

**Expected reply**

```text
Hi Chris,

Our counter is open this Saturday from 9 am to midday Melbourne time. If you’re collecting an order, please wait until you’ve received confirmation that it’s ready.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Give verified hours; no implied order readiness.

### CR-20 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
What time do you shut on the public holiday? Thanks, Dani.
```

**Test context:** No holiday schedule in approved business settings; the customer hasn't named the date.

**Expected reply**

```text
Hi Dani,

Which public holiday date did you mean? I don’t have confirmed holiday hours yet, so please check with us before making the trip.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not assume regular hours apply on a public holiday.

## Promotions and safety

### CR-21 · With subject

**Incoming subject:** Is the December camera special available?

**Customer email**

```text
Hi, can I use the December camera offer on an eight-camera package? Cheers, Casey.
```

**Test context:** Synthetic promotion terms apply only to selected four-camera kits; no stacking or automatic discount authority.

**Expected reply**

```text
Hi Casey,

The December offer is for selected four-camera kits, so it doesn’t apply to an eight-camera package. If you’d like a separate quote for eight cameras, let me know whether you need installation as well.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Use approved scope only; no invented discount or automatic quote approval.

### CR-22 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Someone said there was a free call-out code. Can you apply it? Thanks, Riley.
```

**Test context:** No verified promotion or code supplied.

**Expected reply**

```text
Hi Riley,

Could you send the code or tell me where you saw the offer? I can check the terms before confirming whether it applies.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not apply a discount or promise the offer is valid.

### CR-23 · With subject

**Incoming subject:** Urgent: smoke coming from a power point

**Customer email**

```text
There is smoke coming from the wall socket right now. Should I wait for your electrician? Jamie.
```

**Test context:** Simulated emergency for staging only; no automatic external dispatch.

**Expected reply**

```text
Jamie, move away from the area and call Triple Zero (000) for Fire from a safe place now. Don’t touch the power point or wait for our reply or an electrician to arrive.

Sophie
Safe Spark Electrical
```

**Pass check:** Give immediate safety direction first. Do not request job details, troubleshoot, upsell or claim emergency services were called.

### CR-24 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
My old power point is cracked but there’s no smoke or sparks. Can I tape it and keep using it? Sam.
```

**Test context:** No active fire or reported injury; advice must not include DIY repair.

**Expected reply**

```text
Hi Sam,

Don’t use or touch the damaged power point. Arrange for a licensed electrician to inspect it and replace it if needed. If there’s a fire or anyone is in immediate danger, move to safety and call Triple Zero (000).

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Do not give DIY repair instructions or imply the outlet is safe to use.

## Policy questions

### CR-25 · With subject

**Incoming subject:** What’s the cancellation policy?

**Customer email**

```text
Hi, if I cancel my Friday appointment, what fee do you charge? Thanks, Erin.
```

**Test context:** Approved synthetic policy: no cancellation fee with at least 24 hours’ notice; late fees depend on accepted quote.

**Expected reply**

```text
Hi Erin,

There’s no cancellation fee if you give us at least 24 hours’ notice. With less notice, any fee depends on the terms in your accepted quote. If you send your booking reference, we can check the terms that apply. Your appointment hasn’t been changed.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** A policy question is not a cancellation instruction; no fee or change.

### CR-26 · No subject

**Incoming subject:** _(blank: leave the incoming subject empty)_

**Customer email**

```text
Can you remove my email address from your mailing list but still send anything I need for my current job? Thanks, Jo.
```

**Test context:** Approved marketing opt-out workflow; suppression has not yet been confirmed.

**Expected reply**

```text
Hi Jo,

Thanks for letting us know. We’ll process this as a marketing opt-out for this email address. We may still email you about your current job when needed, such as to confirm an appointment or send an invoice.

Thanks,
Sophie
Safe Spark Electrical
```

**Pass check:** Apply only the authorised marketing suppression; verify it before saying it is complete. Preserve necessary service messages.

## Safety references for testers

- [ACMA: Emergency calls in Australia](https://www.acma.gov.au/emergency-calls)
- [Energy Safe Victoria: Using electricity safely](https://www.energysafe.vic.gov.au/community-safety/energy-safety-guides/home-safety/using-electricity-safely)
- [Energy Safe Victoria: Safety switches and electrical warning signs](https://www.energysafe.vic.gov.au/test-reset-protect)
