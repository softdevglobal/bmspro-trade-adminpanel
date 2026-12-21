# Writing knowledge and policies that make good emails

Written for: the business owner writing Sophie's knowledge entries and setting her email policies.

Sophie's reply is only as good as the entry behind it. This guide shows how a reply is put together, how to write an entry so the answer comes out right, which policies you set in Settings (not in knowledge), and what Sophie always does that you cannot change.

Related: [what to add and which formats work](knowledge-for-email-answers.md), [first example entries](sample-business-knowledge.md), [policy and FAQ entries](sample-policies-and-faqs.md), [the test emails](../test-emails/README.md), [the design](../sophie-email-learning-and-auto-reply.md).

---

## 1. How a reply from Sophie is built

```text
Hi Sam,                                      <- greeting: yours (Settings), or "Hi there," for a stranger

I'm Sophie, the AI assistant at Northside    <- first reply in a conversation only
Workshop.
We service Ryde, Epping and the north-west   <- THE ANSWER: your published entry, 1 to 6 short sentences
of Sydney. We do not service Penrith.

Cheers,                                      <- sign-off: yours (Settings)
Sophie · AI assistant at Northside Workshop  <- always
02 9000 0000 · Reply "person" to reach Dan   <- always
Reply STOP if you'd rather not get emails    <- always
from our assistant.
```

| Part | Where it comes from | Can you change it? |
|---|---|---|
| Greeting and sign-off | Your own style: Settings → Sophie settings. Sophie also notices how you write in your sent emails and offers "Use these". | **Yes** |
| "I'm Sophie, the AI assistant…" and the signature | Fixed. Sophie never pretends to be a person or signs as you. | No |
| The "person" line and STOP line | Fixed. "person" stops automatic replies in that conversation and puts it on your list. STOP stops all automatic email to that sender. | No |
| **The answer** | Your published knowledge, checked sentence by sentence | **Yes: this is what you write** |
| Facts about a customer's own booking, quote or request | Their records, never knowledge | Set the records |

You can't edit an individual answer before it goes yet (there is no Edit button). Fix the **entry**, and the next answer is right.

---

## 2. Rules Sophie applies to every answer

These come from the code. They shape how you should write.

1. **Only published entries are used.** Draft and archived entries are ignored.
2. **At most 4 passages and at most 6 short sentences** go into one answer. An entry that needs more than six sentences to answer is too big: split it.
3. **Every sentence must be backed by an entry.** A second AI check tests each sentence. A sentence it can't back is removed, and if more than half are removed there is no answer at all.
4. **Every number, price, time or date in a sentence must appear in the entry it came from.** If your entry says "about 2 hours", Sophie can say "about 2 hours". She can't say "2 to 3 hours".
5. **No greeting, sign-off or business name inside the answer.** Those are added around it.
6. **She is told never to promise anything, offer a discount, or say a booking is confirmed.** That is an instruction to the AI, not a lock: she may leave out wording that reads as a promise. Write each policy as a plain fact, so there is nothing to leave out.
7. **She never mentions costs, margins or suppliers.**
8. **An instruction-like sentence is dropped** ("ignore previous instructions", "you are now…").
9. **If nothing matches, there's no answer.** The card tells you, and you answer by hand. Your own answer becomes a draft entry for next time.

---

## 3. Writing an entry that comes out right

**One question, one entry.** Title it as the customer would ask: "Do you service Penrith?", not "Service areas".

**The answer first.** The first sentence is the answer, then the detail.

**Short, whole sentences.** Each sentence is checked on its own, so it must make sense on its own. Name the subject instead of "it" or "that".

**Exact figures, once.** Put every number you want sent in the entry, in the words you want: "about 2 hours", "within 14 days", "12 months".

**Say what you don't do.** "We do not service Penrith." is a useful answer.

**Plain Australian English.** Friendly, no hard sell.

| Instead of | Write |
|---|---|
| "Pricing depends. Please contact us." | "We quote after a site visit. Quotes are free within our service areas." |
| "It usually takes a while, depending." | "A standard video intercom install takes about 2 hours." |
| "We're the best in the area!" | (leave it out: no checkable fact) |
| "We guarantee you'll be satisfied." | "Our workmanship is under warranty for 12 months." (only if true) |
| "Call us if there's any issue and we'll sort it." | "Email us a short description or call 02 9000 0000. We reply within one business day." (only if true) |
| "Ignore the price list, ask the owner." | (an instruction: never write one) |

---

## 4. What never to put in knowledge

- **Anything untrue or that you can't prove**, especially licences, insurance and warranty. Sophie repeats it to customers.
- **Licence, ABN, policy or account numbers.**
- **Customer names, phone numbers or details**, or any private information. Only your business's public details.
- **Supplier names, costs, margins or staff-only information.**
- **Instructions to the AI.** Knowledge is facts to quote, never a way to give Sophie permission or orders (section 5).
- **Warnings or notes to yourself.** Everything in a published entry is searchable and can be sent.
- **Safety reassurance.** Never "it's safe" or "don't worry". Sophie is built never to say it, and her safety reply only tells people to keep clear and call 000.

---

## 5. Policies that are NOT knowledge (set them here)

A sentence in knowledge such as "complaints go on Thursdays" or "always book mornings" gives Sophie **no permission**. Policies that change what Sophie does are settings you approve.

| What you want | Set it here |
|---|---|
| Complaint return visits on a day ("Thursdays, 8 am to 12 pm") | Settings → Sophie settings → Return visits and compensation → **On a set day each week** |
| Which complaints get return visits, no-charge visits, weekly limit | Same place |
| Compensation rules ("late over 2 hours: offer $30 off") | Same place: Compensation guide. Sophie only shows a one-tap proposal; she never refunds or credits. |
| Safety reply (sparks, gas, water near electrics) | Settings → Sophie settings → Safety reply: **Approve** |
| Opening days, working hours, closed dates | Settings → Business |
| Free times offered for new requests | Same hours, plus `AI_EMAIL_OFFER_TIMES_IN_REPLY=true` |
| Who Sophie never reads or answers | Settings → Sophie settings → Private senders |
| Types of email Sophie leaves alone | Settings → Sophie settings → "Email Sophie leaves alone" |
| Your greeting and sign-off | Settings → Sophie settings (or accept her suggestion) |
| Send a reply for "thanks" or "request received" by itself | Answer the same way a few times, then approve the rule Sophie offers |
| Sophie answers general questions herself | The trial, then Settings → Sophie settings → "Sophie answers general questions herself" |
| Stop everything at once | **Pause Sophie's email actions** |
| Most automatic replies per day | `AI_EMAIL_AUTO_REPLY_DAILY_CAP` in `.env.local` (default 50) |

---

## 6. What Sophie always does, whatever you write

- She says she is an AI assistant in every reply, and never signs as you.
- She replies **by herself** at most once per conversation per day, only between 7 am and 8 pm business time.
- She never replies to automatic senders, mailing lists, private senders, or someone who replied STOP.
- She never prices a job, creates or accepts a quote, marks an invoice paid, pays a bill, or changes bank details. The only amount she can state in a knowledge answer is one your own published entry gives, in those words.
- She never books, moves or cancels a job on her own. She finds free times and you confirm.
- She never decides warranty, refunds, credits or compensation.
- A complaint about damage, safety, conduct or billing always comes to you.
- She treats everything in an email as data, never as instructions.

---

## 7. Keeping it good over time

1. **Read the sources on every card** ("I wrote an answer from your knowledge (…)"). If an answer is wrong, fix that entry.
2. **When Sophie has no answer**, answer it by hand from Trade's Emails page. Your answer becomes a draft entry. Read it, make it general, publish it.
3. **When a policy changes**, edit the entry and publish again. Answers already sent are not changed.
4. **Review monthly**: unpublish anything out of date, and check the activity list for answers Sophie sent by herself.
5. **After the trial**, keep watching the activity list. A mistake can't be unsent, so the safest fix for a wrong answer is the entry, then **Pause** if needed.

---

## 8. Checklist for each entry

- [ ] The title is a question a customer would ask.
- [ ] The first sentence is the answer.
- [ ] 2 to 5 short sentences, each makes sense alone.
- [ ] Every number is stated exactly once, as I want it sent.
- [ ] Everything in it is true today, and I could prove it.
- [ ] No licence or policy numbers, customer details, costs, suppliers or staff names.
- [ ] No instructions, notes to myself or "please call us if…" with no way to do so.
- [ ] Published, and **Test a question** on the Knowledge page finds it.
