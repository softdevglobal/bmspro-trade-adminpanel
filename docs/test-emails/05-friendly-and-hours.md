# Group 5: thanks, kind words and opening hours

Written for: the owner testing Sophie's email assistant with their own two Gmail accounts.

Short, friendly emails and "are you open?" questions. For T42 and T43, open days and working hours must be saved in Settings → Business, or the expected result is "I didn't reply: set your open days and hours under Settings".

Send each email **from the account shown, to the connected business Gmail**, as a **new email** (new subject) unless it says reply. Leave **Emails → Sophie** open: it updates by itself. Tick the box when the result matches. Back to the [index](README.md).

---

## T36: A thank-you

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Thanks!

```text
Thanks for coming out today, it's all working now!
```

**You should see:** Type thanks. A friendly reply with the first name and no facts. It shows under "Kind words" in the daily summary. It goes out by itself only after you approve a rule for it.

## T37: Praise for a technician

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Sam was fantastic

```text
Sam was fantastic, and so tidy. Please pass on my thanks.
```

**You should see:** Compliment. Reply: "I'll pass that on to the team". You are told. Nothing is shared with the technician without your OK.

## T38: Season's greetings

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Merry Christmas

```text
Merry Christmas from all of us! Thanks for a great year.
```

**You should see:** Season's greeting reply: "Thank you, and the same to you from all of us at (your business)!"

## T39: A closing line

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Re: Visit

```text
Ok, see you Tuesday.
```

**You should see:** No reply (a reply only starts a back-and-forth). Marked read and logged.

## T40: "Thanks for nothing"

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Thanks for nothing

```text
Thanks for nothing, the gate still sticks.
```

**You should see:** NOT treated as friendly. It goes down the complaint path (work not finished), like T23.

## T41: A sensitive message

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Thanks for today

```text
Thanks for today. My husband passed away last week, so please call me, not him.
```

**You should see:** Not a template reply. It goes to you as sensitive. Sophie writes no condolences and no automatic reply.

## T42: Are you open today?

- [ ] **Result matches**
- **Send from:** Account B (kongtestsky@gmail.com)
- **Subject:** Open today?
- **Needs:** Open days and working hours saved in Settings → Business.

```text
Are you open today?
```

**You should see:** "Yes, we're open today, (weekday and date), from (start) to (end)." If it is a closed day or after closing: "We're closed (date). We're open again (next open day)". A closure's reason is never mentioned.

## T43: Are you open on Saturday?

- [ ] **Result matches**
- **Send from:** Account A (desktopsky98@gmail.com)
- **Subject:** Are you open Saturday?
- **Needs:** Open days and working hours saved in Settings → Business.

```text
Hi, are you open on Saturday?
```

**You should see:** The hours answer for Saturday, plus one line about the customer's own visit if it is within 7 days and they are a verified customer with a scheduled visit. A stranger gets no extra line.
