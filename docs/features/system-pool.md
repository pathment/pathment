# System Pool (pre-clan selection)

**What it is:** a real pre-clan state for people who are on the platform but not yet in a
clan. Operators put candidates in a pool, give them existing Pathment work (tasks, quizzes,
interviews), review it, score it, shortlist, decide, and only then place the chosen ones
into clans with their mentor team.

**Why it exists:** task assignment assumed every person is a mentee in a clan. Selection
rounds (e.g. 300 candidates → 50 places) happen *before* that. Fake "holding" clans would
corrupt enrollment, progress, analytics and permissions, so the pool is its own state.

## Data model
Migrations `140_candidate_pools` (two tables, one column) and `142_pool_photo` (one column), all additive.
- `CandidatePool` — programme-bound round: status `draft → open → qualifying → reviewing → placing → closed`
  (+ `archivedAt`), `selectionQuota`, `capacity`, dates, `avatarUrl`, versioned `scoringPolicy`
  (`{ version, mode: 'points', difficultyPoints: { easy, medium, hard, expert } }` — the curve a new
  piece of work takes its points from), `reminderPolicy`, `settings`
  (`autoAssignOnActivation`, `waitlistSize`, `targetClanIds`), and
  `workItems` — the pool's work, one entry per piece (`kind`, its own task template `roadmapTaskId`,
  `points`, `required`, `dueAt`, kit `config`, and who it is for: `levels` + `forEveryone`).
  Edited under a row lock.

## Who a piece of work is for
A candidate gets the work aimed at **their** level and nothing else (`poolService.targetsMember`):

| `levels` | `forEveryone` | round has levels | reaches |
| --- | --- | --- | --- |
| `['level-2']` | — | yes | candidates at `level-2` only; a candidate with no level, never |
| `[]` | `true` | yes | everyone, because an admin said so |
| `[]` | falsy | yes | **nobody** — it has not been aimed yet |
| `[]` | — | no | everyone; there is nothing to aim at |

The round's levels are `poolService.levelsFor`: every cohort it draws from (`cohortId` **and**
`settings.autoAddFromCohortIds`) plus any level its candidates actually carry. Reading only
`cohortId` left an intake-fed pool with an empty list, so the work screen never offered the level
picker, every piece was saved aimed at nobody — which used to mean *everyone* — and one candidate
received all three levels' courses at once.

Aiming is changed in place (`PATCH /pools/:id/assignments/:id` with `levels` / `forEveryone`), so
work already handed out is re-aimed rather than cancelled and re-added. Re-aiming does not withdraw
what a candidate already holds; `cancelForMember` does that. Only work aimed at a *different* level
is taken back when a candidate's level changes (`poolService.aimedElsewhere`) — unaimed work is not
"the wrong level", so a course in progress never loses its provider seat to a level edit.
- `PoolMember` — one per (pool, email). `userId` is NULL while only invited. Separate tracks:
  `status` (invited/active/qualifying/reviewing/completed), `decision`
  (selected/waitlisted/not_selected/withdrawn/disqualified), and `placedAt` (set only once enrollment and
  clan membership exist). JSON fields: `details` (names, source, activatedAt), `manualScores`
  (one key, `adjustment`: points added to or taken off their total, with a note),
  `placement` (pending/failed, target clan, error, attempts), `reminders` (each reminder sent).
- `AssignedTask.poolMemberId` — NULL for ordinary work. Partial unique index on
  `(pool_member_id, roadmap_task_id)`: the same work reaches the same member once.
- Shortlists live in `audit_logs`: `POOL_SHORTLIST_GENERATED` (version, fingerprint, policy, quota,
  blockers, full ranking) and `POOL_SELECTION_CONFIRMED` (final outcomes, override reasons). The confirmed
  result is also written onto each `PoolMember` (decision, `scoreComponents`, `totalScore`, `rank`).

## The fence (most important rule)
Pool work must never appear in a clan — before placement, and above all after it.
- `AssignedTask` has a **default scope** `poolMemberId IS NULL`. Every existing query (lists, counts,
  bulk updates, includes) sees ordinary work only. Code that handles pool work opts in with
  `AssignedTask.scope('withPoolWork')` and then authorises itself (ownership, or `canActOnTask`).
- Raw SQL that reads `assigned_tasks` filters explicitly (`cohortService.taskSql`, badge counts,
  standing-clan mirror).
- `authzService.scopeOfAssignedTask` resolves pool work to the **pool's programme**, never a clan.
  `canActOnTask` requires `pool.review` for pool work — a clan mentor never qualifies, and nobody
  reviews their own work.
- The workspace boundary is a hook, not a scope: opting in never crosses workspaces.

## Scoring: points, not percentages
A score is **points earned**, and every point traces to one piece of work.

- Each piece of work is worth a number, set when it is added — defaulted from its difficulty through
  the pool's own curve, and editable per piece afterwards (`PATCH /pools/:id/assignments/:id`).
  Re-pricing applies to work already handed out, and is refused once a selection is confirmed.
- A candidate earns `points × rating ÷ 5` on work whose latest review approved it, the full points
  when approved without a rating, and 0 otherwise. Quiz and interview reviews store their result on
  the same 0–5 rating, so one rule covers every kind of work.
- `manualScores.adjustment` is the only hand-typed number: points on top, or off, for a judgement
  made away from the platform. Always shown on its own line, always with a note, always audited.
- Ranking is by total points; `possible` (what a perfect round is worth) is returned beside it, so a
  total reads without knowing how the pool was set up.
- Blockers: `no_work` (nothing to rank on) and `reviews_outstanding` are hard; a tie at the cutoff
  still blocks until each tied candidate is decided with a reason. Warnings cover missing work and
  required work a candidate was never given.

This replaced a policy of weighted components totalling 100%. That asked an operator to describe one
round twice — as the work they hand out, and again as the percentages it feeds — and the two drifted:
a component with no work behind it scored everybody 0 and blocked the shortlist, and the number a
candidate earned for a project could not be read off the project. Older pools keep whatever
`components` they stored; scoring ignores it.

## Backend
- **Services:** `poolService` (pools, transitions, dashboard, history, the points curve),
  `poolMemberService` (import/invite/applications/withdraw/disqualify/adjustment/activation),
  `poolTaskService` (work, bulk roadmap steps, re-pricing, idempotent assignment to everybody or to
  one person), `poolReviewService` (queue, review via `submissionService`), `poolScoringService`
  (scores, shortlist, confirm, decisions), `poolPlacementService` (preview, plan, idempotent
  placement via `clanService.addMember`), `poolReminderService` (hourly, from
  `notificationScheduler`), `poolCandidateService` (self-only reads), `poolAvatarService` (the
  photo, same two-step flow as `clanAvatarService`), `poolWorkEvents` (the shared engine's pool
  hooks).
- **Shared engine reused:** `submissionService.submitTaskWithFiles` / `reviewSubmission`, the quiz and
  interview runners. For pool work: never any points, no streaks/badges/mentor
  stats, no roadmap advance, reviewers (not a mentor) are notified, writes freeze once the pool closes
  or the candidate has a decision.
- **API `/api/pools`** — each route checks a specific permission at the pool's programme:
  `pool.manage` (create/configure/status/photo), `pool.members` (import, invite, applications,
  withdraw, disqualify), `pool.assign` (add work, re-price it, hand it to everybody or to one
  candidate), `pool.review` (queue, review, the hand adjustment), `pool.select` (shortlist, confirm,
  decisions, placement); any pool permission reads.
- **API `/api/candidate`** — self only: pools, tasks, task detail, start, submit.
- **Roles:** `pool_operator` (all five, programme scope), `pool_reviewer` (`pool.review`); `program_admin`
  holds all five. None is admin-tier: `hasPoolAccess` opens Selection pools only.

## Frontend
- **Admin → Admissions → Selection pools** (`/admin/pools`, `/admin/pools/[id]`): Overview,
  Candidates, Work, Review, Scores & shortlist, Placement, Settings, History. Shown to anyone with a
  `pool.*` permission; pool-only roles see nothing else in the admin area.
- **Adding work** (`WorkTab` + `RoadmapStepPicker`): the roadmap is the unit. Open a roadmap, read
  its steps in teaching order, tick several, add them in one request — `POST
  /pools/:id/assignments/from-roadmap`, which reports each step as added, skipped (already there) or
  failed. A step that is a quiz or an interview is shown and explained rather than dropped. The other
  tab writes one custom piece, or hands out a quiz or interview kit. Points are shown and editable
  beside each piece, inline.
- **Handing work out** (`AssignWorkDrawer`) goes both ways: one piece of work → chosen candidates
  (searchable, with avatars, showing who already holds it), or one candidate → chosen pieces of work
  (from their row in Candidates). "Give to everyone" stays one click.
- **Intake → a cohort → select applicants → "Add to pool"**: puts the selected applicants into any open
  pool. One pool can gather applicants from several cohorts, of several programmes — but only programmes
  whose intake the person adding them runs (`intake.manage` there; the pool's own programme always counts).
  A pool has no cohort of its own: selected people are placed in the pool's programme's clans, and their
  enrollment takes the cohort they applied through when it is that programme's. Their applications are not
  changed — Accept & invite and clan placement work as before.
- **The candidate is a learner in pool scope.** There is no separate candidate area: a selection
  pool appears in the learner workspace's scope picker under its own **Selection pool** heading,
  beside any clans they are in, with its photo. Picking it turns `/mentee/dashboard` into their
  round (`PoolQualification`) and `/mentee/tasks` into their qualifying work (`PoolWorkList`); one
  piece opens at `/mentee/tasks/:id?pool=1` (`PoolTaskDetail`), and the quiz and interview runners
  are the mentee ones.

  **It is the same screens, not lookalikes.** `/mentee/tasks` in pool scope is the clan task screen
  with the round's wording: the four counts, the Active/Approved switch, search and a status filter,
  and `MenteeTaskRow` - one component for a clan task and a round's work alike, because to the person
  doing it they are the same object. The shared `TaskDrawer` and `SubmitTaskDrawer` take a
  `source` (`clan` | `pool`) and read or hand in through the candidate API, so a round never grows a
  second submission form. `/candidate/tasks` therefore returns what a clan task carries - difficulty,
  estimated hours, description, and `points` - where `points` is what the work is WORTH; a candidate
  is never shown their score or their rank.

  In pool scope the nav keeps only This Week, Tasks and Settings: progress, meetings, roadblocks,
  the community and messages are all about a mentor, a roadmap or a cohort that does not exist until
  placement. Settings drops Skills and Learning preferences for the same reason — both write to a
  mentee profile that is created when somebody is placed. `RoleGuard permitCandidates` lets them in
  (`candidate` is not a portal role), and `OnboardingGuard` does not walk a pool-only candidate
  through the learner onboarding.

  The scope lives in one place (`ClanContext.menteeScope`, a clan id or `pool:<id>`), but a pool is
  never passed off as a clan: `menteeActiveClanId` is empty in pool scope and the `X-Active-Clan`
  header is omitted, because the server drops a non-uuid and then answers as if no clan had been
  chosen, which for a learner in more than one clan is a 400. For the same reason the learner home
  waits for `useMenteeScope().loading` before choosing which screen to render, rather than opening
  the clan home and swapping it out.

  `/candidate/*` remains as redirects, because notifications sent before the move carry those URLs
  in `action_url` for as long as the account lives.

## Role flows
- **Operator:** create pool → set scoring and reminders → add candidates (CSV/emails/applications) →
  add work (linked to score components) → watch the dashboard → generate shortlist → resolve ties /
  missing reviews → confirm → plan placement → place (retry failures).
- **Reviewer:** Review tab → open a submission → rate 0–5 (the score input) + approve or request
  changes; enter hand scores for `manual` components.
- **Candidate:** invitation → register (a candidate account, no mentee profile) → My qualification →
  hand in work / take quizzes and interviews → read feedback, resubmit → see the outcome → after
  placement, the mentee portal.
- **Mentor:** hears only when a selected candidate is placed in their clan.

## Rules & edge cases
- Pool membership never creates an enrollment or clan membership; placement does, through the
  normal path, and is what creates the mentee profile.
- Activation links pool memberships **by email**: registering through *any* invitation to that
  address activates them (one active invitation per email is a database rule).
- Score = Σ component score × weight. Reviewed work: latest approved rating × 20. Unreviewed
  submissions block confirmation; missing work scores 0 (warned).
- A tie at the cutoff blocks confirmation until every tied candidate is decided with a reason; every
  change to a proposed outcome needs a reason; all decisions are audited against the pool.
- Placement locks the clan row and checks capacity (`maxMentees`) and an active lead mentor; a
  failure marks only that person `failed`. Retrying never duplicates enrollments or memberships.
- Reminders stop at send time when work is handed in, the candidate exits or is decided, or the
  pool closes. Invitation reminders reissue the link (only its hash is stored).
- **Deleting a round** (`intakeDeletionService`) is previewed, then typed, then transactional. It
  refuses a round whose candidates were placed into a clan unless `force` is passed, and the audit
  log records a forced delete as forced. The order is written out because the foreign keys do not
  cascade usefully: `assigned_tasks`, `task_submissions`, `task_feedback` and `clan_memberships`
  are SET NULL (they would survive pointing at nothing), `user_badges` is RESTRICT and `blockers`
  and `delay_events` are NO ACTION. People keep their accounts; anybody already placed keeps the
  clan and enrollment they were placed into.
- **One shape of round.** A `CandidatePool` can no longer be created: the Selection pools screen
  makes rounds only, making an intake offers it a round, and `/admin/pools/<id>` redirects to the
  round a migrated pool became. The old admin screens are deleted. What remains of the pool code
  serves the round (`poolService`, `poolCandidateService`, `poolPlacementService`, `poolWorkEvents`,
  `poolAutomationService`) or is dead weight waiting on its own change.
- A round has **mentors** on its own screen (Manage round → Mentors), which are the clan's mentor
  roster read and written through the ordinary clan endpoints — one roster, not two.
- **Deadlines are per person**: each step carries "due N days after it is handed out", counted from
  the moment that candidate joined, so a late arrival gets the same window as an early one. Work by
  level shows those days per step. `extendEveryone` adds the same number of days to every open
  deadline in the round (or one level's), leaving finished work alone, so "everybody gets another
  week" is one action rather than a trip through the roster.
- **Only an accepted applicant is auto-added from an intake**, in either shape of round. A settled
  level is not permission to join; it only chooses the work. See
  [intake-and-assessments.md](intake-and-assessments.md) for the three gated entry points and what
  now triggers the join.

## The round as a clan (`Clan.kind = 'pool'`)

Everything above describes the `CandidatePool` round. It is being replaced by a round that is a
**clan**, because a selection round already is one — mentors, members, work, review and a group
chat — and rebuilding all of that is why bugs kept landing here that clans never had. Both shapes
run side by side until the live rounds are migrated; then the old one goes.

| | `CandidatePool` round | clan round |
| --- | --- | --- |
| The round | `candidate_pools` row | `clans` row, `kind = 'pool'` (migration 160) |
| Who is in it | `PoolMember` | `ClanMembership` + a `PoolMember` **selection record** (migration 162) |
| What the work is | `pool.workItems` JSONB | `clan.levelRules` → roadmap steps (`poolClanService.workItems`) |
| The terms | columns on the pool | `clan.selectionSettings` — quota, waitlist, curve, deadline, target clans |
| Its tasks | `AssignedTask.poolMemberId` | `AssignedTask.clanId` |
| Fed by an intake | `settings.autoAddFromCohortIds` | `cohorts.pool_clan_id` (migration 161) |
| Shortlists | audit snapshots on `CandidatePool` | the same snapshots on `Clan` |
| Moving across | — | migration `163_live_rounds_become_clans` (idempotent, `--dry-run`, reversible) |
| Scoring | `poolScoringService` | `poolClanSelectionService` |
| Placement | `poolPlacementService` | the same service — a round is resolved to the few facts it needs |

- **The arithmetic is shared.** `selectionMath` holds what a piece of work is worth, what blocks a
  shortlist, how a tie is handled and the fingerprint. Both services call it, so two rounds running
  side by side rank identical work identically.
- **`PoolMember` survives on purpose.** It is the selection record — decision, reason, confirmed
  score, rank, placement attempt — none of which belongs on a clan membership. It points at the
  clan (`clan_id`) and the membership (`clan_membership_id`), and `pool_id` is nullable.
- **Points come from difficulty, through the round's curve** (`poolClanService.pointsOf`),
  deliberately not from `RoadmapTask.pointsBase`, which defaults to 10 on every step and would make
  the curve a setting that silently did nothing.
- **A level either has a rule or it does not.** No rule means no work and no email — the opposite
  of the old round's empty `levels` list, which read as "everyone".
- **Endpoints** live under the clan: `/api/clans/:id/selection/*`, each checked with the `pool.*`
  permission it needs at the clan's programme (`routes/clans.js`). The roster, the work, the review
  and the chat are the clan's own endpoints, which is the whole point. The rounds themselves are
  listed and created at `/api/pools/rounds`, so both kinds appear in one place.

### The screens

A round is managed in the same place as a pool — **Selection pools** — and at
`/admin/pools/rounds/[id]`, which is deliberately the same page as a pool's: the same header, the
same three tabs (Overview, Candidates, Selection) and the same Manage drawer.

- **Selection is literally the same component.** `SelectionTab` takes a round (`{ id, scope, quota,
  closed, members }`) and an `api`, so it serves both kinds. `scope` is the first segment of its
  query keys, so invalidating one kind never refetches the other's screens.
  `tests/one-selection-screen.test.cjs` pins that arrangement.
- **Candidates is clan review.** The tab renders `components/mentor/ClanReview.tsx`, the very
  component `/mentor/review` renders, pinned to the round: `PinnedClanScope` hands it the round as
  its one clan, and `pinPortalScope('mentor', roundId)` makes its requests ask as a mentor of that
  clan. Stepping through candidates, Assign a task, reviewing hand-ins, attendance and notes are
  therefore exactly what a mentor has. Clan review is built on the clans you mentor, so
  `authzService.roundUnderReview` counts anybody who may `pool.review` the round as its mentor —
  only for a request that asks as a mentor of that round, only for the caller themselves. The
  admin never joins the round's mentor team to see it.
- **Work by level** (Manage round) gives each level any number of pieces of work through the
  mentor's own Assign a task drawer (`AssignTaskDrawer` with `forLevel`): steps picked from a
  programme roadmap (`addLevelSteps`, a rule pointing at that roadmap and the chosen steps, never
  a copy) or a piece written there (`addWork`, appended to the round's own roadmap for the level,
  a rule marked `own`). A level can therefore hold several rules. Everything added reaches
  everybody at the level at once and anybody who joins at it later, and every step is scored.
  Written work is limited to types a roadmap step can carry by itself (no quiz, interview, course
  or group discussion, which need per-assignment setup). Removing a picked step drops it from
  that level's rule and never deletes it from the programme roadmap. A level with no work gives
  its candidates nothing and tells them nothing.
- **A course as level work.** Work by level offers the Course type when Edorax is connected. It is
  a `course` step on the round's own roadmap, with the Edorax course id kept on the level's rule
  (`courses: { stepId: courseId }`, since a step cannot carry one). Whenever a candidate is given
  that step — the work being added, their level being set, joining at the level —
  `poolClanService._enrollCourses` enrols them on Edorax against the task. A refused enrolment
  cancels that task, so the next pass tries again.
- **The level on the candidate card.** In the round's clan review the "New mentee" badge is the
  candidate's level, as a picker; changing it hands out that level's work at once. Pause, Work
  history across clans and Move to another clan are not offered on a round.
- **Selection** (`RoundSelection`): criteria live in Manage round → Selection & settings
  (`selectionSettings.criteria`: minimum score % and minimum work-approved %). The tab lists every
  candidate with work done % and score %, whether they meet the criteria, and their decision;
  filter by level, criteria and decision. Tick people to Select / Waitlist / Not selected /
  Undecide (`POST /clans/:id/selection/decide`, no shortlist needed), or Select everyone who meets
  the criteria. **Move to clan** (`POST /clans/:id/selection/move`) selects anybody not yet
  selected and places them into the chosen clan through the ordinary placement, one person at a
  time; a full clan or one with no lead mentor fails that person only.
- **Any programme's clans.** Both the settings ("Clans to place into", `RoundClanTargets`) and the
  move drawer open on the round's own programme and its active clans, with a programme menu
  (`ProgramPicker`) and the shared `ClanBoard` filters (cohort / standing, status, availability).
  `GET /clans/:id/selection/destinations?programId=` answers with the programmes the caller may
  place into, one programme's clans, and the clans already chosen. `targetClanIds` may span
  programmes. Suggestions come from the chosen clans, else the programme's cohort clans, else its
  standing ones; a hand-picked clan is kept when the programme on screen changes.
  - A cohort clan enrolls the person in the **clan's** programme, never the round's, and takes the
    intake's cohort only when both are the same programme. A standing clan enrolls nobody
    (`placedEnrollmentId` stays null); it gives a membership and a mentee profile.
  - Another programme needs `pool.select` **there** (`authzService.programsWhere`): checked when the
    clan is saved, before a move selects anybody, and again as each person is placed.
- **Clan review on a round** leaves out what a round does not have: no dated session, Finish,
  History, Schedule, live meeting, attendance, day plan or session tallies. The roster, search,
  each candidate's work, Assign, reviewing, the quick note and roadblocks stay.
- What a clan already does is **not** rebuilt: the mentors, the roster, the group chat and
  reviewing handed-in work are the clan's own screens, linked to from here.

### A candidate's own side

- A round is **not** one of their clans. `getMembershipsForUser` holds back a pool clan's *mentee*
  memberships (a mentor's are kept — reviewing a round is the same job), because the clan home is
  built on an enrollment a candidate does not have. It is a round in the learner workspace, which
  `useMenteeScope` already has a scope for, and `poolCandidateService` fills from both shapes.
- They can **ask for more time** on their work: the clan's own `FrictionPanel`, with only the
  extension action, because a roadblock or a delay feeds the fairness read on programme progress
  that a candidate has not got yet. `POST /submissions/:taskId/extension` names `candidate`
  alongside `mentee` for that reason; ownership is still checked in the service.
- An extension request **is a submission row**, so the two are told apart on every screen that
  lists them — otherwise "asked for five more days" reads as a hand-in.

### Waiting to sign up
An applicant accepted through the intake a round is fed by joins the round only once they have an
account (`poolAutomationService.placeAcceptedForUser`, on register or invite acceptance). Until
then they are an accepted application and an email, not a member, so the roster cannot show
them. `roundSignUpService` lists them for the round: accepted applications of the round's
intake with no account anywhere, minus anyone accepted straight into another clan, with each
invitation's state (`pending`, `expiring_soon` within 3 days, `expired`, `revoked`, `not_sent`)
and days left.

- `GET /clans/:id/selection/awaiting-sign-up` (any `pool.*`): the list and a summary. The
  summary is also on the round's detail as `awaitingSignUp`.
- `POST /clans/:id/selection/awaiting-sign-up/resend` (`pool.members`), body
  `{ applicationIds? }`: sends the invitation again through
  `applicationService.acceptApplication(…, { resend: true })`, the intake's own resend, so an
  expired link is replaced. Ids the round is not waiting on are skipped, never mailed.
- The round page shows a banner above its tabs (amber when an invitation has expired or
  expires within 3 days) and a **Waiting to sign up** tab with a countdown per person and
  Send again (one, or all, after a confirmation). Nobody is placed from here.

## Related
[Intake & Assessments](./intake-and-assessments.md) · [Roadmaps & Tasks](./roadmaps-and-tasks.md) ·
[Authorization](./authorization-rbac.md) · [Programs, Cohorts & Clans](./programs-cohorts-clans.md) ·
[Notifications](./notifications-and-email.md)
