# 9. Owner decisions before the pilot

> **Status: built in code, not yet tested on staging.** Settings, Sophie, "Before Sophie acts on her own" lists ten items,
> and **nothing in it is ticked by hand**. Each one is read from where the information really lives:
> - From the business's own settings and profile: Service areas (Settings, Service areas), the business name, a phone
>   number that can be quoted, and working hours.
> - From the business's **published knowledge**, which is where Sophie reads her answers: services (including whether
>   solar is offered), site inspection fees, pricing from photos, supplied fittings, urgent contact, and holiday rules
>   (`lib/ai/email/knowledge-coverage.ts`, a plain-words check of the published entries). To tick one, the owner adds it
>   to Knowledge and publishes it.
> - The business's own details (name, phone, email, address, service areas, hours, and its active services) are put into
>   Knowledge automatically as "Business facts" and "Service descriptions", and published when first generated
>   (`lib/ai/rag/ingest.ts`). They are refreshed when Settings, Sophie is opened; an entry the owner already has as a draft
>   or archived is left as it is.
> - "How replies show your business" starts from the business profile (name and phone); the owner can change any line.
>   A line left the same as the profile keeps following the profile.
> Until every item is in place, the two switches that let Sophie act alone ("answers general questions herself",
> "books requests from conversations") can't be turned on, in the page and on the server (409 with what is missing).
> Draft mode, where the owner sends every reply, is never held up. A developer can set
> `AI_EMAIL_SKIP_PILOT_CHECKLIST=true` to try the switches without it (never for a pilot).
> Limit: the check looks for the topic in published entries; it does not prove every question about it is covered. A
> reply that can't find an answer still says it can't confirm it.

Each pilot business confirms these before Sophie replies for it. Sophie never fills a gap with an assumption: if a
setting is missing, she says it needs checking or leaves the email for the owner.

| Setting | Used by | Where it lives |
|---|---|---|
| Service area and exclusions | Step 4 | New email setting (or existing business service area) |
| Services offered, including solar | Step 7 | Business service list / published knowledge |
| Inspection fees | Step 7 | Published knowledge |
| When photo-based pricing is allowed | Step 7 | Published knowledge |
| Customer-supplied fittings | Step 7 | Published knowledge |
| Opening hours and urgent contact hours | Reply gate | Existing working hours |
| Holiday rules | Reply gate, step 5 | Existing calendar / working hours |
| Trading name and sender name | Step 6 | New email identity settings |
| Contact number for replies | Step 6 | New email identity settings |

## Steps

1. **Checklist on the settings page.** Show each item as set or not set, with a link to where it is changed.
2. **Record approval per business.** Store who approved each item and when.
3. **Gate the pilot.** A business can't turn on automatic replies until every item is set and approved. Draft mode
   still works.

## Done when

Every pilot business has every item approved and recorded.
