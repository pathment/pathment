/**
 * The title the Assign a task drawer suggests from what the mentor picked, and
 * whether a title on screen should follow a new suggestion. Dependency-free so
 * it can be tested on its own.
 */

/** The names of what is picked in the drawer, per type. Unpicked = absent. */
export type TitleSources = {
  type: string;
  interviewKit?: string | null;
  quiz?: string | null;
  course?: string | null;
  /** The group discussion's scenario title. */
  discussion?: string | null;
  talks?: readonly string[];
  /** Set when the talks came from a playlist. */
  playlist?: string | null;
  openSourceOrgs?: readonly string[];
};

const clean = (s: string | null | undefined) => (s ?? '').trim();

/** The suggested title, or '' while nothing with a name is picked for the type. */
export function suggestTaskTitle(s: TitleSources): string {
  switch (s.type) {
    case 'interview': return clean(s.interviewKit);
    case 'quiz': return clean(s.quiz);
    case 'course': return clean(s.course);
    case 'group_discussion': {
      const name = clean(s.discussion);
      return name ? `Discuss: ${name}` : '';
    }
    case 'talk': {
      const name = s.talks?.length ? clean(s.playlist) || clean(s.talks[0]) : '';
      return name ? `Watch: ${name}` : '';
    }
    case 'open_source': {
      const orgs = (s.openSourceOrgs ?? []).map(clean).filter(Boolean);
      if (orgs.length === 0) return '';
      if (orgs.length === 1) return `Contribute to ${orgs[0]}`;
      if (orgs.length === 2) return `Contribute to ${orgs[0]} and ${orgs[1]}`;
      return `Contribute to ${orgs[0]} and ${orgs.length - 1} more`;
    }
    default: return '';
  }
}

/**
 * The title to show once the suggestion changes. A title that is empty, or
 * still exactly the previous suggestion, follows; one the mentor wrote stays.
 */
export function followSuggestedTitle(current: string, previousSuggestion: string, suggestion: string): string {
  const mine = current.trim();
  return !mine || mine === previousSuggestion.trim() ? suggestion : current;
}
