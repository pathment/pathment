# Absence credits

**What it is:** an optional extra that a mentor turns on for their own clan, with one click. Each clan that
enables it gives its mentees a number of free absences per calendar quarter. Once those are used,
each weekly clan review missed without being excused adds a fine. The mentor collects the money
themselves themselves, directly into their own account, and confirms it here. Pathment never takes or holds a payment. or holds a payment.

**Why it exists:** a few clients run programs where missing a review has a price. They were keeping
that in a spreadsheet, where a payment was easy to count twice and a correction easy to lose.

## Rules

- **Only an explicit `absent` counts.** Present, excused and *not marked* never do.
- **It counts from the day a clan turns it on**, never before. Turning it off and on again starts a
  new period, so the reviews in between are never charged.
- **Earlier absences are added by the mentor, never by themselves.** *Add earlier absences* lists every
  finished review since a chosen date (up to 12 months back) that the clan's credits do not cover. Each
  absent mark becomes one fine at today's amount, and no free credit is used for it, now or later.
  Nothing is written until the mentor has seen each person's total and confirmed it. Each mentee gets
  one email with their dates. Asking again adds only what is new.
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

`models/scheduling/AbsenceCredits.js`, migrations 173 and 174 (payments).

| Table | One row is |
| --- | --- |
| `absence_credit_settings` | A clan's rules, and since when they count. Also where mentees pay: `payment_accounts`, `payment_note`. **The lock for every money change in that clan.** |
| `absence_charges` | One absence or refund: `covered`, `open`, `settled`, `waived` or `reversed` |
| `absence_settlements` | One payment recorded, with the items it covered. Unique `request_key` |
| `absence_payments` | A transfer a mentee says they made: `waiting`, `confirmed`, `rejected`, `withdrawn` or `undone` |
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

## Paying a fine

`absencePaymentService.js`. There is no payment provider: the bank does not tell Pathment anything, so
a person always checks that the money arrived.

1. The mentor adds up to 3 accounts and a note, once per clan (drawer, **Payments**). Only mentees who
   owe a fine in that clan are sent them. Every change is logged with the last four characters of the
   number, and the clan's other handlers are told, because a changed account number is how money
   gets stolen.
2. The mentee sends the money in their own app, then sends the fines it was for, the transaction ID and
   a screenshot. The fines **stay open**.
3. Whoever handles the clan's money gets one notice, compares the two, and confirms or rejects.
   Confirming records an ordinary settlement in the same transaction. Rejecting needs a reason, and
   the mentee can send it again with the same transaction ID.

- One payment per person per clan waits at a time, for fines in one currency.
- A transaction ID works once in a workspace. Spaces, dashes and case are ignored. A rejected or
  withdrawn payment frees it.
- While a payment waits, its fines cannot be collected or waived by hand (`ABSENCE_PAYMENT_WAITING`).
- If one of its absences is excused while it waits, confirming still records everything that was paid
  and posts a refund for that one.
- Undoing the settlement marks the payment `undone` and reopens the fines.
- The screenshot is a **private** image. It is opened through a link that works for 10 minutes, made
  only for that mentee and the people who may confirm it. Never store or log that link.
- Cash still works: the mentor records it by hand, as before.
- The email about a new fine has the amount, the accounts and the steps (`utils/absencePayEmail.js`). The
  bell and the phone only say where to look, and the email says to trust the number in Pathment over any
  other, because an email is easy to fake.

## Turning it on

A mentor presses **Enable credits** on Clan Review. That is all: nobody approves it. It turns on for
that clan only, with the suggested amounts, and the drawer opens so they can change them. The same
drawer (Settings) turns it off again.

The first clan to do this also sets the workspace's `absenceCredits` feature override, which shows
the admin page under Insights. Admins get one notice, and the platform console lists the workspace
under **Plan requests → Using absence credits**.

**An operator can take it away** by setting the override to *off* (or back to *inherit*). Every clan
is switched off, and a mentor cannot turn it on again (`ABSENCE_CREDITS_OFF`) until an operator sets
it to *on*. Open amounts stay and can still be settled.

## API

- **Mentor** `/api/mentor/absence-credits`: view, `enable`, `disable`, `settings`,
  `earlier` (GET previews, POST adds),
  `people/:menteeId` (+ `settle`, `waive`), `leave/:id/decide`, `payment-details`,
  `payments/:id/` (`proof`, `confirm`, `reject`).
- **Mentee** `/api/mentee/absence-credits`: view, `leave`, `leave/:id`, `payments` (multipart, `screenshot`),
  `payments/:id`, `payments/:id/proof`.
- **Admin** `/api/admin/absence-credits`: view, `activity`, `limits`,
  `clans/:clanId/people/:menteeId` (+ `settle`, `waive`, `settlements/:id/undo`,
  `payments/:id/proof`, `confirm`, `reject`). Reading needs
  `analytics.view`, money needs `mentee.manage` in that program, limits need workspace admin. Both are
  asked with `programsWhereCan(permission)`, never with "is some kind of admin there".
- **Workspace** `/api/organizations/current/absence-credits`: status.
- **Platform** `/api/platform/absence-credits/workspaces`: who uses it.

## Frontend

- **Mentor:** Clan Review. `components/absence/MentorAbsenceCredits.tsx` holds the button, the
  drawer (People, Payments, Settings) and the leave requests panel. `AbsencePayments.tsx` is the
  Payments tab and the card used to confirm a payment, here and for admins.
- **Admin:** Insights → Absence credits (`/admin/absence-credits`): People, Limits, Activity.
- **Mentee:** My support → Absence credits (`/mentee/absence-credits`), and one line on the dashboard.
  `PayFines.tsx` shows where to pay and sends the proof.
- `AbsencePersonPanel.tsx` is the one place money is collected by hand or waived, for mentors and admins.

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
- The list holds the **active** mentees, the same people Clan Review shows. Somebody paused is not
  charged and not listed. Anyone paused or gone who still owes stays listed, as *Paused* or *Left the
  clan*, until it is settled. The admin page keeps everybody with a record.
- Selection rounds cannot use it.

## Tests

```bash
cd server && npx jest tests/absence tests/migrations/17 --runInBand
cd client-interface && node --test tests/absence-credits.test.cjs
```

## Related
[Scheduling](scheduling.md) · [Platform console](platform-console.md) · [Notifications & email](notifications-and-email.md)
