'use strict';

/**
 * One Edorax course as several tasks.
 *
 * Qantara spreads a course over weeks: week 5 takes modules 01 and 04, week 6
 * takes 05, 06 and 08, and 02, 03 and 07 are optional. Each part is a course
 * task with a module scope, and every part shares the learner's one seat.
 * These pin the rules that keep that honest: a part is done when ITS modules
 * are, parts never overlap, and a whole-course task stands alone.
 */

const { scopedProgress, shareRefusal, scopeFromKeys, isScoped } = require('../../src/services/courseModuleScope');

const report = [
  { key: 'why', title: '01 Why things happen', status: 'COMPLETED', progress_percent: 100, completed_chapters: 3, total_chapters: 3 },
  { key: 'correlation', title: '02 Correlation', status: 'NOT_STARTED', progress_percent: 0, completed_chapters: 0, total_chapters: 2 },
  { key: 'roots', title: '04 Finding root causes', status: 'IN_PROGRESS', progress_percent: 50, completed_chapters: 1, total_chapters: 2 },
];

describe('a part of a course reads its own modules', () => {
  it('is in progress while one covered module is unfinished, whatever the rest of the course says', () => {
    const p = scopedProgress([{ key: 'why', title: '01' }, { key: 'roots', title: '04' }], report);
    expect(p.progressStatus).toBe('IN_PROGRESS');
    expect(p.overallProgress).toBe(75);
    expect(p.completedLessons).toBe(4);
    expect(p.totalLessons).toBe(5);
    expect(p.moduleProgress.map((m) => m.status)).toEqual(['COMPLETED', 'IN_PROGRESS']);
  });

  it('is complete when every covered module is, even if skipped optional modules are untouched', () => {
    const p = scopedProgress([{ key: 'why', title: '01' }], report);
    expect(p.progressStatus).toBe('COMPLETED');
    expect(p.overallProgress).toBe(100);
  });

  it('never completes on a module the report no longer lists', () => {
    const p = scopedProgress([{ key: 'why', title: '01' }, { key: 'renamed-away', title: 'Gone' }], report);
    expect(p.progressStatus).toBe('IN_PROGRESS');
    expect(p.moduleProgress[1]).toMatchObject({ key: 'renamed-away', title: 'Gone', status: 'NOT_STARTED' });
  });

  it('reads an older Edorax report with no module keys as nothing done', () => {
    const p = scopedProgress([{ key: 'why', title: '01' }], [{ title: '01', status: 'COMPLETED' }]);
    expect(p.progressStatus).toBe('NOT_STARTED');
  });
});

describe('parts of a course share one seat without overlapping', () => {
  const week5 = { moduleScope: [{ key: 'why', title: '01' }, { key: 'roots', title: '04' }] };
  const whole = { moduleScope: null };

  it('lets the first task on a course through', () => {
    expect(shareRefusal([], null)).toBeNull();
  });

  it('lets a second, separate part share the seat', () => {
    expect(shareRefusal([week5], [{ key: 'detective', title: '05' }])).toBeNull();
  });

  it('refuses a part that repeats a module another part already covers, and names it', () => {
    const refusal = shareRefusal([week5], [{ key: 'roots', title: '04 Finding root causes' }]);
    expect(refusal.code).toBe('COURSE_MODULE_ALREADY_ASSIGNED');
    expect(refusal.message).toContain('04 Finding root causes');
  });

  it('keeps a whole-course task on its own, in both directions', () => {
    expect(shareRefusal([whole], [{ key: 'why', title: '01' }]).code).toBe('COURSE_ALREADY_ASSIGNED');
    expect(shareRefusal([week5], null).code).toBe('COURSE_ALREADY_ASSIGNED');
  });
});

describe('a mentor\'s module picks become a stored scope', () => {
  const outline = {
    available: true,
    modules: [
      { key: 'why', title: '01 Why', order: 1 },
      { key: 'roots', title: '04 Roots', order: 4 },
      { key: null, title: 'Unkeyed', order: 5 },
    ],
  };

  it('treats no picks as the whole course, without needing an outline', () => {
    expect(scopeFromKeys([], null)).toEqual({ scope: null });
    expect(isScoped(null)).toBe(false);
  });

  it('keeps course order and titles, not click order', () => {
    expect(scopeFromKeys(['roots', 'why', 'why'], outline).scope).toEqual([
      { key: 'why', title: '01 Why' },
      { key: 'roots', title: '04 Roots' },
    ]);
  });

  it('refuses keys the course no longer has, and courses with no module list', () => {
    expect(scopeFromKeys(['gone'], outline).error).toMatch(/no longer in this course/);
    expect(scopeFromKeys(['why'], { available: false, modules: [] }).error).toMatch(/assigned whole/);
  });
});
