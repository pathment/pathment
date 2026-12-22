/**
 * What a mentee already has of a course, in words, for every place a course
 * can be assigned. Dependency-free so it can be pinned in isolation
 * (tests/course-standing.test.cjs).
 *
 * The server answers `POST /api/courses/:courseId/standing`; this decides how
 * it reads and which answers stop an assignment until the assigner says so.
 */

export type CourseStandingState = 'none' | 'assigned' | 'started' | 'completed' | 'unknown';
export type CourseStandingWhere = 'this_workspace' | 'previous_clan' | 'other_workspace' | 'edorax' | null;

export interface CourseStanding {
  menteeId: string;
  state: CourseStandingState;
  where: CourseStandingWhere;
  progress?: number;
  completedAt?: string | null;
  taskId?: string | null;
  /** For `previous_clan`: the other clan it is assigned in (one they left, or one they are also in). */
  clanName?: string | null;
  /** Only some modules are assigned/finished here, not the whole course. */
  partial?: boolean;
  /** False where assigning again cannot work: a live task here, or another organization's Edorax seat. */
  canForce?: boolean;
  error?: string;
}

export type StandingTone = 'neutral' | 'info' | 'warning' | 'success';

const WHERE: Record<Exclude<CourseStandingWhere, null>, string> = {
  this_workspace: '',
  previous_clan: ' in a previous clan',
  other_workspace: ' in another workspace',
  edorax: ' on Edorax',
};

const dateOf = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : ` ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

/** A short chip ("Completed 12 Nov 2026 · other workspace") and how loud it is. Null = nothing to say. */
export function standingLabel(s: CourseStanding | undefined | null): { label: string; tone: StandingTone } | null {
  if (!s) return null;
  const where = s.where ? WHERE[s.where] : '';
  switch (s.state) {
    case 'completed':
      return { label: `Completed${dateOf(s.completedAt)}${where}`.trim(), tone: 'success' };
    case 'assigned':
      if (s.where === 'previous_clan') {
        return { label: `Assigned in ${s.clanName || 'a previous clan'} · ${s.progress ? `${s.progress}% done` : 'not started'}`, tone: 'warning' };
      }
      return { label: s.partial ? 'Part of this course is already assigned' : `Already assigned${s.progress ? ` · ${s.progress}% done` : ''}`, tone: 'warning' };
    case 'started':
      return { label: `${s.progress ? `${s.progress}% done` : 'Started'}${where}${s.partial ? ' (some modules)' : ''}`, tone: 'info' };
    case 'unknown':
      return s.error ? { label: "Couldn't check", tone: 'neutral' } : null;
    default:
      return null;
  }
}

/**
 * Who stops an assignment until the assigner decides: a course they already
 * finished, or one they already hold here as a whole. Progress elsewhere is
 * shown but does not ask — it carries over, which is the point.
 */
export function needsDecision(s: CourseStanding | undefined | null): boolean {
  return !!s && (s.state === 'completed' || (s.state === 'assigned' && (!s.partial || s.where === 'previous_clan')));
}

/**
 * Of those, who can be given the course again on purpose: one they finished,
 * or one a clan they have since left assigned them (the new task shares their
 * Edorax seat, so their progress carries over).
 */
export function canAssignAgain(s: CourseStanding): boolean {
  if (s.canForce === false) return false;
  return s.state === 'completed' || (s.state === 'assigned' && s.where === 'previous_clan');
}

/** Someone assigned the course in another clan (left, or also in). */
export const fromPreviousClan = (s: CourseStanding | undefined | null) => !!s && s.state === 'assigned' && s.where === 'previous_clan';

/** Split the mentees about to be assigned into: go ahead, ask first (forcible), and cannot be given it. */
export function triage(ids: string[], byId: Record<string, CourseStanding | undefined>) {
  const clear: string[] = [];
  const repeat: string[] = [];
  const blocked: string[] = [];
  for (const id of ids) {
    const s = byId[id];
    if (!needsDecision(s)) clear.push(id);
    else if (canAssignAgain(s as CourseStanding)) repeat.push(id);
    else blocked.push(id);
  }
  return { clear, repeat, blocked };
}
