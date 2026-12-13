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

## A course in parts, core and optional (migration 167)
A programme can spread one Edorax course over several weeks and leave some modules optional
(Qantara: "Solve the Real Problem" weeks 5–6, "Your Career Brand" weeks 17, 18 and 21).
- **A part = a course task with a module scope.** In the assign drawer, after picking a course, tick
  the modules this task covers. None ticked = the whole course, exactly as before. Modules come
  from `GET /api/courses/:courseId/outline` (Edorax's `/courses/:id/outline`) and are stored on
  `course_enrollments.module_scope` by Edorax's **stable module key**, so a module added later
  (e.g. "Find the real problem") never shifts what a task points at.
- **One seat, many parts.** The first part enrolls on Edorax; later parts for the same mentee share
  that seat (`courseService.enrollAhead` → `shared: true`, no Edorax call). Parts may not overlap,
  and a whole-course task stands alone (`COURSE_MODULE_ALREADY_ASSIGNED` / `COURSE_ALREADY_ASSIGNED`).
  Removing a part keeps the seat for the others; the last part to go releases it.
- **Done when its modules are.** The sync reads Edorax's per-module report; a part completes when
  every module in its scope is `COMPLETED`, and its bar is those modules', not the course's
  (`course_enrollments.module_progress`). Pure rules: `services/courseModuleScope.js`.
- **Core or optional.** `assigned_tasks.is_optional` (drawer: Core / Optional). Optional work is
  shown with an "Optional" chip and can be completed and earn points, but
  `updateEnrollmentTaskStats` leaves it out of task counts and the progress bar.
- **On Edorax, turn on "Each module stands alone"** for a course given out in parts, or its
  sequential lock still makes learners finish earlier modules first. The drawer warns when it is off.
- Pathment has no week or month objects: a "week" is a task with that week's due date.
- Older Edorax with no outline endpoint: the module list is empty and courses assign whole.

## A course the mentee already has
- **Shown before assigning.** `POST /api/courses/:courseId/standing` answers, per mentee: `none`,
  `assigned` (open here), `started` or `completed` — and where: this workspace, another workspace
  (a deliberately unscoped read of that mentee's course rows; only state, progress and date leave
  it), or Edorax itself (`GET /integrations/v1/learners/course-status`, which never names the other
  organisation). The assign drawer shows it as a chip per mentee. Words: `lib/courses/standing.ts`.
- **Never repeated silently.** A finished course is refused with `COURSE_ALREADY_COMPLETED` until the
  assigner says so in the drawer's dialog, which sends `course.force`. The forced task shares the
  finished seat and completes from it on the first sync. A course another Edorax organisation
  holds cannot be forced (`COURSE_ENROLLED_ELSEWHERE`). Selection-pool and round work assign with
  nobody to ask, so they always force (`courseService.enrollForTask`).
- **Earlier progress carries over.** A new course row is never stamped fresh, so the first view
  reads Edorax at once. A whole-course task stores every module in `module_progress` too, and a
  module finished before the task was assigned is marked `doneBefore` ("Done before" on the card).
- **The sync retries what it used to drop.** The worker also picks rows Edorax already calls
  COMPLETED while their task is open (completing it can fail on a read-only clan), and a seat with
  no progress record is looked up by course + learner, not by the task's id.
- **One seat everywhere.** The pool and round paths share an existing seat like the drawer does,
  instead of enrolling again (which re-pointed Edorax's seat at the newer task).

## Related
[Enrollment & Progress](./enrollment-and-progress.md) · [Blockers & Delays](./blockers-and-delays.md) · [Scheduling](./scheduling.md) · [Gamification](./gamification.md) (points from tasks)
