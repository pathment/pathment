# Notifications & Email

**What it is:** one orchestrator that delivers events as **in-app notifications** and
**emails (Resend)**, governed by a central **notification matrix** and each user's
**preferences** - preferences are checked before any email is sent.

**Why it exists:** the app generates many events; users must control what reaches their
inbox, important things must still arrive, and transactional security mail must always send.

## Data model
`Notification` (userId, type, title, status `unread|read|archived`, actionUrl). `EmailQueue`
(every send is recorded). `UserSettings.emailNotifications` / `pushNotifications` (per-category
booleans), `quietHours`, `notificationFrequency`. See [DATABASE.md §8, §12](../DATABASE.md).

## Backend
- **Matrix:** `config/notificationMatrix.js` - ~27 events, each with a `preferenceKey` and default channels (in-app / email / chat). It also exports `EMAIL_PREFERENCE_CATEGORIES` (the user-toggleable, non-transactional emailable events, grouped). Includes `cross_clan_assigned` (cover/help) and `new_mentee_in_clan` (fired to a clan's mentors when a mentee is invited to, then joins, their clan). `app_keys_rejected` tells the workspace's owners and admins (bell + email, once per incident) when a connected app such as Edorax refuses its saved keys; it is sent by `externalAppService.markRejected`.
- **Orchestrator:** `notificationOrchestrator.dispatch({ eventKey, recipients, payload })` - creates the in-app `Notification` (+ live socket `notification:new`) and, for the email channel, **enqueues** (never sends inline) **only if** `shouldCreateNotification(settings, key, {checkEmail})` allows **and** notification email is enabled. `isNotificationEmailEnabled()` defaults **on when `RESEND_API_KEY` is set** (Resend Pro), off otherwise; explicit `EMAIL_NOTIFICATION_EMAILS_ENABLED=false` overrides.
- **Dedupe:** `dispatch` skips a recipient who already has a notice of the same `type` about the same entity. When one entity has several notices worth hearing, pass `dedupe.title` so only a repeat of that notice is skipped.
- **Deadline notices** (`notificationScheduler`, hourly): "approaching" covers the 24 hours before a deadline and "passed" the 24 hours after it, each once per task, up to 200 of each per workspace per run. Neither goes to a mentee who already submitted the work or is paused in the task's clan; the mentor still hears that it passed. A task overdue by more than 24 hours is announced only if the person has had no task notice about it at all, so old overdue work is never announced in bulk.
- **Transactional mail** (password reset, email verification, registration/access invite) goes through `emailService.sendEmail` which enqueues + best-effort sends immediately; the worker still owns retries.
- **Email is a DB-backed queue, not Bull/Redis** (migration 052). All mail flows through `emailService.enqueue` → the `email_queue` table → `workers/emailWorker.js` (polls due rows, atomic `FOR UPDATE SKIP LOCKED` claim). Delivery is resilient: **categorised retry + exponential backoff** (transient vs permanent), a **dead-letter** `status='dead'`, **idempotency** (unique key), per-day global + per-recipient rate limits, and a **suppression list** (`suppressed_emails`) fed by the **Resend webhook** (`POST /webhooks/resend`) on hard bounce / complaint — so dead addresses are never mailed again. Admin view + replay at **`/admin/emails`**.
- **Saving prefs:** `PATCH /api/profile/notifications` writes to `emailNotifications` (the field the orchestrator reads - this is what makes the toggles real).

## Frontend
- **Preferences:** shared `components/settings/NotificationPreferencesTab.tsx` (Settings → Notifications, all roles) - **role-aware** per-category email toggles + a master switch; only shows categories that role actually receives, with clear neutral labels. Backed by `lib/config/notificationCategories.ts`.
- **Notification center:** `components/shared/notifications/NotificationsPage.tsx` + the bell drawer - the feed of received notifications (mark read, delete), live via socket.

## Role flows
- **All roles:** the bell shows real-time in-app notifications; Settings → Notifications controls which **emails** you get. Toggling a category genuinely turns its emails on/off.
- Each role only sees the categories relevant to it (e.g. mentor: "a mentee submits work," "ready for sign-off"; mentee: "your submission is reviewed," "a task is assigned to you").

## Rules & edge cases
- **In-app** notifications are always created; **email** is preference-gated (+ master switch + the env enable + the matrix's per-event email flag).
- Only "important" events email (chat/community/nudge are in-app-only by matrix design).
- **Quiet hours** stop phone pushes only. The bell and email still get the notification, and the push is not sent later. They are read on the person's own clock (`user_settings.timezone`) by `utils/quietHours.js`, and saved with `PATCH /api/profile/notifications { quietHours: { enabled, startTime, endTime } }`.
- Phone push has its own per-category switches in `pushNotifications`, set from the mobile app.

## Related
[Messaging](./messaging.md) · [Profile & Settings](./profile-skills-settings.md) · [Authentication](./authentication.md) (transactional mail)
