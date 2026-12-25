const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const clanLifecycleService = require('./clanLifecycleService');
const taskProgressService = require('./taskProgressService');
const safestream = require('../utils/safestream');
const { mergeSpans, limitSpans, secondsIn, isWatched } = require('../utils/watchSpans');
const { NotFoundError } = require('../utils/errors/errorTypes');
const logger = require('../utils/logger');

const OPEN_STATUSES = ['not_started', 'assigned', 'in_progress', 'revision_needed'];
/** The player's fastest speed, and room for a slow request. */
const MAX_SPEED = 2;
const SLACK_SEC = 60;
/** Opening a video and closing it again is not a day's work. */
const WORTH_LOGGING_SEC = 30;

const toMins = (seconds) => (seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0);
/** The talks of a task: its own list, else its roadmap step's. */
const talkIdsOf = (task) => task.talkIds || task.roadmapTask?.talkIds || [];
const noteFor = (watch) => (watch.completedAt
  ? `Watched “${watch.talk.title}” (${toMins(watch.durationSec)} min)`
  : `Watched ${toMins(watch.watchedSec)} of ${toMins(watch.durationSec)} min of “${watch.talk.title}”`);

/**
 * What a mentee has watched, read from the player instead of typed.
 *
 * SafeStream's player reports the seconds it really played. They count towards
 * every open task that has the talk, wherever in Pathment it was played. The
 * day is written to the task's progress log, and once all its talks are watched
 * the task goes to the mentor for review by itself. A talk with a meal has no
 * review, so that one is ticked off.
 *
 * Only SafeStream talks can be measured. A task that also has a talk from
 * somewhere else is logged, but the mentee hands it in.
 */
class TalkWatchService {
  async record(user, talkId, { spans } = {}) {
    const talk = await models.Talk.findByPk(talkId);
    if (!talk) throw new NotFoundError('Talk not found');
    const safestreamId = safestream.extractVideoId(talk.url);
    const tasks = safestreamId ? await this._openTasks(user.id, talk.id) : [];
    const results = [];
    for (const task of tasks) {
      const watch = await this._add(task, talk, safestreamId, spans);
      if (!watch) continue;
      await this._logDay(task);
      const handedIn = await this._handIn(task, user);
      results.push({
        taskId: task.id, watchedMins: toMins(watch.watchedSec), totalMins: toMins(watch.durationSec), done: Boolean(watch.completedAt), handedIn,
      });
    }
    return { tasks: results };
  }

  /** This person's unfinished tasks with the talk, except where the clan or pool is closed. */
  async _openTasks(menteeId, talkId) {
    // withPoolWork: a round's candidate watches talks too. These are their own tasks.
    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { menteeId, status: { [Op.in]: OPEN_STATUSES } },
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['type', 'talkIds'] }],
    });
    const open = [];
    for (const task of tasks.filter((t) => talkIdsOf(t).includes(talkId))) {
      try {
        await clanLifecycleService.assertTaskWritable(task);
        open.push(task);
      } catch (error) {
        if (!error.isOperational) throw error;
      }
    }
    return open;
  }

  async _add(task, talk, safestreamId, spans) {
    const key = { assignedTaskId: task.id, talkId: talk.id };
    if (!await models.TalkWatch.findOne({ where: key, attributes: ['talkId'] })) {
      // The length comes from SafeStream, not from the browser that says it was watched.
      const { durationSec } = await safestream.fetchVideo(safestreamId);
      if (!durationSec) return null;
      await models.TalkWatch.findOrCreate({ where: key, defaults: { ...key, durationSec } });
    }
    const today = await taskProgressService._todayFor(task.menteeId);
    return sequelize.transaction(async (transaction) => {
      const watch = await models.TalkWatch.findOne({ where: key, transaction, lock: transaction.LOCK.UPDATE });
      const elapsed = (Date.now() - new Date(watch.updatedAt).getTime()) / 1000;
      const merged = mergeSpans(watch.spans, limitSpans(spans, elapsed * MAX_SPEED + SLACK_SEC), watch.durationSec);
      const watchedSec = Math.round(secondsIn(merged));
      const gained = watchedSec - watch.watchedSec;
      return watch.update({
        spans: merged,
        watchedSec,
        days: gained > 0 ? { ...watch.days, [today]: (watch.days[today] || 0) + gained } : watch.days,
        completedAt: watch.completedAt || (isWatched(watchedSec, watch.durationSec) ? new Date() : null),
      }, { transaction });
    });
  }

  /** Put today's watching in the progress log, unless the mentee wrote about the day themselves. */
  async _logDay(task) {
    const today = await taskProgressService._todayFor(task.menteeId);
    const watches = (await this._watches(task.id)).filter((w) => w.days[today]);
    const seconds = watches.reduce((sum, w) => sum + w.days[today], 0);
    if (seconds < WORTH_LOGGING_SEC && !watches.some((w) => w.completedAt)) return;

    const [entry, created] = await models.TaskProgressEntry.findOrCreate({
      where: { assignedTaskId: task.id, dateKey: today },
      defaults: { menteeId: task.menteeId, note: 'Watching', source: 'safestream' },
    });
    if (entry.source === 'safestream') {
      await entry.update({ note: watches.map(noteFor).join('\n'), minutesSpent: toMins(seconds) });
    }
    if (created && !task.poolMemberId) {
      await taskProgressService._creditDay(task.menteeId, today, task.clanId)
        .catch((error) => logger.warn(`[watch] could not credit the day: ${error.message}`));
    }
    if (['assigned', 'not_started'].includes(task.status)) {
      await task.update({ status: 'in_progress', startedAt: task.startedAt || new Date() });
    }
  }

  _watches(taskId) {
    return models.TalkWatch.findAll({
      where: { assignedTaskId: taskId },
      include: [{ model: models.Talk, as: 'talk', attributes: ['id', 'title', 'url'] }],
      order: [['createdAt', 'ASC'], ['talkId', 'ASC']],
    });
  }

  /** Every talk watched: send the task to the mentor, once. True when this call did it. */
  async _handIn(task, user) {
    const isTalk = (task.typeOverride || task.roadmapTask?.type) === 'talk';
    // Work that has been handed in before is the mentee's to hand in again.
    if (!isTalk || task.status === 'revision_needed' || task.currentSubmissionVersion > 0) return false;
    const watches = await this._watches(task.id);
    const watched = new Set(watches.filter((w) => w.completedAt).map((w) => w.talkId));
    if (!talkIdsOf(task).every((id) => watched.has(id))) return false;

    // Two reports can finish a task at the same moment. Only one gets to claim it.
    const claim = { assignedTaskId: task.id, handedInAt: null };
    const [claimed] = await models.TalkWatch.update({ handedInAt: new Date() }, { where: claim, silent: true });
    if (!claimed) return false;
    try {
      if (task.selfAssigned) {
        await require('./scheduleBoardService').completeItem(task.id, user, true, task.clanId);
      } else {
        await require('./submissionService').submitTaskWithFiles(task.id, task.menteeId, {
          submissionText: watches.map(noteFor).join('\n'),
          submissionUrls: watches.map((w) => w.talk.url),
          timeSpentHours: (watches.reduce((sum, w) => sum + w.watchedSec, 0) / 3600).toFixed(2),
        });
      }
      return true;
    } catch (error) {
      // Given back, so the next report tries again.
      await models.TalkWatch.update({ handedInAt: null }, { where: { assignedTaskId: task.id }, silent: true });
      logger.error('[watch] could not hand in a finished talk', { taskId: task.id, message: error.message });
      return false;
    }
  }

  /** How far each measured talk of a task is, for whoever may read its progress. */
  async forTask(taskId) {
    return (await this._watches(taskId)).map((w) => ({
      talkId: w.talkId,
      title: w.talk.title,
      watchedMins: toMins(w.watchedSec),
      totalMins: toMins(w.durationSec),
      percent: w.completedAt ? 100 : Math.floor((w.watchedSec / w.durationSec) * 100),
      done: Boolean(w.completedAt),
    }));
  }
}

module.exports = new TalkWatchService();
