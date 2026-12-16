const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const authz = require('./authzService');
const board = require('./scheduleBoardService');
const clanLifecycleService = require('./clanLifecycleService');
const { resolveMenteeClanId, listMenteeClans } = require('./menteeClanScope');
const { PERMISSIONS } = require('../config/permissions');
const { isProgrammeClan } = require('../config/clanKinds');
const { ValidationError, ForbiddenError } = require('../utils/errors/errorTypes');
const { MEALS, isMealSlot, applyMeal, runsOn, nextTalk } = require('../utils/mealTalks');
const logger = require('../utils/logger');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A talk the mentee has not finished. */
const OPEN_STATUSES = ['assigned', 'not_started', 'in_progress', 'revision_needed'];
const MAX_MENTEES = 200;

/**
 * One talk with each meal.
 *
 * A mentor puts a playlist on breakfast, lunch or dinner, and each day that
 * block holds the next talk of the series. The same series on all three meals
 * moves three talks a day; three different series move one each.
 *
 * The rules:
 *   - one talk per meal per day (a unique index holds this, not only this file)
 *   - the next talk is the first one in the series this mentee has not had, so
 *     nobody skips a talk and an edited playlist needs no repair
 *   - a meal whose last talk is unfinished waits. A missed day leaves one talk,
 *     not a pile, and finishing it brings today's
 *
 * A meal talk is an ordinary task that finishes on a tick (selfAssigned), so it
 * never enters the mentor's review queue. It has no deadline, so it sends no
 * overdue mail, and it is optional, so it does not move programme progress.
 */
class MealTalksService {
  async _assertCanAssign(actor, clanId) {
    if (clanId && await authz.can(actor, PERMISSIONS.SCHEDULE_ASSIGN, await authz.scopeOfClan(clanId))) return;
    throw new ForbiddenError('You cannot change schedules in this clan');
  }

  async _meals(input) {
    if (!Array.isArray(input) || !input.length) throw new ValidationError('Choose at least one meal');
    const meals = input.map((m) => {
      if (!MEALS[m?.meal]) throw new ValidationError('A meal is breakfast, lunch or dinner');
      if (m.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(m.time))) throw new ValidationError('Use a time like 08:00');
      if (m.playlistId && !UUID_RE.test(String(m.playlistId))) throw new ValidationError('Playlist not found');
      return { meal: m.meal, time: m.time, playlistId: m.playlistId || null };
    });
    if (new Set(meals.map((m) => m.meal)).size !== meals.length) throw new ValidationError('Each meal can have one playlist');

    const ids = [...new Set(meals.map((m) => m.playlistId).filter(Boolean))];
    const playlists = ids.length ? await models.TalkPlaylist.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'title'] }) : [];
    if (playlists.length !== ids.length) throw new ValidationError('Playlist not found');
    for (const playlist of playlists) {
      if (!await models.TalkPlaylistItem.count({ where: { playlistId: playlist.id } })) {
        throw new ValidationError(`"${playlist.title}" has no talks in it yet`);
      }
    }
    const byId = new Map(playlists.map((p) => [p.id, p]));
    return meals.map((m) => ({ ...m, playlist: m.playlistId ? byId.get(m.playlistId) : null }));
  }

  /**
   * Set the playlist for some meals, for some mentees. Meals not named are left
   * as they are; `playlistId: null` stops one. One mentee failing does not stop
   * the rest.
   */
  async setMeals({ menteeIds, clanId = null, meals: input }, actor) {
    const ids = [...new Set((Array.isArray(menteeIds) ? menteeIds : []).map(String))];
    if (!ids.length) throw new ValidationError('Choose at least one mentee');
    if (ids.length > MAX_MENTEES) throw new ValidationError(`Choose up to ${MAX_MENTEES} mentees at a time`);
    if (ids.some((id) => !UUID_RE.test(id))) throw new ValidationError('Mentee not found');
    const meals = await this._meals(input);

    const results = [];
    for (const menteeId of ids) {
      try {
        await this._setForMentee(menteeId, clanId, meals, actor);
        results.push({ menteeId, ok: true });
      } catch (error) {
        if (!error.isOperational && !error.statusCode) logger.error('[meals] could not set a mentee\'s meals', { menteeId, message: error.message });
        results.push({ menteeId, ok: false, error: error.statusCode ? error.message : 'Could not save' });
      }
    }
    return { results, saved: results.filter((r) => r.ok).length };
  }

  async _setForMentee(menteeId, requestedClanId, meals, actor) {
    const clanId = await resolveMenteeClanId(menteeId, requestedClanId, { actorId: actor.id });
    if (!clanId) throw new ValidationError('This mentee is not in a clan');
    await this._assertCanAssign(actor, clanId);
    await clanLifecycleService.assertClanWritable(clanId);
    const startsOn = await board._todayKey(menteeId);
    const memberships = await listMenteeClans(menteeId);

    await sequelize.transaction(async (transaction) => {
      await this._lock(menteeId, transaction);
      const found = await board._scheduleRow(menteeId, clanId, memberships.length, transaction);
      const row = found
        ? await models.MenteeSchedule.findByPk(found.id, { transaction, lock: transaction.LOCK.UPDATE })
        : await models.MenteeSchedule.create({ menteeId, clanId, schedule: [], assignedBy: actor.id }, { transaction });

      let slots = (Array.isArray(row.schedule) ? row.schedule : []).map((s, i) => ({ ...s, id: s.id || `slot-${i}` }));
      for (const { meal, time, playlist } of meals) {
        const result = applyMeal(slots, {
          meal, time, playlist: playlist ? { id: playlist.id, title: playlist.title, mentorId: actor.id, startsOn } : null,
        });
        slots = result.slots;
        if (!result.slot) continue;
        // The unfinished talk of a series that no longer feeds this meal goes with
        // it. It leaves the series too, so it comes round again if they return.
        await models.AssignedTask.update(
          { status: 'cancelled', playlistId: null, mealSlotId: null, cancelledAt: new Date(), cancelledBy: actor.id, cancellationReason: 'The talks for this meal changed' },
          {
            where: {
              menteeId, clanId, mealSlotId: result.slot.id, status: { [Op.in]: OPEN_STATUSES },
              ...(playlist ? { playlistId: { [Op.or]: [{ [Op.ne]: playlist.id }, { [Op.is]: null }] } } : {}),
            },
            transaction,
          },
        );
        // Anything else that sat in a block we take away goes back to the list.
        if (!slots.some((s) => s.id === result.slot.id)) {
          await models.AssignedTask.update({ scheduleSlotId: null },
            { where: { menteeId, clanId, scheduleSlotId: result.slot.id, status: { [Op.ne]: 'cancelled' } }, transaction });
        }
      }
      row.schedule = slots;
      row.changed('schedule', true);
      // A row from before schedules belonged to a clan is adopted by this one.
      if (!row.clanId) row.clanId = clanId;
      await row.save({ transaction });
    });
    await this.giveToday(menteeId, clanId);
  }

  async _lock(menteeId, transaction) {
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `meal-talks:${menteeId}` }, transaction,
    });
  }

  /** Who the task is from: the clan's lead today, else whoever set the meals up. */
  async _mentorId(clan, menteeId, setBy, transaction) {
    if (clan.leadMentorId && clan.leadMentorId !== menteeId) return clan.leadMentorId;
    return require('./recurringSlotMaterializer')._responsibleMentorId(menteeId, setBy, clan.id, transaction);
  }

  /**
   * Put today's talk in each of this mentee's meals that is due one. Safe to
   * call at any time and any number of times. Returns how many were given.
   */
  async giveToday(menteeId, clanId) {
    const member = await models.ClanMembership.findOne({
      where: { userId: menteeId, clanId, role: 'mentee', status: 'active' }, attributes: ['id'],
    });
    const clan = member && await models.Clan.findByPk(clanId);
    if (!clan || (isProgrammeClan(clan) && clan.frozenAt)) return 0;
    const today = await board._todayKey(menteeId);

    return sequelize.transaction(async (transaction) => {
      await this._lock(menteeId, transaction);
      const row = await models.MenteeSchedule.findOne({ where: { menteeId, clanId }, order: [['assignedAt', 'DESC']], transaction });
      const meals = (Array.isArray(row?.schedule) ? row.schedule : [])
        .filter((s) => isMealSlot(s) && runsOn(s, today))
        .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
      let given = 0;
      for (const slot of meals) {
        const had = await models.AssignedTask.findOne({
          where: {
            menteeId, clanId, mealSlotId: slot.id, status: { [Op.ne]: 'cancelled' },
            [Op.or]: [{ mealDate: today }, { status: { [Op.in]: OPEN_STATUSES } }],
          },
          attributes: ['id'], transaction,
        });
        if (had) continue;
        if (await this._give(slot, { menteeId, clan, today, transaction })) given += 1;
      }
      return given;
    });
  }

  async _give(slot, { menteeId, clan, today, transaction }) {
    const playlistId = slot.playlist.id;
    const items = await models.TalkPlaylistItem.findAll({
      where: { playlistId }, order: [['position', 'ASC'], ['talkId', 'ASC']], attributes: ['talkId', 'position'], transaction,
    });
    // Talks finished in any clan count, so somebody who moves clan carries on
    // rather than starting at talk one. One a mentor cancelled counts as skipped.
    const past = await models.AssignedTask.findAll({
      where: { menteeId, playlistId, [Op.or]: [{ clanId: clan.id }, { status: 'completed' }] }, attributes: ['talkIds'], raw: true, transaction,
    });
    const talkId = nextTalk(items.map((i) => i.talkId), past.flatMap((t) => t.talkIds || []));
    const talk = talkId && await models.Talk.findByPk(talkId, { transaction });
    if (!talk) return false;
    const mentorId = await this._mentorId(clan, menteeId, slot.playlist.mentorId, transaction);
    if (!mentorId) return false;

    const roadmapTask = await models.RoadmapTask.create({
      title: talk.title,
      description: talk.description || `A talk from ${slot.playlist.title}.`,
      type: 'talk',
      difficulty: 'easy',
      taskOrder: 0,
      deliverable: 'Watch the talk, then tick it off. Nothing to submit.',
      acceptanceCriteria: [],
      estimatedHours: 1,
      isMandatory: false,
      pointsBase: 0,
      isCustomTask: true,
      talkIds: [talk.id],
    }, { transaction });
    await models.AssignedTask.create({
      menteeId,
      mentorId,
      clanId: clan.id,
      roadmapTaskId: roadmapTask.id,
      scheduleSlotId: slot.id,
      mealSlotId: slot.id,
      playlistId,
      talkIds: [talk.id],
      mealDate: today,
      status: 'assigned',
      assignedAt: new Date(),
      dueDate: null,
      isCustomTask: true,
      selfAssigned: true,
      isOptional: true,
    }, { transaction });
    return true;
  }

  /** Every mentee with a meal set up, in the workspace this runs in. */
  async tick() {
    const rows = await models.MenteeSchedule.findAll({ where: { clanId: { [Op.ne]: null } }, attributes: ['menteeId', 'clanId', 'schedule'] });
    let given = 0;
    for (const row of rows) {
      if (!Array.isArray(row.schedule) || !row.schedule.some(isMealSlot)) continue;
      try {
        given += await this.giveToday(row.menteeId, row.clanId);
      } catch (error) {
        logger.error('[meals] could not give today\'s talks', { menteeId: row.menteeId, message: error.message });
      }
    }
    if (given) logger.info(`[meals] gave ${given} talk(s)`);
    return given;
  }

  /** What each of these mentees has with their meals, and how far they are. */
  async status(menteeIds, clanId, actor) {
    const ids = [...new Set((Array.isArray(menteeIds) ? menteeIds : []).map(String))].filter((id) => UUID_RE.test(id)).slice(0, MAX_MENTEES);
    if (!ids.length) return {};
    const memberships = await models.ClanMembership.findAll({
      where: { userId: { [Op.in]: ids }, role: 'mentee', status: 'active', ...(clanId ? { clanId } : {}) }, attributes: ['userId', 'clanId'],
    });
    const allowed = new Set();
    for (const id of new Set(memberships.map((m) => m.clanId))) {
      if (await authz.can(actor, PERMISSIONS.SCHEDULE_ASSIGN, await authz.scopeOfClan(id))) allowed.add(id);
    }
    const pairs = new Set(memberships.filter((m) => allowed.has(m.clanId)).map((m) => `${m.userId}|${m.clanId}`));
    if (!pairs.size) return {};

    const rows = (await models.MenteeSchedule.findAll({
      where: { menteeId: { [Op.in]: ids }, clanId: { [Op.in]: [...allowed] } }, attributes: ['menteeId', 'clanId', 'schedule'],
    })).filter((r) => pairs.has(`${r.menteeId}|${r.clanId}`));
    const meals = rows.flatMap((r) => (Array.isArray(r.schedule) ? r.schedule : []).filter(isMealSlot).map((slot) => ({ menteeId: r.menteeId, slot })));
    const playlistIds = [...new Set(meals.map((m) => m.slot.playlist.id))];
    if (!playlistIds.length) return {};

    const [items, tasks] = await Promise.all([
      models.TalkPlaylistItem.findAll({ where: { playlistId: { [Op.in]: playlistIds } }, attributes: ['playlistId', 'talkId'], raw: true }),
      models.AssignedTask.findAll({
        where: { menteeId: { [Op.in]: ids }, playlistId: { [Op.in]: playlistIds }, status: 'completed' },
        attributes: ['menteeId', 'playlistId', 'talkIds'], raw: true,
      }),
    ]);
    const inSeries = new Map(playlistIds.map((id) => [id, new Set()]));
    for (const item of items) inSeries.get(item.playlistId).add(item.talkId);
    const watched = new Map();
    for (const task of tasks) {
      const key = `${task.menteeId}|${task.playlistId}`;
      if (!watched.has(key)) watched.set(key, new Set());
      for (const id of task.talkIds || []) if (inSeries.get(task.playlistId).has(id)) watched.get(key).add(id);
    }
    const out = {};
    for (const { menteeId, slot } of meals) {
      (out[menteeId] ||= []).push({
        meal: slot.meal,
        time: slot.time,
        playlistId: slot.playlist.id,
        playlistTitle: slot.playlist.title,
        watched: watched.get(`${menteeId}|${slot.playlist.id}`)?.size || 0,
        total: inSeries.get(slot.playlist.id).size,
      });
    }
    return out;
  }
}

module.exports = new MealTalksService();
