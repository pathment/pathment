# Absence credits

**What it is:** a paid extra, off for every workspace until Pathment turns it on. Each clan that
enables it gives its mentees a number of free absences per calendar quarter. Once those are used,
each weekly clan review missed without being excused adds a fine. The mentor collects the money
themselves and records that they did. Pathment never takes or holds a payment.

**Why it exists:** a few clients run programs where missing a review has a price. They were keeping
that in a spreadsheet, where a payment was easy to count twice and a correction easy to lose.

## Rules

- **Only an explicit `absent` counts.** Present, excused and *not marked* never do.
- **It counts from the day a clan turns it on**, never before. Turning it off and on again starts a
  new period, so the reviews in between are never charged.
- **24 hours to correct.** Nothing is posted until a review has been finished for
  `CORRECTION_HOURS`, so a wrong mark can be fixed before anybody is told about it.
- **2 free credits a quarter** by default (0 to 4). They belong to the quarter of the *review date*
  and do not carry over.
- **A fine keeps the amount it was created with.** Changing a clan's fine changes later ones only.
- **Everything is per clan:** credits, fine, currency and start date. Somebody in two clans has two
  balances.
- **Amounts are whole minor units** (paisa, cents) in an `INTEGER`. Currencies are never added
  together, on screen, in a total or in one payment.
- **The currency** is guessed from the clan's country, then the mentor's country, then the time
  zone. A mentor may change it while nobody in the clan has an open amount.
- **Excusing a paid absence creates a refund:** a negative open item, settled like any other.
- **Nothing is deleted.** Undoing a payment marks it undone and reopens its items.
- **Nobody handles their own record**, even when they hold both roles.

## Data model

`models/scheduling/AbsenceCredits.js`, migration 173.

| Table | One row is |
| --- | --- |
| `absence_credit_settings` | A clan's rules, and since when they count. **The lock for every money change in that clan.** |
| `absence_charges` | One absence or refund: `covered`, `open`, `settled`, `waived` or `reversed` |
| `absence_settlements` | One payment recorded, with the items it covered. Unique `request_key` |
| `absence_leave_requests` | A mentee asking to miss one coming review |
| `absence_events` | The activity log. Only ever added to |
| `absence_credit_limits` | The highest fine an admin allows, per currency |
| `absence_credit_requests` | How far a workspace's request for the extra has got |

A partial unique index allows one active charge per person per review.

## How a charge is made

`absenceCreditLedgerService._reconcile` compares the marks on finished reviews with the charges
that exist and posts the difference. It runs from `notificationScheduler` (`tick`) and whenever a
mark changes, and running it twice changes nothing. Every path first locks the clan's settings row
(`_withClan`), so two mentors, or a mentor and the scheduler, take turns.

Do not write to `absence_charges` from anywhere else. A payment is refused
(`ABSENCE_CHARGES_CHANGED`) when the total on the mentor's screen is no longer the real one, and a
repeated `requestKey` returns the first payment instead of recording a second.

Notifications go out after the commit. A failed email never undoes a payment.

## Turning it on

1. A mentor presses **Request absence credits** on Clan Review.
2. A workspace admin confirms it in **Settings → Plans**.
3. It appears under **Plan requests** in the platform console. An operator agrees the price, then
   sets the **Absence credits** feature override to *on* for that workspace. The override is the
   only thing that grants access.
4. The mentor's button becomes **Enable credits**, for that clan only.

Removing the override switches every clan off. Open amounts stay and can still be settled.

## API

- **Mentor** `/api/mentor/absence-credits`: view, `request`, `enable`, `disable`, `settings`,
  `people/:menteeId` (+ `settle`, `waive`), `leave/:id/decide`.
- **Mentee** `/api/mentee/absence-credits`: view, `leave`, `leave/:id`.
- **Admin** `/api/admin/absence-credits`: view, `activity`, `limits`,
  `clans/:clanId/people/:menteeId` (+ `settle`, `waive`, `settlements/:id/undo`). Reading needs
  `analytics.view`, money needs `mentee.manage` in that program, limits need workspace admin. Both are
  asked with `programsWhereCan(permission)`, never with "is some kind of admin there".
- **Workspace** `/api/organizations/current/absence-credits`: status, and the admin's answer.
- **Platform** `/api/platform/absence-credits/requests`.

## Frontend

- **Mentor:** Clan Review. `components/absence/MentorAbsenceCredits.tsx` holds the button, the
  drawer (People, Settings) and the leave requests panel.
- **Admin:** Insights → Absence credits (`/admin/absence-credits`): People, Limits, Activity.
- **Mentee:** My support → Absence credits (`/mentee/absence-credits`), and one line on the dashboard.
- `AbsencePersonPanel.tsx` is the one place money is collected or waived, for mentors and admins.

## Edge cases

- Moving a review to another quarter is refused once it has charges (`ABSENCE_REVIEW_CHARGED`).
- Deleting a review reverses its charges; paid ones become refunds.
- Handling a clan's money needs `mentee.manage` **in that clan**. Mentoring it is not enough: core team
  members take attendance, but cannot see amounts, and cannot change a mark or delete a review that was
  already charged (`ABSENCE_ALREADY_CHARGED`).
- Joining a call marks a mentee present only until the review ends. Attendance decides fines, so a late
  `POST /mentee/review/:id/join` changes nothing.
- Starting a call again clears the marks, except absences already charged.
- Every notice carries the id of the **event** it is about. The notifier drops a second notice with the
  same id, so using the charge's or payment's id would silence the follow-ups.
- A clan with open amounts cannot be deleted.
- Somebody who leaves keeps their record, shown as *Left the clan*.
- Selection rounds cannot use it.

## Tests

```bash
cd server && npx jest tests/absence tests/migrations/173 --runInBand
cd client-interface && node --test tests/absence-credits.test.cjs
```

## Related
[Scheduling](scheduling.md) · [Platform console](platform-console.md) · [Notifications & email](notifications-and-email.md)
