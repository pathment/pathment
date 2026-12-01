'use strict';

const AppError = require('../utils/errors/AppError');

/**
 * Parts of one Edorax course as separate tasks.
 *
 * A programme can spread a course over several weeks and leave some modules
 * optional. Each part is its own course task with a `moduleScope`
 * ([{ key, title }] by Edorax's stable module key), and every part shares the
 * learner's single Edorax seat. These are the pure rules; courseService does
 * the I/O. Kept free of the database so they can be pinned in isolation.
 */

const MODULE_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'];

/** Edorax's module key, or null when the author has not set one. */
const moduleKeyOf = (m) => (typeof m?.key === 'string' && m.key.trim() ? m.key.trim() : null);

const isScoped = (scope) => Array.isArray(scope) && scope.length > 0;

/**
 * Where a scoped task stands, from the course report's `modules`. A covered
 * module missing from the report (renamed key, removed) reads as not started,
 * so a task can never complete on a module nobody can see.
 */
function scopedProgress(scope, reportModules) {
  const byKey = new Map((Array.isArray(reportModules) ? reportModules : [])
    .filter((m) => moduleKeyOf(m)).map((m) => [moduleKeyOf(m), m]));
  const modules = scope.map(({ key, title }) => {
    const m = byKey.get(key);
    return {
      key,
      title: m?.title || title || key,
      status: MODULE_STATUSES.includes(m?.status) ? m.status : 'NOT_STARTED',
      progress: Math.max(0, Math.min(100, Math.round(Number(m?.progress_percent) || 0))),
      completedChapters: Number.isFinite(Number(m?.completed_chapters)) ? Number(m.completed_chapters) : null,
      totalChapters: Number.isFinite(Number(m?.total_chapters)) ? Number(m.total_chapters) : null,
    };
  });
  const done = modules.length > 0 && modules.every((m) => m.status === 'COMPLETED');
  const started = modules.some((m) => m.status !== 'NOT_STARTED');
  const completedLessons = modules.reduce((s, m) => s + (m.completedChapters || 0), 0);
  const totalLessons = modules.reduce((s, m) => s + (m.totalChapters || 0), 0);
  return {
    moduleProgress: modules,
    progressStatus: done ? 'COMPLETED' : started ? 'IN_PROGRESS' : 'NOT_STARTED',
    overallProgress: modules.length ? Math.round(modules.reduce((s, m) => s + m.progress, 0) / modules.length) : 0,
    completedLessons: totalLessons ? completedLessons : null,
    totalLessons: totalLessons || null,
  };
}

/**
 * May a new task on this course share the mentee's existing seat? `live` is
 * their other live course rows on it. Parts can be split across tasks but
 * never overlap, and a whole-course task stands alone, so no module is ever
 * counted, or completed, twice. Returns the error to throw, or null.
 */
function shareRefusal(live, moduleScope) {
  if (!live.length) return null;
  const whole = new AppError(
    'This mentee already has this whole course assigned as a task. To split it into parts, assign it by modules.',
    409, 'COURSE_ALREADY_ASSIGNED',
  );
  if (!isScoped(moduleScope)) return whole;
  if (live.some((row) => !isScoped(row.moduleScope))) return whole;
  const held = new Set(live.flatMap((row) => row.moduleScope.map((m) => m.key)));
  const clash = moduleScope.filter((m) => held.has(m.key));
  if (!clash.length) return null;
  const names = clash.map((m) => `"${m.title || m.key}"`).join(', ');
  return new AppError(
    `${names} ${clash.length === 1 ? 'is' : 'are'} already in another task for this mentee.`,
    409, 'COURSE_MODULE_ALREADY_ASSIGNED',
  );
}

/**
 * The module keys a mentor picked → the stored scope, in course order, checked
 * against the course outline. Empty = the whole course (null). Throws a
 * message a mentor can act on otherwise.
 */
function scopeFromKeys(moduleKeys, outline) {
  const keys = [...new Set((Array.isArray(moduleKeys) ? moduleKeys : []).map((k) => String(k || '').trim()).filter(Boolean))];
  if (!keys.length) return { scope: null };
  if (keys.length > 50) return { error: 'Pick at most 50 modules for one course task' };
  if (!outline?.available) return { error: 'Edorax has no module list for this course yet, so it can only be assigned whole' };
  const known = new Set(outline.modules.filter((m) => m.key).map((m) => m.key));
  if (keys.some((k) => !known.has(k))) return { error: 'Some of the chosen modules are no longer in this course on Edorax. Pick them again.' };
  return { scope: outline.modules.filter((m) => m.key && keys.includes(m.key)).map((m) => ({ key: m.key, title: m.title })) };
}

module.exports = { moduleKeyOf, isScoped, scopedProgress, shareRefusal, scopeFromKeys };
