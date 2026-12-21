/**
 * Day templates in the day planner: turning the day a mentor arranged into
 * template blocks, telling whether a day already has a template's shape, and
 * the words for both. Dependency-free so it is tested on its own
 * (tests/day-templates.test.cjs).
 */

export type TemplateDays = 'everyday' | 'weekdays' | 'weekends';

export interface TemplateBlock {
  label: string;
  time?: string;
  days?: TemplateDays;
}

interface DaySlot {
  label: string;
  time: string;
  days?: string;
}

const isTime = (time: string) => /^\d{2}:\d{2}$/.test(String(time || '').trim());
const nameOf = (label: string) => String(label || '').trim().toLowerCase();
const daysOf = (days?: string): TemplateDays =>
  (days === 'weekdays' || days === 'weekends' ? days : 'everyday');

/** The day as template blocks: named, timed, once each, earliest first. */
export function blocksFromDay(slots: DaySlot[]): Required<TemplateBlock>[] {
  const seen = new Set<string>();
  const blocks: Required<TemplateBlock>[] = [];
  for (const s of slots) {
    const label = String(s.label || '').trim();
    const time = String(s.time || '').trim();
    if (!label || !isTime(time)) continue;
    const key = `${time}|${nameOf(label)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({ label, time, days: daysOf(s.days) });
  }
  return blocks.sort((a, b) => a.time.localeCompare(b.time));
}

/** True when every block of the template is already on the day, at its time. */
export function dayMatches(slots: DaySlot[], blocks: TemplateBlock[]): boolean {
  const usable = blocks.filter((b) => nameOf(b.label) && isTime(b.time ?? ''));
  if (!usable.length) return false;
  const onDay = new Set(slots.map((s) => `${String(s.time).trim()}|${nameOf(s.label)}`));
  return usable.every((b) => onDay.has(`${String(b.time).trim()}|${nameOf(b.label)}`));
}

/** "08:00 Soft Skill Labs · 09:00 Tech Labs · +5 more" */
export function templateSummary(blocks: TemplateBlock[], show = 3): string {
  if (!blocks.length) return 'No blocks yet';
  const shown = blocks.slice(0, show).map((b) => (b.time ? `${b.time} ${b.label}` : b.label));
  const rest = blocks.length - shown.length;
  return rest > 0 ? `${shown.join(' · ')} · +${rest} more` : shown.join(' · ');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What applying a template did, said to the person who applied it. */
export function appliedMessage(
  { added = 0, updated = 0 }: { added?: number; updated?: number },
  { mine }: { mine: boolean },
): string {
  if (mine) return added ? `Added ${plural(added, 'block')} to your day` : 'Your day already has those blocks';
  if (added && updated) return `Added ${plural(added, 'block')} and retimed ${updated} on their day`;
  if (added) return `Added ${plural(added, 'block')} to their day`;
  if (updated) return `Retimed ${plural(updated, 'block')} on their day`;
  return 'Their day already matches this template';
}
