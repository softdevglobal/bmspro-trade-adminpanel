# What knowledge (RAG) to add so Sophie's email answers work

Written for: the business owner setting up Sophie's email assistant and running [the test plan](../sophie-test-plan-two-mailboxes.md).

This guide says **what to put in the AI knowledge page**, **in which file format**, and **how to check it worked**, so that a general question by email ("Do you service Penrith?") gets a written answer.

Related, longer guides: [How Sophie's AI knowledge (RAG) works](../RAG_HOW_IT_WORKS.md) (the technology) and [Sophie email assistant design](../sophie-email-learning-and-auto-reply.md) (section 8.3a, the answers from knowledge). Ready-to-copy example entries: [sample-business-knowledge.md](sample-business-knowledge.md) (about us, intercoms, areas, call-out fee, emergencies, quotes) and [sample-policies-and-faqs.md](sample-policies-and-faqs.md) (services, warranty, cancelling, payment, quotes, arrival, preparing, licences, photos, renters, complaints, public holidays), both with made-up facts: replace them with yours. How to write good entries and which policies live in Settings: [email-answer-style-guide.md](email-answer-style-guide.md). Every test case with its expected result: [email-rag-test-cases.md](email-rag-test-cases.md).

---

## 1. The short version

1. Sophie answers a general question **only from entries you have published**. No entry, no answer: the card says "I don't have this in your published knowledge".
2. **Type one entry per topic** in the app, or import one small `.md` file per topic. **XML is not supported** (see section 3).
3. One entry per topic. State the facts in the exact words you want a customer to read, including every price, time and area.
4. After adding: **Publish**, wait for indexing, then use **Test a question** on the same page.
5. Anything you leave out, Sophie will not say. Anything you write, she may repeat.

---

## 2. How an email gets an answer

```mermaid
flowchart LR
  E["Customer email<br/>general question"] --> S["Search your published knowledge<br/>by meaning and by words"]
  S --> P{"Found passages?"}
  P -- "no" --> N["No answer. Card: not in your knowledge"]
  P -- "yes" --> W["AI writes the reply<br/>using only those passages"]
  W --> C["Second AI check, sentence by sentence<br/>plus a code check on every price, number and time"]
  C --> K["Card with the answer and its sources<br/>(or sent by Sophie after the trial)"]
```

What this means for what you write:

| Rule in the code | What you must do |
|---|---|
| Only **published** entries are searched (drafts and archived are ignored). | Publish every entry you want used. |
| The search returns the **best 4 passages** within a distance limit (0.6). A passage also matches if it **contains the question's words**. | Use the same words customers use: "call-out fee", "Penrith", "video intercom", "emergency". |
| Every **number, price or time** in the answer must appear in the passage it comes from. | If you want a price or duration sent, write it in the entry. If it is not there, Sophie leaves it out. |
| A sentence the passages do not back is **removed**. If more than half are removed, there is no answer. | Make each fact a clear sentence. Do not rely on Sophie to work things out. |
| Text that reads like an instruction ("ignore previous instructions", "you are now ...", "act as ...") is dropped. | Write facts about the business. Never write instructions to the AI inside an entry. |
| She never promises, offers discounts or confirms a booking. | Put policies in plain words, such as "Quotes are free for work within our areas". She will not add promises of her own. |

---

## 3. Which formats are supported

| You have | Supported? | Notes |
|---|---|---|
| Type it in the app (FAQ, policy, note) | **Yes** | Title 2 to 120 characters. Body 10 to 20,000 characters. The simplest option. |
| **Markdown `.md`** | **Yes (best for files)** | Headings (`##`) become labels on each piece. One file becomes **one entry**, so use one small file per topic. |
| Plain text `.txt` | Yes | |
| **CSV `.csv`** | Yes | Each row is kept on one line: `column: value \| column: value`. Good for service lists and price lists. |
| Excel `.xlsx` | Yes | Each sheet is read; rows stay together. Do not use merged cells for key facts. |
| Word `.docx` | Yes | Tables are read row by row. |
| PowerPoint `.pptx` | Yes | The text of the slides. |
| PDF `.pdf` | Yes, if it has real text | **Scanned PDFs and photos of paper are not supported.** |
| A web page address | Yes | `http` or `https`, up to 2 MB, not private or internal addresses. |
| **XML `.xml`** | **No** | Not accepted. Convert it first (below). |
| JSON, HTML files, old `.doc` `.ppt` `.xls`, images | No | Open and save as `.docx`, `.xlsx` or `.pptx`, or copy the text into `.md`. |

Limits: a file up to **25 MB**. The text read from it is kept up to about **300,000 characters** (about 75 pages).

### If your data is in XML
1. Open the XML in a text editor and look for the readable parts (names, descriptions, prices).
2. Copy that into a `.md` file as headings and sentences, or into a `.csv` (one row per item, with column names).
3. Do **not** upload the tags (`<item>`, `<price>`). They are noise to the search and make answers worse.
4. If the XML is a long list (for example products), a CSV is the best fit: `name,price,notes`.

---

## 4. How to add knowledge (step by step)

The page is **AI → Knowledge** in the dashboard (`/dashboard/ai/knowledge`).

**Type an entry**
1. Click to add an entry, choose **FAQ**, **Policy** or **Note**.
2. Title: the topic, such as "Do we service Penrith?". Body: the answer in your words.
3. Save. It is a **draft**.

**Import a file** (`.md`, `.csv`, `.xlsx`, `.docx`, `.pptx`, `.pdf`, `.txt`). Best for a price list or a long document, not for the short question-and-answer entries. A file becomes one entry, and its topics are cut into pieces of about 1,600 characters, so several short topics in one file can end up in the same piece.
1. Use the import control on the page and choose the file.
2. Choose **what this file is** (products, prices, policies, about us, or other). That line is added to every piece so Sophie knows what the text means.
3. The import creates a **draft** entry.

**Then, for every entry**
1. Open the draft and read the text. Fix anything wrong.
2. If the page shows a warning (flag), read it. Your own **phone number or email address** is flagged as "personal data". If it is your business's number, confirm and continue.
3. **Publish.** Publishing does not cost anything extra and is instant.
4. If an entry says indexing failed, use **Reindex**.
5. Open **Test a question** on the same page and ask the customer's question. You should see the matching entry. If you don't, the answer will not appear in emails either.

You need `OPENAI_API_KEY` in `.env.local`, because the search turns text into numbers (embeddings) with OpenAI's `text-embedding-3-small`.

---

## 5. What to add for the test plan

Each general question in [the test plan](../sophie-test-plan-two-mailboxes.md) needs one published entry. Ready-to-copy wording is in [sample-business-knowledge.md](sample-business-knowledge.md): add **one typed FAQ entry per section** there, and replace the made-up facts with your real ones. Do not import that whole file: it would mix every topic into one entry and index its warning text.

| Test email | It is asking about | Entry to publish | Words the entry must contain |
|---|---|---|---|
| E03 "Do you install video intercoms?" | A service and how long it takes | Video intercoms | "video intercoms", the install time you mean |
| "Do you service Penrith?" | Areas | Service areas | "Penrith" (say yes or no), the areas you do cover |
| "Do you charge a call-out fee?" | A policy | Call-out fee and quotes | "call-out fee", the exact fee or "no fee" |
| "Can someone come on a Sunday emergency?" | Hours and emergencies | Emergencies and weekends | "Sunday", "emergency", what you really do |
| "Do you install solar panels?" (no entry on purpose) | Nothing | **Do not add one** | Used to check that Sophie does **not** answer without knowledge |

### Not knowledge: set these elsewhere
These do **not** use the knowledge page. Writing them into knowledge does nothing: knowledge is facts Sophie may quote, never instructions or permission.

| Test | Set it here |
|---|---|
| E30 and E35 "Are you open?" | Settings → Business: working hours and open days |
| E58 "sparks from the switch" | Settings → Sophie: approve the safety reply |
| E10, E12, E13, E24 about a booking, quote or invoice | Real records for that customer (job, quote, invoice) |
| Complaints E50 and the return-visit times | Settings → Sophie: Return visits and compensation |
| "All complaint visits on Thursdays" | Same place: Times → **On a set day each week** → **Thursday**, then save and approve |
| Free times in the "request received" reply | `AI_EMAIL_OFFER_TIMES_IN_REPLY=true` and your working hours and open days |

---

## 6. How to write an entry that works

**Do**
- One topic per entry, with a clear title: "Service areas", not "Misc".
- Start with the answer: "Yes, we install video intercoms for homes and businesses."
- Say the details a customer asks: how long, what is included, what is not.
- Write numbers exactly as you want them sent: "about 2 hours", "$0".
- Say what you do **not** do ("We do not service Penrith."). A "no" answer is useful.
- Keep each entry short enough to read in one go (a few paragraphs).
- For lists (prices, services) use one line per item: `Item: Video intercom install | Time: about 2 hours`.

**Do not**
- Do not put notes to yourself or warnings in an entry. Everything in a published entry is searchable and can be quoted to a customer.
- Do not paste whole contracts or terms. The search finds long documents poorly, and Sophie quotes only what a passage clearly states.
- Do not put costs, supplier names, margins or other staff-only information. Sophie is told never to mention them, but the safest place for them is **not** in the knowledge.
- Do not put customer names, phone numbers or private details of customers. Only the business's own public details.
- Do not write instructions to the AI.
- Do not leave old policies published. If a price changes, edit the entry and publish again. Answers already sent are not changed.

---

## 6b. Sophie adds drafts from your own replies

You don't have to write every entry up front. When a customer asks something Sophie can't answer and **you reply by hand from Trade's Emails page**, your answer is saved as a knowledge **draft** titled with the question, with the customer's name, phone numbers and the quoted email removed.

1. Open AI → Knowledge and look for new drafts.
2. Read each one. Make it general (it will be sent to other customers), then **Publish**.
3. The next customer with the same question gets your answer.

Nothing is published by itself, and replies typed straight into Gmail aren't seen.

## 7. Checking that it works (before you send the test emails)

1. Publish the entries from section 5.
2. On the knowledge page, open **Test a question** and type: `Do you install video intercoms and how long does it take?` Expect the video intercom entry.
3. Ask `Do you service Penrith?` Expect the service areas entry.
4. Ask `Do you install solar panels?` Expect **no match**.
5. Send the real test email from your Gmail. Within about a minute the card on **Emails → Sophie** should say "I wrote an answer from your knowledge" and list the entry titles it used.

---

## 8. If it does not work

| What you see | Likely cause | Fix |
|---|---|---|
| Card says "I don't have this in your published knowledge" | No published entry matched, **or the email arrived before you published** | Publish an entry that uses the customer's words (section 6), test it with **Test a question**, then send the question again as a new email. An old card is never re-checked. |
| Card says "I couldn't search your knowledge just now" | The search itself failed (index, network or OpenAI key) | Check the knowledge page for an indexing error and the terminal for `[ai/email] knowledge search failed`. |
| Card says "I couldn't write an answer that your published knowledge fully backs" | The answer had a number or fact the entry does not state | Write the missing fact in the entry, or accept that Sophie leaves it out. |
| Test a question finds it, but no email card shows an answer | `AI_EMAIL_GROUNDED_DRAFTS_ENABLED` is not on, or `npm run dev` was not restarted after changing `.env.local` | Check the switches and restart. |
| Entry says indexing failed | A temporary OpenAI or network error | Open the entry and use **Reindex**. |
| The answer includes something old | An old entry is still published | Edit or unpublish it. |
| Email arrives, no card at all | Sorting switch off, or the email arrived before it was switched on | Settings → Sophie → Sophie sorts new email, then send a new email. |

---

## 9. Quick checklist

- [ ] `OPENAI_API_KEY` is set.
- [ ] Entries for video intercoms, service areas, call-out fee and emergencies are **published**.
- [ ] **Test a question** finds each one.
- [ ] No entry for solar panels (the "not covered" test).
- [ ] No private customer details, costs or instructions in any entry.
- [ ] `AI_EMAIL_GROUNDED_DRAFTS_ENABLED=true`, restart done.
