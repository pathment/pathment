# Roadmaps & Tasks

**What it is:** the execution engine. A **Roadmap** is an ordered set of **RoadmapTasks**
(templates). Handing one out creates **AssignedTasks** for a mentee, who files versioned
**TaskSubmissions**, which the mentor reviews with **TaskFeedback**. Approving a step can
auto-assign the next.

**Why it exists:** structured, reviewable work is the core of mentorship - clear
deliverables, a submit→review loop, and progress that's measurable.

## Data model
`Roadmap` (programId, `isBaseRoadmap`, `source org|local`, `ownerMentorId`, published).
`RoadmapTask` (type reading/video/exercise/project/quiz/assessment/custom…, difficulty,
`taskOrder`, deliverable, acceptanceCriteria, `dueOffsetDays`, `pointsBase`).
`AssignedTask` (roadmapTaskId, menteeId, mentorId, enrollmentId, trackId, status
`assigned→in_progress→submitted→revision_needed→completed|cancelled`, dueDate, pointsAwarded).
`TaskSubmission` (version, text, urls, status, extension fields) + `TaskSubmissionFile`.
`TaskFeedback` (rating, isApproved, decision `approved|approved_notes|changes|rejected`,
inlineFeedback, checkedCriteria). `Track` (per-mentee personal lanes). See [DATABASE.md §7](../DATABASE.md).

## Backend
- **`/api/tasks`** (assign/list/detail/status) and **`/api/submissions`** (submit with files, review). `taskService` + `submissionService` own the logic; `submissionService.reviewSubmission` advances the roadmap on approval, then recomputes enrollment stats.
- **Roadmap authoring:** **org** roadmaps `/api/roadmaps/org` (`roadmap.author`) - the shared library mentors import; **mentor local** roadmaps under `/api/mentor/roadmaps` (build, import from org, **edit** meta + steps, assign to one/many mentees). `GET /api/roadmaps/me` = a mentee's step progress. **Editing steps:** `PUT /api/mentor/roadmaps/:id/steps` (`replaceSteps`) replaces the whole step set in one call - reconciles (update existing by id / add new / delete removed), but **refuses to drop a step already assigned to a mentee**. Imported org roadmaps become local copies, so they're editable too.
- **Tracks (`/api/tracks`):** per-mentee lanes to organize assigned tasks (create, reorder, archive, add tasks).
- Progress is recomputed by `taskService.updateEnrollmentTaskStats` on every assign/submit/review - the **single source of truth** (see [Enrollment & Progress](./enrollment-and-progress.md)).

## Frontend
- **Mentor:** `/mentor/roadmaps` (build / **edit** (same drawer, create-or-edit) / import / chain "Next" / assign), `/mentor/tasks` + `/mentor/tasks/[id]` + `/mentor/tasks/[id]/feedback`, `/mentor/review` (cohort review - assign tasks/roadmaps to many), `/mentor/approvals` (review queue, bulk-approve).
- **Mentee:** `/mentee/tasks` + `/mentee/tasks/[id]` + `/mentee/tasks/[id]/submit` (submit text/links/files, request extension).
- **Admin:** `/admin/roadmaps` (org roadmap library authoring).

## Role flows
- **Admin:** authors the **org roadmap library** (the canonical templates).
- **Mentor:** builds or imports a roadmap, **assigns** it (or single tasks) to mentees; reviews submissions in Approvals/Cohort Review and leaves a decision + feedback (approve / approve-with-notes / request changes / reject); approving advances the mentee to the next step.
- **Mentee:** sees assigned tasks (with deliverable + acceptance criteria), works them, submits (versioned, with files/links), can request an extension; receives feedback and either completes or revises.

## Chaining (auto-progression)
Roadmaps link into a **reusable directed graph** (`roadmap_links`, migration 053) — define
"after A comes B" once on the roadmaps, not per mentee.
- **Author:** mentor Roadmaps page → a card's **"Next"** button → `ChainDrawer` (multi-select).
  One pick = a linear chain; several = a branch. API: `mentorApi.getRoadmapLinks/setRoadmapLinks`
  (`/mentor/roadmaps/:id/links`), admin-org via `/roadmaps/org/:id/links`.
- **Advance:** when a mentee completes a roadmap, `linearRoadmapService._advanceChain` resolves
  the outgoing links — **1 edge + auto on → auto-assign next + notify mentor (`ROADMAP_ADVANCED`);
  several edges or auto off → notify the mentor to pick** (no silent assign). `manualAdvance`
  assigns any roadmap (pick-from-branch / skip).
- **Guardrails:** the graph is a **DAG** (`setNextLinks` rejects self-links/cycles);
  auto-assign is idempotent; `enrollments.auto_advance_roadmaps` (default true) is the per-mentee
  off switch. `condition` on a link is reserved for future score/choice gating.

## Rules & edge cases
- Submissions are **versioned**; feedback attaches to a version; "request changes" bumps a revision.
- Enrollment progress counts **live (non-cancelled) assigned tasks**, never the template - so completion can't falsely read 100%.
- Org vs local roadmaps: org = shared/published library; local = a mentor's own (can be imported from org).
- `dueOffsetDays` makes a step's due date relative to assignment.
- **A course task's daily log is read, not typed.** `task_progress_entries` is one row per task
  per day and is shown in the mentee's drawer, the mentor's review drawer and the round review.
  For a `course` task the work happens on Edorax, which already records the day properly, so
  `courseService.syncDays` fills those rows from
  `GET /integrations/v1/progress/daily` on every course sync: active minutes, the chapters
  finished that day with their scores, and what each sitting was spent on.
  - A synced row carries `source: 'edorax'` (migration 166) and the enrollment in `external_ref`.
    `taskProgressService.log` and `.remove` refuse it: a measured day is a record of what
    happened, not the mentee's account of it, and a mentor reading "48 minutes" must be able to
    tell counted from claimed.
  - A day the mentee typed is **never overwritten**. Ours is not a correction of theirs.
  - A day with time but nothing finished still gets a row — "showed up, finished nothing" is a
    real signal. A day with nothing at all is absent, so a gap stays a gap.
  - Edorax buckets by UTC day and Pathment's manual log by the mentee's own zone. The UTC day is
    kept as given rather than re-bucketed: you cannot re-bucket a daily aggregate without
    inventing numbers. The row says it came from Edorax, so the day it names is Edorax's.
  - Safe before Edorax ships its half: a 404 resolves to no days and the sync is a no-op.

## Related
[Enrollment & Progress](./enrollment-and-progress.md) · [Blockers & Delays](./blockers-and-delays.md) · [Scheduling](./scheduling.md) · [Gamification](./gamification.md) (points from tasks)
