# Intake & Assessments

**What it is:** the self-serve admissions pipeline - a public program catalog, shareable
cohort apply links, applications with admin review, admin-built assessments of any type, and
the accept → invite → register → placement flow. Whatever's collected up front **carries
forward** so the mentee never re-types it.

**Why it exists:** intake used to be spreadsheets + Forms + manual invites. This turns
"recruit → assess → place" into one structured, idempotent flow.

## Data model
`Cohort` (a program's intake season; `status planning→open→closed→running→completed`, plus
`publicSlug`, `publicEnabled`, apply window/cap, `intakeFormSchema`, `assessmentId`,
`assessmentRequired`). `Application` (free-form `responses` JSONB, `status`, `assessmentScore`,
`accessTokenHash` magic-link, `inviteId`, `userId`). `Assessment` + `AssessmentQuestion`
(mcq / multi_select / short_text / long_text / file_upload / external_link) +
`AssessmentSubmission` (answers, auto/manual/total score). `RegistrationInvite` carries the
placement. See migration 031/043.

## Backend
- **Public (`/api/public`, no auth):** `GET /programs`, `GET /programs/:id`, `GET /cohorts/:slug` (apply info), `POST /cohorts/:slug/apply`, `GET /applications/:token` (status + sanitized assessment), `POST /applications/:token/assessment`, `POST /applications/:token/upload`. `GET /assessment-preview/:token` (a shared, read-only assessment preview: the applicant's view, only while the admin keeps it switched on).
- **Admin intake (`/api/intake`, `intake.manage`):** cohort CRUD, `public-link` enable/disable, `clone-intake`, get-or-create `assessment`, application list/import/detail/accept/reject, `assessment-submissions/:id/grade`.
- **Assessment authoring (`/api/assessments`, `assessment.author`):** CRUD + `PUT /:id/questions` + `PUT /:id/preview-share` (`{ enabled, regenerate }`: switch the outside-Pathment preview link on/off, or replace it; migration 169).
- **Services:** `publicIntakeService` (catalog, apply, magic-link, auto-grade), `assessmentService` (authoring + grading + sanitize), `cohortIntakeService` (cohorts, public link, clone), `applicationService` (review, accept). Auto-grades MCQs on submit; correct answers are never sent to applicants. Carry-forward: `config/intakeProfileFields.js` maps application answers → User/MenteeProfile at register, auto-completing onboarding.

## Frontend
- **Public:** `app/(public)/programs` (catalog), `/programs/[id]`, `/apply/[slug]` (form builder fields), `/apply/status/[token]` (status + assessment runner, all question types incl. file upload).
- **Admin:** `/admin/cohorts` + `/admin/cohorts/[id]` (public-link panel, form builder, attach/create assessment, applicant review with submission + grading, live preview); `/admin/assessments` + `/admin/assessments/[id]` (assessment library + builder, with Preview, Import / export JSON and Share); `/w/<workspace>/assessment-preview/[token]` (the shared preview, no login: the applicant's own `AssessmentRunner` in `preview` mode, so nothing is saved, sent or proctored).

## Role flows
- **Applicant (no account):** browse `/programs` or open a cohort link → fill the form (name/email + admin-configured fields) → get an emailed magic link → take the assessment if required → track status.
- **Admin / Intake manager:** create a cohort → build the application form + attach/create an assessment → enable the public link (or import a CSV) → review applications (see answers + assessment + score) → **Accept** (issues an invite placing them into a program + optional clan) or reject. Can **clone** a previous cohort's setup.
- **Mentee (after accept):** registers via the invite; their intake answers are already on their profile (onboarding pre-filled).

## Rules & edge cases
- A link only accepts applications while the cohort is `open`, inside its window, and under its cap.
- One application per (cohort, email); re-applying resumes a pending one; decided ones are locked.
- An email that already has a Pathment account applies like any other: the form is public and
  nobody can know which addresses we hold, so it is never refused at the last step. Accepting
  them issues the same placement invite, but the email says "you're in, sign in and join"
  (`notificationOrchestrator.sendProgramAcceptedEmail`) instead of "set up your account"; opening
  it while signed in places them (`authService.acceptRegistrationInvite`).
- MCQ/multi-select auto-grade; text/file/link need manual grading; `assessmentScore` mirrors onto the application.
- Levels: `selfSelectedLevel` is what the applicant picked and never changes; `level` is what they
  are treated as and is overwritten by the automatic review; `recommendedLevel` is the review's own
  answer. The review is decided on the self-selected value, never on its own previous output, and it
  is skipped when the evidence behind the last run is unchanged (`levelEvidence.fingerprint`) — a
  re-rolled level swaps the candidate's level-targeted pool work and emails them about it.
- The standalone Assessments library lets you reuse an assessment across cohorts.
- **No camera or microphone is not a dead end.** A video or audio question may be answered by
  TYPING instead unless its `config.allowTyped` is `false` (only a "no" is stored; the builder's
  checkbox is on by default). One rule, `proctoring/rules.typedAllowed`, drives the server:
  `validateAnswers` accepts the typed text, `startAssessment` only demands the `video` capability
  for a video question that must be recorded, and `_answerText` lets the AI read the typed text.
  The client mirror is `lib/assessments/recorded.ts`. The runner asks for the camera and the mic
  separately, shows each one's state with a fix (`lib/proctoring/devices.ts`) and a mic level
  meter, and a question it can't record switches to a textarea; the answer carries
  `typedInstead` + `typedReason`, shown to the reviewer as a badge. Proctoring wants a
  camera but does not require one (a missing or broken one is logged as `camera_unavailable` for the
  reviewer; the entire screen share is required), and a question with typing switched off still needs a recording.
- **Slow connections.** Recordings upload in resumable pieces, are recorded smaller on a slow
  line, survive a reload in IndexedDB, and time running out while offline waits for the
  connection (the server finalises at the deadline from what was saved) instead of retrying the
  submit every second. See `client-interface/lib/proctoring/README.md`.
- **Acceptance is what lets somebody into a selection round.** Not a settled level: the automatic
  review settles one within seconds of the form being submitted, and reading that as permission is
  how an applicant still marked `under_review` came to be invited by email, given a level's work
  and emailed about that too, before a human had looked at them. `poolAutomationService` requires
  `status === 'accepted'` in all three entry points — `onApplication` (old pools), `backfillCohort`
  and `placeIntoPoolClan` (round-as-a-clan). Acceptance is the ONLY gate: it is a human saying yes
  at the level shown, so `acceptApplication` stamps `levelConfirmedAt`/`levelConfirmedBy` when the
  level was unconfirmed. An accepted applicant with no level is placed with no work; it arrives
  when a level is set. (Placement used to also demand a confirmed level, and an applicant accepted
  while the review disagreed with their pick was never placed and never retried.)
- **`placeIntoPoolClan` is also the repair path** and every caller may replay it. It finishes a
  half-done placement: a bare membership (no level, no `PoolMember`, no work — what registering
  with the round on the invitation leaves) gets its level, selection record and work via
  `poolClanService.afterJoin`. It never re-adds somebody whose round membership was removed
  (`left_the_round`), never touches a decided record, and skips an applicant the admin placed in a
  different clan on accept (`placed_in_a_clan`). Opening an invitation for a clan you are already a
  mentee of is a no-op, not "already a mentee".
- **Attaching a round to an intake** (`poolClanService.attachToIntake`) places everyone the intake has
  already accepted (`placeAcceptedForCohort`); re-attaching sweeps up anyone left behind. Re-accepting
  (or resending) an accepted applicant also re-runs placement. `scripts/place-accepted-into-rounds.js`
  (`--dry` first) heals every workspace at once.
- **A level change reaches a round.** `syncLevelFromApplication` handles both record shapes: an old
  pool's (`poolId`) and a round's (`clanId` → `poolClanService.setMemberLevel`). Reading a round's
  record as a pool's used to crash, so their work never followed the level.
- **An intake with no round:** accepting is the invitation and nothing more. The admin places them
  in a clan from the intake (the clan picked at accept rides on the invitation).
- Accepting therefore has to *do* the joining: `applicationService.acceptApplication` runs
  `processApplication(..., { review: false })`, registration runs
  `poolAutomationService.placeAcceptedForUser` (acceptance emails an invitation, so the account
  usually arrives second), and confirming a level runs `afterLevelSettled` for the accepted
  applicant who was only waiting on one.
- **Deleting an intake** (`intakeDeletionService.deleteCohort`) removes its applications, their
  assessment attempts and the proctoring held on them, and the papers attached to it — not the
  people. An account, an enrollment or a clan membership that came out of the intake survives, and
  the round it fed is detached rather than deleted. It refuses an intake people actually enrolled
  through unless `force` is passed. Always previewed first: nobody confirms a count they have not
  seen.
- **Holding a paper is not the same as having been told about it.** `issueAssessment` must not
  return early on `assignedAssessmentId`: the status page assigns one lazily, so an applicant who
  opened the link in their "application received" email beat the pipeline to it and was never sent
  the assessment at all. The atomic `assessmentInvitedAt` claim is what makes the send run once.

## Proctoring

An intake assessment is a proctoring host like a quiz or an interview
(`assessment_submissions`; see `server/src/proctoring/README.md`). Two gates, and
they are not the same gate:

- **The browser's own**, in `components/apply/AssessmentRunner.tsx`: `startFromSetup`
  refuses to call `start` until a screen share is **live**, and until a camera track actually
  exists where an answer must be filmed. Support is not permission — a browser that *can* share a screen on a page where
  nobody granted it would still declare itself capable.
- **The server's**, in `publicIntakeService.startAssessment`: it reads the capabilities the
  browser declared and refuses with the one that is missing named (`screen` or `video`)
  before any attempt row exists, so no clock starts for a client that cannot be proctored.

The record is append-only on the attempt. Snapshots are stored images and are kept apart
from flags; a snapshot claimed through the plain events endpoint is dropped, because that
would be a flag-shaped hole pointing at any URL the client liked. When the clock runs out
the server closes the attempt and writes its own `time_expired` entry, so the log ends
with a reason rather than mid-sentence, and nothing of the applicant's is accepted after.

A reviewer reads `splitProctorLog`: the snapshots, the flags with counts, and the
interruptions totalled — opens, resumes, time away, time offline, time out of fullscreen —
which is what tells a power cut apart from a second browser. The raw log never leaves the
server.

Leaving never ends the attempt. The applicant is warned each time they come back, with how
long they were away, and the reviewer sees how many times they left, the total and longest
time away, and each leave in the timeline. `startAssessment` returns the count from the stored
log when the link is reopened. An admin can delete an attempt's pictures from the applicant's review
(`DELETE /intake/assessment-submissions/:id/snapshots`); the log stays.

Covered by `server/tests/unit/leaving-an-attempt.test.js`,
`client-interface/tests/leaving-a-proctored-attempt.test.cjs`,
`server/tests/pools/intake-assessment-proctoring.test.js` (12) and
`client-interface/tests/assessment-proctoring-gate.test.cjs` (4).

## When the assessment can be taken

Two optional times on the intake, both typed and shown in the intake's own `timezone` and stored
as exact moments:

| Setting | Column | Meaning |
|---|---|---|
| Assessment opens | `assessment_opens_at` (migration 176) | Before it, the applicant's link shows a countdown |
| Last time to start | `assessment_deadline`, else `apply_closes_at` | Timed: nobody new can start after it, and whoever began keeps their full time. Untimed: the last moment to submit |

One rule, `server/src/utils/assessmentWindow.js`, judged by the server's clock only:

- **Refused early.** Start, draft, submit, upload, proctor events, snapshots and recordings all
  answer `ASSESSMENT_NOT_OPEN` before the opening and `ASSESSMENT_CLOSED` after the last start.
- **The questions are not in the page.** Before the opening, and for a timed or proctored paper
  until the attempt has begun, the status payload holds an outline only (`outlineForApplicant`:
  kinds, sections, no wording or options). `POST …/assessment/start` returns the questions.
- **Changing level cannot restart the clock.** It is refused once a timed or proctored attempt has begun.
- **The countdown** (`AssessmentCountdown.tsx`, `lib/assessments/opening.ts`) runs on the server's
  time carried by a timer that ignores the device clock. At zero it asks for the status again, and
  the start button appears because the server says so. It also asks every two minutes, and after
  sleep, so a time an admin moves reaches a page already open.

Covered by `server/tests/unit/assessment-opening-time.test.js` and
`client-interface/tests/assessment-opening-time.test.cjs`.

## Related
[Authentication](./authentication.md) · [Programs, Cohorts & Clans](./programs-cohorts-clans.md) · [Authorization](./authorization-rbac.md) · [Profile & Settings](./profile-skills-settings.md) (carry-forward target)
