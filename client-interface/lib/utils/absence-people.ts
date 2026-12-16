import type { AbsencePerson } from '../types/absence-credits';

/** The filters and order of both people lists: the mentor's drawer and the admin page. */
export const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'owes', label: 'Owes money' },
  { value: 'waiting', label: 'Payment to confirm' },
  { value: 'missed', label: 'Has absences' },
  { value: 'out', label: 'Out of credits' },
  { value: 'clear', label: 'Nothing owed' },
];
export const SORT_OPTIONS = [
  { value: 'unpaid', label: 'Most unpaid fines' },
  { value: 'absences', label: 'Most absences' },
  { value: 'name', label: 'Name' },
];

/** Why somebody who is not active in the clan is still listed. */
export const awayLabel = (p: AbsencePerson) => (p.paused ? 'Paused' : 'Left the clan');
export const owes = (p: AbsencePerson) => Object.keys(p.owed).length > 0;
const STATUS: Record<string, (p: AbsencePerson) => boolean> = {
  owes,
  waiting: (p) => p.paymentWaiting,
  missed: (p) => p.absences > 0,
  out: (p) => p.inClan && p.creditsLeft === 0,
  clear: (p) => !owes(p),
};

const byName = (a: AbsencePerson, b: AbsencePerson) => a.name.localeCompare(b.name) || a.clanName.localeCompare(b.clanName);
/** Sorted by counts, never by money: PKR 500 and USD 5 have no order between them. */
const SORTERS: Record<string, (a: AbsencePerson, b: AbsencePerson) => number> = {
  unpaid: (a, b) => b.unpaidFines - a.unpaidFines || b.absences - a.absences || byName(a, b),
  absences: (a, b) => b.absences - a.absences || byName(a, b),
  name: byName,
};

/** Gender is sent only to someone who may edit these mentees, and 'unknown' means they never said. */
const genderOf = (p: AbsencePerson) => p.gender || 'unknown';

/** The choices that would show somebody, or null when there is nothing to tell apart. */
export function genderOptions(people: AbsencePerson[]): { value: string; label: string }[] | null {
  const known = people.filter((p) => p.gender !== undefined);
  if (!known.some((p) => p.gender)) return null;
  const label = { female: 'Girls', male: 'Boys', unknown: 'Not stated' } as const;
  const choices = (['female', 'male', 'unknown'] as const)
    .map((value) => ({ value, count: known.filter((p) => genderOf(p) === value).length }))
    .filter((c) => c.count > 0);
  return [{ value: '', label: 'Any gender' }, ...choices.map((c) => ({ value: c.value, label: `${label[c.value]} (${c.count})` }))];
}

export function selectPeople(people: AbsencePerson[], { search = '', status = '', gender = '', sort = 'unpaid' }): AbsencePerson[] {
  const q = search.trim().toLowerCase();
  return people
    .filter((p) => (!status || STATUS[status](p)) && (!gender || genderOf(p) === gender) && (!q || p.name.toLowerCase().includes(q)))
    .sort(SORTERS[sort]);
}
