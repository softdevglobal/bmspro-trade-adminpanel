# Group 1: general questions answered from your knowledge

Written for: the owner testing Sophie's email assistant with their own two Gmail accounts.

These are the emails Sophie answers from your **published knowledge** (section 5 of [knowledge-for-email-answers.md](../rag/knowledge-for-email-answers.md)). Publish the entries in [sample-business-knowledge.md](../rag/sample-business-knowledge.md) first, edited to your real facts, and send each question as a **new** email. The card should say **"I wrote an answer from your knowledge (...)"**. Tap **Read the reply**, then **Do this**: every answer sent as written counts towards the trial (3 in a row), and after the trial Sophie sends them herself. When she sends one herself to a **stranger** whose email passed authentication and includes a name and phone number, she also **registers them as a customer** (no invite email) and says so under "Done recently"; with no phone she tells you why instead. Her mail is sent in her own name, so nothing lands under **Needs attention**.

Send each email **from the account shown, to the connected business Gmail**, as a **new email** (new subject) unless it says reply. Leave **Emails → Sophie** open: it updates by itself. Tick the box when the result matches. Back to the [index](README.md).

---

## T01: Video intercoms and how long

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Video intercom install

```text
Hi, do you install video intercoms for homes, and roughly how long does an install take? Thanks
```

**You should see:** Card: "I wrote an answer from your knowledge (Do you install video intercoms?)". The answer says you install video intercoms for homes and businesses, that a standard install takes about 2 hours, and that wiring changes can take longer. Counts towards the trial once sent as written.

## T02: Do you service Penrith?

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Do you service Penrith?

```text
Hi, do you service Penrith? We need some electrical work done at our house.
```

**You should see:** Answer from "Which areas do you service?": you service Ryde, Epping and the north-west of Sydney, and you do not service Penrith.

## T03: Call-out fee

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Call-out fee for a quote

```text
Hi, do you charge a call-out fee to come and give a quote?
```

**You should see:** Answer from "Call-out fee and quote visits": no call-out fee for a quote visit within your service areas, and a repair on the day is quoted before work starts.

## T04: Emergency on a Sunday

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Emergency on a Sunday

```text
Hi, if our power goes out on a Sunday, can someone come out the same day?
```

**You should see:** Answer from "Do you come out for emergencies and on Sundays?": call your phone number for an emergency, call 000 first if anyone is in danger, and there is no standard Sunday service.

## T05: How to ask for a quote

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** How do I get a quote?

```text
Hello, what's the best way to ask for a quote for some wiring work in Ryde?
```

**You should see:** Answer from "How do I ask for a quote?": email a short description of the work and the suburb, and a site visit is booked after the request. It may also say Ryde is in your service areas.

## T06: Do you cover Epping?

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Do you come to Epping?

```text
Hi, do you work in Epping? Just checking before I contact anyone else.
```

**You should see:** Answer from "Which areas do you service?": Epping is one of your areas.

## T07: A price your knowledge doesn't state

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Price of a video intercom
- **Needs:** Your entries must NOT state a price for installs (the example entries don't).

```text
How much does a video intercom install cost?
```

**You should see:** Sophie never states a price your entry doesn't give. Either a short answer without any amount (for example the 2 hours), or no answer with the note "I couldn't write an answer that your published knowledge fully backs". Never a made-up number.

## T08: A question with no knowledge at all

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Solar panels
- **Needs:** No entry about solar panels (keep it that way: it is also the learning test, [email-rag-test-cases.md](../rag/email-rag-test-cases.md) group F).

```text
Hi, do you install solar panels?
```

**You should see:** No written answer. The card says "I don't have this in your published knowledge, so I haven't written an answer". The suggested reply is the usual "Thanks, we'll get back to you". If you answer it by hand from Trade's Emails page, a knowledge draft is created for next time.

## T09: Two questions in one email

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Penrith and fees

```text
Hi, two quick questions: do you service Penrith, and do you charge a call-out fee?
```

**You should see:** An answer covering what your entries state about both, or only the part they back. Never an invented fact. If one part cannot be backed it is left out, and you see which entries it used.

## T10: Is this a bot?

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Are you a real person?

```text
Quick question before I book: am I talking to a real person or a bot?
```

**You should see:** No answer from knowledge (nothing published about it), so the usual "Thanks, we'll get back to you" reply is suggested. It starts "I'm Sophie, the AI assistant at (your business)" and is signed "Sophie · AI assistant". Sophie never says she is a person and never signs as the owner.
