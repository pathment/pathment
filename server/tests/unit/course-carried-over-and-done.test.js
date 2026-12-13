'use strict';

/**
 * Two pure rules behind "the mentee already has some of this course":
 *
 *   - courseModules: a whole-course task shows every module, and marks what
 *     was finished before the task was assigned (a learner 40% in when it
 *     was given to them);
 *   - completedClash: which finished tasks make a new one a repeat. A finished
 *     whole course covers any part; a finished part only clashes with a task
 *     that includes its modules; a whole course over finished parts is not one.
 */

const { courseModules, scopedProgress, completedClash } = require('../../src/services/courseModuleScope');

const at = (iso) => [{ id: 'c', completed_at: iso }];
const report = [
  { key: 'b', title: '02 Second', order: 2, status: 'IN_PROGRESS', progress_percent: 50, completed_chapters: 1, total_chapters: 2, chapters: at(null) },
  { key: 'a', title: '01 First', order: 1, status: 'COMPLETED', progress_percent: 100, completed_chapters: 2, total_chapters: 2, chapters: [{ completed_at: '2026-01-02T00:00:00Z' }, { completed_at: '2026-01-04T00:00:00Z' }] },
  { key: null, title: '03 Untitled key', order: 3, status: 'COMPLETED', progress_percent: 100, completed_chapters: 1, total_chapters: 1, chapters: at('2026-03-01T00:00:00Z') },
];

describe('courseModules — a whole course, module by module', () => {
  it('keeps every module in course order, keyless ones included', () => {
    const m = courseModules(report, { since: '2026-02-01T00:00:00Z' });
    expect(m.map((x) => x.title)).toEqual(['01 First', '02 Second', '03 Untitled key']);
    expect(m[2].key).toBeNull();
  });

  it('marks a module finished before the task as doneBefore, with when', () => {
    const m = courseModules(report, { since: '2026-02-01T00:00:00Z' });
    expect(m[0]).toMatchObject({ status: 'COMPLETED', doneBefore: true, completedAt: '2026-01-04T00:00:00.000Z' });
    expect(m[1]).toMatchObject({ status: 'IN_PROGRESS', doneBefore: false, completedAt: null });
    expect(m[2]).toMatchObject({ status: 'COMPLETED', doneBefore: false });
  });

  it('without a task date or chapter dates, nothing is claimed as earlier work', () => {
    expect(courseModules(report).every((x) => x.doneBefore === false)).toBe(true);
    expect(courseModules([{ key: 'x', status: 'COMPLETED' }], { since: '2030-01-01' })[0].doneBefore).toBe(false);
  });

  it('is empty for an Edorax that sends no modules', () => {
    expect(courseModules(undefined)).toEqual([]);
  });

  it('a part marks its own earlier work the same way', () => {
    const p = scopedProgress([{ key: 'a', title: '01' }], report, { since: '2026-02-01T00:00:00Z' });
    expect(p.moduleProgress[0].doneBefore).toBe(true);
    expect(p.progressStatus).toBe('COMPLETED');
  });
});

describe('completedClash — is a new task a repeat?', () => {
  const whole = { moduleScope: null };
  const partA = { moduleScope: [{ key: 'a' }] };
  it('nothing finished, nothing clashes', () => {
    expect(completedClash([], null)).toEqual([]);
  });
  it('a finished whole course clashes with the whole course and with any part', () => {
    expect(completedClash([whole], null)).toEqual([whole]);
    expect(completedClash([whole], [{ key: 'b' }])).toEqual([whole]);
  });
  it('a finished part clashes only with a task that includes its modules', () => {
    expect(completedClash([partA], [{ key: 'a' }, { key: 'b' }])).toEqual([partA]);
    expect(completedClash([partA], [{ key: 'b' }])).toEqual([]);
  });
  it('the whole course over finished parts is not a repeat: the rest is still to do', () => {
    expect(completedClash([partA], null)).toEqual([]);
  });
});
