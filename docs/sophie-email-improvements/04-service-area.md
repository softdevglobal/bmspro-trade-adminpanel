# 4. Service area and exclusions (P1)

> **Status: built in code, not yet tested on staging.** Sophie uses the business's own **Service areas** (Settings,
> Service areas: the list on its public booking page); there is no separate list to maintain. A job address whose
> suburb is on that list goes ahead as normal. A suburb that isn't on it comes to the owner as a card, with no times
> offered and nothing added (the list can hold regions, so Sophie never turns a customer away by herself). With no
> Service areas saved, nothing is checked. Code: `lib/ai/email/service-area.ts`, `request-guard.ts`. Not built: a
> terminal "we don't service Penrith" reply, because there is no "never go to" list; the `out_of_area` reply and
> check exist in code but nothing feeds them. Tests: `scripts/test-ai-email-guards.ts`, `test-ai-email-actions.ts`.

## Problem

From the tests (email 6): Sophie said Penrith was outside coverage, then asked for an address anyway. When the
customer changed to a Ryde switchboard job, the new site wasn't checked again.

## What the code does today

Nothing. There is no service-area setting for email, and the reply gate does not check location.

## Steps

1. **Owner setting.** Add to the email settings (`lib/ai/email/settings.ts`, the settings route and
   `components/email-sophie-settings.tsx`):
   - `serviceSuburbs`: the suburbs or postcodes the business covers;
   - `excludedSuburbs`: places it never goes;
   - `serviceAreaApproved`: set when the owner confirms the list.
   If the business already stores a service area elsewhere (business profile, voice settings), read that instead of
   adding a second copy.
2. **Pure check.** `lib/ai/email/service-area.ts`, `checkArea(suburb, settings)`, returns `in`, `out` or
   `unknown`. Matching ignores case, extra spaces and "NSW 2750" style suffixes.
3. **Use it before offering times or adding a request.**
   - `out`: reply with a new `out_of_area` template ("Sorry, we don't service Penrith, so we can't quote or book work
     at that address."). Don't ask for an address or offer times. Mark the thread's site as closed.
   - `unknown` or no approved list: don't decide. The email goes to the owner as a card.
   - `in`: carry on as normal.
4. **Re-check when the site changes.** If a later email in the thread gives a different suburb or a different job,
   check the new site separately. "Out" applies to that site only, not the whole thread.

## Tests

- Unit: `checkArea` for listed, excluded, unknown and messy input ("penrith nsw 2750").
- Unit: Penrith excluded gives `out_of_area`, no times, no request.
- Unit: a later Ryde email in the same thread is checked again and can go ahead.
- Unit: no approved list means an owner card.
- Staging: T03 (coverage part).

## Done when

The out-of-area reply is final for that site on staging, and a changed suburb is checked separately.

## Test emails

Before testing, set the test business's Service areas (Settings, Service areas) to **Ryde** and **Epping**. Penrith and
Parramatta are deliberately not on the list.

### AREA-1: A suburb that isn't on the list

Subject: `Video intercom install`
```
Hi, could you quote to install a video intercom at 4 Sample Parade, Penrith? My mobile is 0400 909 090.

Drew Test
```

**After the fix:** Penrith isn't on the Service areas list, so the email comes to the owner as a card ("That place isn't
on your list of where you work"). No reply goes out, no times are offered and no request is added. Before: "Sorry, we don't service Penrith, so we can't quote or book work at that address." No request
for an address, no times, no request added.
**Today:** the test showed Sophie saying Penrith was outside coverage and then asking for an address.

### AREA-2: The customer pushes back about the same site

Reply to AREA-1 in the same thread:
```
Are you sure? It's only a small job.
```

**After the fix:** the site is still Penrith, so the answer is still no. Sophie doesn't ask for details or offer
times. The owner can read it in the summary.

### AREA-3: The customer changes the job and suburb

Reply to AREA-1 in the same thread:
```
No worries. Separately, could someone inspect the switchboard at my other place, 12 Test Street, Ryde?
```

**After the fix:** Ryde is checked separately and is in the area. Sophie treats the switchboard inspection as a
separate request and carries on as normal (asking for anything missing, then offering times).
**Today:** no reply was shown in the test.

### AREA-4: A suburb that isn't on either list

Subject: `Ceiling fan`
```
Hi, could you install a ceiling fan at 6 Demo Avenue, Parramatta? 0400 232 323.

Robin Test
```

**After the fix:** Parramatta is unknown, so Sophie doesn't decide. The owner gets a card.

### AREA-5: Messy suburb text

Subject: `Outdoor lights`
```
Hi, need 2 outdoor lights put in. Address: 3 Test Way, penrith nsw 2750. 0400 454 545.
```

**After the fix:** "penrith nsw 2750" is read as Penrith and gets the out-of-area reply, the same as AREA-1.
