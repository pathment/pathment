# Matching & Placement

**What it is:** how a mentee ends up with a mentor. Pathment uses **clan-based placement**
(a mentee joins a clan and inherits its mentor[s]) with optional **AI match suggestions** to
help admins place people well.

**Why it exists:** good mentor↔mentee fit drives outcomes. Placement is mostly structural
(via clans), and AI scoring assists the judgement call rather than replacing it.

## Data model
`MentorMenteeMatch` (mentorId, menteeId, enrollmentId, matchedBy, matchScore, matchReason,
status `pending|active|completed|cancelled`, satisfaction ratings). Placement itself lives
in `ClanMembership` + `Enrollment`. See [DATABASE.md §7](../DATABASE.md).

## Backend
- **`/api/matching`:** `POST /` create a match, `POST /auto-match` auto-match pending (admin / `mentee.manage`), `GET /suggestions/:enrollmentId` AI suggestions, `GET /mentor-levels`, `GET /`, `PATCH /:id/status`, `PATCH /:id/rate` (mentee/mentor/admin submit satisfaction).
- **Service:** `matchingService` builds mentor/mentee payloads and calls `groqService.batchGenerateMatchingScores(...)` (feature `'matching'`, BYO-key resolved - see [AI](./ai-integration.md)); falls back to heuristic scoring if AI is unavailable. Returns ranked mentors with score + reasoning + strengths/concerns.

## Frontend
- **Admin:** `/admin/matching/mentor-assignment` - review AI suggestions and assign; placement also happens at intake **Accept** (choose a clan) and via clan membership.

## Role flows
- **Admin:** opens an enrollment's suggestions → sees ranked mentors (AI score + reasoning) → assigns, or runs auto-match for the pending queue. Most placement is done by choosing a clan at accept time.
- **Mentor:** receives mentees via clan membership; can rate the match.
- **Mentee:** is placed (no self-select); can rate their match.

## Clan suggestions — one set of rules, one look

Every screen that proposes a clan for somebody uses the **same rules** and shows the
**same clan card**:

| Screen | Who | Server | Client |
| --- | --- | --- | --- |
| Intake → *Assign to clans* / *Clans & placement* | accepted applicants (selected, or accepted with no clan) | `clanAssignmentService` | `AssignToClansDrawer` |
| Selection round → *Move to clan* | candidates in the round (selected or not) | `poolPlacementService.preview` (`POST /clans/:id/selection/placement/preview` with `memberIds`) | `RoundSelection` → `MoveToClan` |
| Old candidate pool → *Clan capacity* | selected candidates | `poolPlacementService.preview` | `SelectionTab` |
| Handover pool → *Suggested placements* / *Take them* | mentees a mentor offered on | `handoverPoolService.suggest` / `claimableClans` | `PoolSuggestionsPanel`, `ClaimDrawer` (admin and mentor) |
| Clan change (mentee's own ask, admin decision, mentor transfer) | one mentee | `clanDestinationService.list` | `ClanDestinationPicker` |
| Handover pool → *Move clans* | every mentee of one or more clans, as a group | `clanMoveService.preview` (`suggest` with the group's size and gender) | `MoveClans` (`ClanBoard` pick-one) |

- **Rules:** `server/src/services/clanSuggest.js` (pure; pinned in `tests/unit/clan-suggest.test.js`).
  Never suggested: inactive/archived, full (paused mentees hold a seat), a clan with a
  problem (no lead mentor, closed), their own clan, a clan they are in, one excluded from the
  run, **the other gender's clan**, another level's clan when overflow is off. Then, in
  order: their stated preference → level (theirs, then any-level, then another) → country
  (only when asked) → gender (their clan, then mixed, then one whose *lead* is the other
  gender) → fewest **active** mentees counting the people already proposed in the run →
  mentors who hold reviews → most room → name.
- **Who a clan is for** (`audienceOf`): an admin sets *Girls only / Boys only / Anyone* in the
  clan's settings (stored as a reserved `girls`/`boys` tag — no schema change); otherwise a
  clan whose mentees (≥3 with a known gender) are ≥80% one gender is read as that gender;
  otherwise the lead's gender is only a hint and never a wall. A person's gender comes from
  their account, else their application form.
- **Clan facts:** `server/src/services/clanBoard.js` loads lead, levels, countries, audience,
  attending/paused/seated, seats left and review activity once, for any flow; the flow only
  passes `problemOf`.
- **Client:** `lib/clans/suggest.ts` (words, numbers, order; pinned in
  `tests/one-way-to-suggest-a-clan.test.cjs`) and `components/shared/clan-suggest/` —
  `ClanCard`, `ClanBoard` (summary + cards; read-only, pick-one, or exclude-from-run),
  `PlacementRows` (person → suggested clan, editable), `ClanAudienceField`.

### Move clans (handover pool)

`clan.merge` (role *Clan mover*, programme scope; super admin holds it) moves a whole clan's
mentees — tasks, submissions with attachments, feedback, roadmap progress, daily log,
schedule — into another clan of the same programme, or into a standing clan made on the
spot (`clan.create` too). Same code as `scripts/merge-clans-into-clan.js`:
`clanMergeService.merge`, one transaction per mentee, unfinished work in a live source clan
closed so it is never reviewed twice, frozen cohort sources copied from and left as they
are, the source mentors added as co-mentors unless turned off. It runs in the background
as a `clan_moves` row (migration 170) the screen polls; a row still `running` after 10
minutes reads as `interrupted`. Routes: `/api/handover-pool/clan-moves/*`.

Add a new placement screen by passing people and clans to `clanSuggest.plan` and rendering
`ClanBoard` / `PlacementRows` — not by writing another ranking.

## Rules & edge cases
- AI scoring is **advisory** - a human assigns. If no AI key/connection resolves, heuristic scoring is used so the feature never hard-fails.
- Matching is an org-level admin action, so it uses org-routed AI keys.
- Clan placement is the primary mechanism; explicit `MentorMenteeMatch` rows capture the relationship + satisfaction.

## Related
[Programs, Cohorts & Clans](./programs-cohorts-clans.md) · [Enrollment & Progress](./enrollment-and-progress.md) · [AI Integration](./ai-integration.md)
