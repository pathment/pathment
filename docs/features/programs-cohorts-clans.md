# Programs, Cohorts & Clans

**What it is:** the org structure everything hangs off. A **Program** is the offering; a
**Cohort** is a season of intake for it; a **Clan** is a mentor-led group of mentees inside
the program; **ClanMembership** records who's in a clan and in what role.

**Why it exists:** mentorship scales by grouping. Instead of 1:1 chaos, mentees are placed
into clans led by mentors, within a program, admitted via a cohort.

## Data model
`Program` (type, status `draft|published|archived`, visibility `private|public`,
enrollments). `Cohort` (intake season - see [Intake](./intake-and-assessments.md)). `Clan`
(programId, leadMentorId, maxMentees, healthStatus). `ClanMembership` (clanId, userId, role
`lead_mentor|co_mentor|mentee|core_team`, status, enrollmentId). `ClanChangeRequest`
(permanent move between clans). `CrossClanAssignment` (temporary cross-clan help:
`cover|specialist|co_mentee_access`, with `status` `pending|active|declined` - only
`active` grants access). See [DATABASE.md §5](../DATABASE.md).

## Backend
- **Programs (`/api/programs`):** list (public sees published+public; admins/creators see all), detail, create/clone (mentor+admin), update (workspace admin, creator, or that program's admin; a program admin cannot change `status` or `visibility`), delete (workspace admin or creator), stats, enrollments.
- **Clans (`/api/clans`):** list, detail, `me/memberships`, `mentor/programs`, `health` + `insights` (`analytics.view`), create (`clan.create`), update + member add/remove (`clan.manage_members` scoped to the clan). `clanService.addMember(clanId,{userId,role})` is how a co-mentor/core-team member is added - and the authz engine derives that person's clan permissions from the membership.
- **Clan requests (`/api/clan-requests`):** change-request create (mentee) + resolve (admin); **cross-clan list/create/remove** gated by `clan.manage_members` *scoped to the target clan* - so admins manage org-wide **and a clan's lead mentor self-serves cover for their own clan**. **Consent-first:** `cross-clan/mine` (the addressee's inbox) + `cross-clan/:id/respond` (accept/decline) - a lead's request is `pending` until the person accepts; an admin-created assignment is `active` at once.

## Frontend
- **Admin:** `/admin/programs/list` + `/admin/programs/[id]`, `/admin/clans`, `/admin/requests` (change requests, cross-clan), `/admin/insights` (clan health/fairness).
- **Mentor:** `/mentor/programs` (+ `[id]`) - programs they run; **`/mentor/clan-team`** - manage their clan's co-mentors/core-team **and request cross-clan cover/specialist help** for their clan (lead mentors only).
- **Mentee:** sees their clan implicitly (via enrollment + community space).

## Program picture
One optional picture per program (`programs.picture_url`, migration 172), on every plan.

- **Who can change it:** anyone holding `program.manage` at org scope or on that program, checked by `programPictureService.canEdit` through `authzService.canInProgram`. That is workspace admins and the program's own admins. The creator of a program and its mentors cannot. `GET /programs/:id` returns the answer as `canEditPicture`; the client only offers the field when it is true.
- **API:** `POST /api/programs/:id/picture` (multipart, field `file`) and `DELETE` on the same path. `PUT /programs/:id` ignores `pictureUrl`, and a cloned program starts without one.
- **Limits:** PNG or JPG read from the file's own bytes, up to 5 MB, at least 256 × 256. The client crops to a 1024 × 1024 square first.
- **No picture is the default.** `ProgramPicture` (`client-interface/components/shared/`) draws the program's initials then, and also when an image fails to load. Use it wherever a screen names a program; do not write a second fallback.
- **In payloads:** `program.pictureUrl`, or `programPictureUrl` where the program is flattened to `programName`. A new endpoint that returns a program's name for display should return this too.
- **Not shown** in emails, certificate files, the public API v1 or the mobile app.

## Role flows
- **Admin:** creates programs, opens cohorts, creates clans, assigns lead mentors, places mentees (via accept/enrollment), resolves clan change requests, and sets up cross-clan help (cover/specialist).
- **Lead mentor:** runs their clan - adds **co-mentors / core-team** on the Clan Team page, **requests cross-clan cover** (e.g. while on leave), renames the clan; reviews/mentors its members. Requesting cover **notifies the person to accept** (in-app + email, `cross_clan_assigned`) and sends **admins an in-app oversight notification** (`/admin/requests?tab=cross`); access is granted only once the person accepts, and the requester is notified of the accept/decline.
- **Covering person:** sees pending requests at the top of their **Clan Team** page (and via the notification) and **accepts or declines**; on accept they gain temporary co-mentor access to that clan until it's removed (they're notified then too).
- **Co-mentor:** mentors within the clan (review tasks, see mentees) but **cannot** change membership.
- **Mentee:** belongs to one clan; can request a clan change (admin resolves).

## Rules & edge cases
- Program `visibility` gates discovery: only published+public programs appear to non-admins / the public catalog.
- Clan roles are the clan-scoped half of [RBAC](./authorization-rbac.md) - membership *is* the grant.
- **Clan change request = permanent move; cross-clan assignment = temporary, revocable help.** Don't confuse them.
- A clan has one lead mentor (`leadMentorId`); the first mentor added becomes lead.

## Related
[Intake & Assessments](./intake-and-assessments.md) · [Enrollment & Progress](./enrollment-and-progress.md) · [Matching & Placement](./matching-and-placement.md) · [Authorization](./authorization-rbac.md)
