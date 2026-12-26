const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { normalizeTaskSchedule } = require('../utils/taskSchedule');
const { keepMeals } = require('../utils/mealTalks');
const linearRoadmapService = require('./linearRoadmapService');
const { resolveMenteeClanId, listMenteeClans, clanScopedWhere, isScheduleOfClan } = require('./menteeClanScope');
const clanLifecycleService = require('./clanLifecycleService');

/**
 * scheduleTemplateService - reusable day-shape templates + per-mentee filled
 * schedules. A template's blocks (pure structure) seed a mentee's slots on
 * assignment; each slot is then filled (roadmap chain / recurring / empty).
 */

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'slot';

class ScheduleTemplateService {
  // ── Templates ─────────────────────────────────────────────────────────────
  async listForMentor(mentorId) {
    const [local, org] = await Promise.all([
      models.ScheduleTemplate.findAll({ where: { source: 'mentor', ownerMentorId: mentorId }, order: [['created_at', 'DESC']] }),
      models.ScheduleTemplate.findAll({ where: { source: 'org' }, order: [['created_at', 'DESC']] })
    ]);
    return { local, org };
  }

  async createTemplate(mentorId, { name, description, blocks }) {
    if (!name || !name.trim()) throw new ValidationError('name is required');
    return models.ScheduleTemplate.create({
      name: name.trim(),
      description: description || null,
      source: 'mentor',
      ownerMentorId: mentorId,
      blocks: this._normalizeBlocks(blocks),
      createdBy: mentorId
    });
  }

  async updateTemplate(mentorId, id, updates) {
    const t = await models.ScheduleTemplate.findByPk(id);
    if (!t) throw new NotFoundError('Template not found');
    if (t.source !== 'mentor' || t.ownerMentorId !== mentorId) throw new ValidationError('You can only edit your own templates');
    if (updates.name !== undefined) t.name = updates.name;
    if (updates.description !== undefined) t.description = updates.description;
    if (updates.blocks !== undefined) t.blocks = this._normalizeBlocks(updates.blocks);
    await t.save();
    return t;
  }

  async deleteTemplate(mentorId, id) {
    const t = await models.ScheduleTemplate.findByPk(id);
    if (!t) throw new NotFoundError('Template not found');
    if (t.source !== 'mentor' || t.ownerMentorId !== mentorId) throw new ValidationError('You can only delete your own templates');
    await t.destroy();
    return { deleted: true };
  }

  // ── Admin org templates (the shared library mentors import) ────────────────
  async listOrgTemplates() {
    return models.ScheduleTemplate.findAll({ where: { source: 'org' }, order: [['created_at', 'DESC']] });
  }

  async createOrgTemplate(adminId, { name, description, blocks, menteeSelectable }) {
    if (!name || !name.trim()) throw new ValidationError('name is required');
    return models.ScheduleTemplate.create({
      name: name.trim(),
      description: description || null,
      source: 'org',
      ownerMentorId: null,
      blocks: this._normalizeBlocks(blocks),
      // Offered to mentees only when an admin says so. Some templates are the
      // programme's shape and should only ever arrive from a mentor.
      menteeSelectable: menteeSelectable === true,
      createdBy: adminId
    });
  }

  async updateOrgTemplate(id, updates) {
    const t = await models.ScheduleTemplate.findByPk(id);
    if (!t || t.source !== 'org') throw new NotFoundError('Org template not found');
    if (updates.name !== undefined) t.name = updates.name;
    if (updates.description !== undefined) t.description = updates.description;
    if (updates.blocks !== undefined) t.blocks = this._normalizeBlocks(updates.blocks);
    if (updates.menteeSelectable !== undefined) t.menteeSelectable = updates.menteeSelectable === true;
    await t.save();
    return t;
  }

  async deleteOrgTemplate(id) {
    const t = await models.ScheduleTemplate.findByPk(id);
    if (!t || t.source !== 'org') throw new NotFoundError('Org template not found');
    await t.destroy();
    return { deleted: true };
  }

  /** Import an org template into a mentor-owned copy. */
  async importTemplate(mentorId, orgId) {
    const org = await models.ScheduleTemplate.findByPk(orgId);
    if (!org || org.source !== 'org') throw new NotFoundError('Org template not found');
    return models.ScheduleTemplate.create({
      name: org.name,
      description: org.description,
      source: 'mentor',
      ownerMentorId: mentorId,
      blocks: org.blocks || [],
      createdBy: mentorId
    });
  }

  _normalizeBlocks(blocks) {
    if (!Array.isArray(blocks)) return [];
    // Ids must be UNIQUE within a template: two blocks labelled the same slug to
    // the same id, which collides as a React key AND makes the mentee's daily-log
    // check-off toggle both at once. Suffix repeats to keep each block distinct.
    const seen = new Set();
    return blocks.map((b, i) => {
      let id = b.id || slug(b.label) || `block-${i}`;
      if (seen.has(id)) { let n = 2; while (seen.has(`${id}-${n}`)) n += 1; id = `${id}-${n}`; }
      seen.add(id);
      return {
        id,
        label: b.label || `Block ${i + 1}`,
        time: b.time || 'Flexible',
        days: ['everyday', 'weekdays', 'weekends'].includes(b.days) ? b.days : 'everyday',
        bookable: !!b.bookable
      };
    });
  }

  /**
   * The schedule row for a mentee in one clan.
   *
   * `soft` is for READS only. The clan normally rides in on the caller's scope
   * picker, but a request can legitimately arrive without one - storage is
   * blocked in private browsing, or the learner's scope is a selection round,
   * which has no clan at all. For somebody in a single clan that resolves
   * regardless; for somebody in several it is ambiguous, and a hard error there
   * took the whole "This Week" page down over a card that only shows repeating
   * habits. A read that cannot tell which clan is being asked about has nothing
   * to show and says so. It must never guess: the wrong week is worse than no
   * week. Writes stay strict, where silence would be the wrong answer.
   */
  async _findSchedule(menteeId, requestedClanId, actorId, { soft = false } = {}) {
    let clanId;
    try {
      clanId = await resolveMenteeClanId(menteeId, requestedClanId, { actorId });
    } catch (err) {
      if (!soft || !(err instanceof ValidationError)) throw err;
      return { ms: null, clanId: null };
    }
    const memberships = await listMenteeClans(menteeId);
    const where = clanScopedWhere({ menteeId }, clanId, memberships.length);
    const ms = await models.MenteeSchedule.findOne({
      where,
      include: [{ model: models.ScheduleTemplate, as: 'template', attributes: ['id', 'name'] }]
    });
    return { ms, clanId };
  }

  // ── Assignment + per-mentee schedule ───────────────────────────────────────
  async assignToMentees(templateId, menteeIds, assignedBy, clanId = null) {
    const t = await models.ScheduleTemplate.findByPk(templateId);
    if (!t) throw new NotFoundError('Template not found');
    if (!Array.isArray(menteeIds) || !menteeIds.length) throw new ValidationError('menteeIds required');

    // blocks → empty SlotConfig[]
    const seen = new Set();
    const slots = (t.blocks || []).map((b, i) => {
      let id = b.id || slug(b.label) || `block-${i}`;
      if (seen.has(id)) { let n = 2; while (seen.has(`${id}-${n}`)) n += 1; id = `${id}-${n}`; }
      seen.add(id);
      return {
        id,
        label: b.label || `Block ${i + 1}`,
        time: b.time || 'Flexible',
        days: ['everyday', 'weekdays', 'weekends'].includes(b.days) ? b.days : 'everyday',
        kind: 'empty',
        roadmapChain: [],
        recurring: null,
        bookable: !!b.bookable
      };
    });

    const results = [];
    for (const menteeId of menteeIds) {
      const resolvedClanId = await resolveMenteeClanId(menteeId, clanId, { actorId: assignedBy });
      if (!resolvedClanId) throw new ValidationError('Mentee has no clan membership to attach this schedule to');
      await clanLifecycleService.assertClanWritable(resolvedClanId);
      let ms = await models.MenteeSchedule.findOne({ where: { menteeId, clanId: resolvedClanId } });
      if (!ms) {
        const memberships = await listMenteeClans(menteeId);
        if (memberships.length === 1) {
          ms = await models.MenteeSchedule.findOne({ where: { menteeId, clanId: null } });
        }
      }
      if (ms) {
        ms.templateId = templateId;
        // Talks given with meals are set on their own screen, so a new day
        // shape does not quietly stop them.
        ms.schedule = keepMeals(slots, ms.schedule);
        ms.assignedBy = assignedBy;
        ms.assignedAt = new Date();
        ms.clanId = resolvedClanId;
        await ms.save();
      } else {
        ms = await models.MenteeSchedule.create({ menteeId, clanId: resolvedClanId, templateId, schedule: slots, assignedBy });
      }
      results.push({ menteeId, ok: true });
    }
    return results;
  }

  async getMenteeSchedule(menteeId, clanId = null, actorId = null) {
    const { ms } = await this._findSchedule(menteeId, clanId, actorId, { soft: true });
    if (!ms) return null;

    let rawSchedule = Array.isArray(ms.schedule) ? ms.schedule : [];
    let modified = false;
    const seen = new Set();
    rawSchedule = rawSchedule.map((s, i) => {
      let id = s.id || slug(s.label) || `block-${i}`;
      if (seen.has(id)) { let n = 2; while (seen.has(`${id}-${n}`)) n += 1; id = `${id}-${n}`; }
      seen.add(id);
      if (s.id !== id) {
        modified = true;
        return { ...s, id };
      }
      return s;
    });

    if (modified) {
      ms.schedule = rawSchedule;
      ms.changed('schedule', true);
      await ms.save().catch(() => {});
    }

    const schedule = await this._enrichSchedule(menteeId, rawSchedule);
    return { templateId: ms.templateId, templateName: ms.template?.name || null, schedule };
  }

  /**
   * Attach live roadmap info to each roadmap slot: every roadmap in the chain
   * gets its name + this mentee's actual progress (started? how many steps done?).
   * This is what powers the read-only "this mentee's week" views (mentor + admin)
   * AND lets the Fill editor warn "already started" instead of silently no-op'ing.
   * Read-only enrichment under `chainDetails` — the editor's own fields are untouched.
   */
  async _enrichSchedule(menteeId, schedule) {
    const ids = new Set();
    schedule.forEach((s) => { if (s.kind === 'roadmap') (s.roadmapChain || []).forEach((r) => r && ids.add(r)); });
    if (!ids.size) return schedule.map((s) => ({ ...s }));

    const idList = [...ids];
    const [roadmaps, progresses] = await Promise.all([
      models.Roadmap.findAll({ where: { id: { [Op.in]: idList } }, attributes: ['id', 'name', 'totalTasks'] }),
      models.RoadmapProgress.findAll({ where: { roadmapId: { [Op.in]: idList }, menteeId } }),
    ]);
    const nameById = new Map(roadmaps.map((r) => [r.id, r.name]));
    const totalById = new Map(roadmaps.map((r) => [r.id, r.totalTasks || 0]));
    const progById = new Map(progresses.map((p) => [p.roadmapId, p]));

    return schedule.map((s) => {
      if (s.kind !== 'roadmap' || !Array.isArray(s.roadmapChain) || !s.roadmapChain.length) return { ...s };
      const chainDetails = s.roadmapChain.map((rid) => {
        const p = progById.get(rid);
        const total = totalById.get(rid) || 0;
        const current = p ? Math.min(p.currentStep || 0, total) : 0;
        return {
          id: rid,
          name: nameById.get(rid) || 'Roadmap',
          started: !!p,
          completed: !!(p && p.completed),
          currentStep: current,
          totalSteps: total,
          percent: total > 0 ? Math.round((current / total) * 100) : 0,
        };
      });
      return { ...s, chainDetails };
    });
  }

  /** Fill/clear one slot: kind 'roadmap' (roadmapChain) | 'recurring' (recurring) | 'empty'. */
  async updateSlot(menteeId, slotId, patch, mentorId = null, clanId = null) {
    const { ms, clanId: resolvedClanId } = await this._findSchedule(menteeId, clanId, mentorId);
    if (!ms) throw new NotFoundError('Mentee has no schedule assigned');
    await clanLifecycleService.assertClanWritable(resolvedClanId);
    const schedule = Array.isArray(ms.schedule) ? ms.schedule : [];
    let idx = schedule.findIndex((s, i) => (s.id || slug(s.label) || `block-${i}`) === slotId);
    if (idx === -1 && /^(slot|block)-\d+$/.test(slotId)) {
      const num = Number(slotId.replace(/^(slot|block)-/, ''));
      if (num >= 0 && num < schedule.length) idx = num;
    }
    if (idx === -1) throw new NotFoundError('Slot not found');

    const slot = { ...schedule[idx], id: schedule[idx].id || slotId };
    const kind = patch.kind;
    if (kind && !['roadmap', 'recurring', 'empty'].includes(kind)) throw new ValidationError('Invalid slot kind');
    if (kind) slot.kind = kind;
    // Filled with something else here: the meal's talks stop.
    if (kind && slot.playlist) { slot.playlist = null; slot.meal = null; }

    if (slot.kind === 'roadmap') {
      slot.roadmapChain = Array.isArray(patch.roadmapChain) ? patch.roadmapChain : (slot.roadmapChain || []);
      // Which step of the FIRST roadmap to start the mentee at (skip known steps).
      slot.startStep = Number.isInteger(patch.startStep) ? Math.max(0, patch.startStep) : (slot.startStep || 0);
      slot.recurring = null;
    } else if (slot.kind === 'recurring') {
      const rec = patch.recurring || slot.recurring;
      if (!rec || !rec.title || !String(rec.title).trim()) {
        throw new ValidationError('Recurring task title is required');
      }
      const savedRecipe = slot.recurring?.task;
      if (savedRecipe) {
        const config = normalizeTaskSchedule({ ...slot.recurring, ...rec }, savedRecipe.type);
        slot.recurring = { ...slot.recurring, ...config, title: String(rec.title).trim(), task: { ...savedRecipe, title: String(rec.title).trim() } };
      } else {
        let daysOfWeek = [];
        if (Array.isArray(rec.daysOfWeek) && rec.daysOfWeek.length > 0) {
          daysOfWeek = rec.daysOfWeek.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
        } else if (rec.dayOfWeek !== undefined && rec.dayOfWeek !== null && rec.dayOfWeek !== '') {
          daysOfWeek = [Number(rec.dayOfWeek)];
        }
        if (!daysOfWeek.length) daysOfWeek = [1];
        const dayOfWeek = daysOfWeek[0];

        const timeLocal = rec.timeLocal || slot.recurring?.timeLocal || '09:00';
        if (!/^\d{2}:\d{2}$/.test(timeLocal)) {
          throw new ValidationError('timeLocal must be in HH:mm format');
        }
        const startsOn = rec.startsOn || slot.recurring?.startsOn || new Date().toISOString().split('T')[0];
        const endsOn = rec.endsOn ? String(rec.endsOn).split('T')[0] : null;
        const dueOffsetDays = Number.isInteger(Number(rec.dueOffsetDays)) && Number(rec.dueOffsetDays) > 0
          ? Number(rec.dueOffsetDays)
          : (slot.recurring?.dueOffsetDays || 7);
        const intervalWeeks = Number.isInteger(Number(rec.intervalWeeks)) && Number(rec.intervalWeeks) >= 1
          ? Math.min(52, Number(rec.intervalWeeks))
          : (slot.recurring?.intervalWeeks || 1);

        slot.recurring = {
          title: String(rec.title).trim(),
          type: rec.type || 'discussion',
          recurrence: rec.recurrence || 'weekly',
          dayOfWeek,
          daysOfWeek,
          timeLocal,
          timezone: rec.timezone || slot.recurring?.timezone || ms.timezone || 'UTC',
          startsOn,
          endsOn,
          dueOffsetDays,
          intervalWeeks,
          clanId: ms.clanId || null,
          mentorId: mentorId || slot.recurring?.mentorId || ms.assignedBy || null,
        };
      }
      // Keep materializer scoped to this schedule's clan (standing vs cohort).
      if (slot.recurring) slot.recurring = { ...slot.recurring, clanId: ms.clanId || slot.recurring.clanId || null };
      slot.roadmapChain = [];
    } else if (slot.kind === 'empty') {
      slot.roadmapChain = [];
      slot.recurring = null;
    }
    if (patch.bookable !== undefined) slot.bookable = !!patch.bookable;

    schedule[idx] = slot;
    ms.schedule = schedule;
    ms.changed('schedule', true);
    await ms.save();

    // Filling a roadmap slot kicks off the chain's first roadmap (non-fatal if the
    // mentee can't be assigned yet - e.g. no enrollment).
    let chainStarted = null;
    if (slot.kind === 'roadmap' && mentorId && Array.isArray(slot.roadmapChain) && slot.roadmapChain.length) {
      try {
        const started = await linearRoadmapService.startChainHead(
          mentorId, menteeId, slot.id, slot.roadmapChain, slot.startStep || 0, ms.clanId || clanId || null,
        );
        if (started) chainStarted = slot.roadmapChain[0];
      } catch (_) { /* slot config still saved; start is best-effort */ }
    }
    return { ...slot, chainStarted };
  }

  /**
   * Apply one slot's config (kind + roadmapChain/recurring) to EVERY mentee this
   * mentor assigned the schedule to, for the matching slot id. The "40 students"
   * shortcut: configure a block once, push it to all, then tweak individuals.
   * Returns { applied } (how many mentee schedules had the slot).
   */
  /**
   * Push one block's contents to a whole roster.
   *
   * It now LEAVES ALONE anybody who has made that block their own, and says
   * whose it skipped. Before, this overwrote every copy unconditionally: a
   * mentee who had moved their deep-work block to the evening because they work
   * evenings would find it back at 10am with no explanation and no way to tell
   * it had happened. A mentor pushing an update to twenty people should not have
   * to choose between keeping everyone in step and bulldozing the few who have
   * adapted it — so they get both, plus the names.
   *
   * A mentee's OWN block is never touched either, whatever it is called. That
   * one is not a copy of anything.
   *
   * `force: true` is the deliberate override, for when the point really is to
   * reset everybody.
   *
   * `clanId` is the clan the mentor has open, and keeps this inside it. The same
   * template in two clans gives both the same block ids, so without it one
   * clan's work was given to the other's mentees.
   */
  async applySlotToAll(mentorId, slotId, patch, menteeIds = null, { force = false, clanId = null } = {}) {
    const where = Array.isArray(menteeIds)
      ? { menteeId: menteeIds, assignedBy: mentorId }
      : { assignedBy: mentorId };
    const schedules = await models.MenteeSchedule.findAll({
      where,
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName'], required: false }],
    });
    let applied = 0;
    const skipped = [];
    for (const ms of schedules) {
      const sched = Array.isArray(ms.schedule) ? ms.schedule : [];
      let idx = sched.findIndex((s, i) => (s.id || slug(s.label) || `block-${i}`) === slotId);
      if (idx === -1 && /^(slot|block)-\d+$/.test(slotId)) {
        const num = Number(slotId.replace(/^(slot|block)-/, ''));
        if (num >= 0 && num < sched.length) idx = num;
      }
      if (idx === -1) continue;
      if (clanId && !await isScheduleOfClan(ms, clanId)) continue;

      const slot = sched[idx];
      const theirs = slot.owner === 'mentee' || slot.editedByMentee === true;
      if (theirs && !force) {
        skipped.push({
          menteeId: ms.menteeId,
          name: [ms.mentee?.firstName, ms.mentee?.lastName].filter(Boolean).join(' ') || 'A mentee',
          reason: slot.owner === 'mentee' ? 'their own block' : 'they changed this block',
        });
        continue;
      }

      const targetSlotId = slot.id || slotId;
      // Pass each row's clanId so dual-clan mentees get the right schedule updated.
      await this.updateSlot(ms.menteeId, targetSlotId, patch, mentorId, ms.clanId || null);
      applied += 1;
    }
    return { applied, skipped };
  }

  /**
   * Immediately materialize tasks for a recurring slot across assigned/selected mentees.
   */
  async activateSlot(mentorId, slotId, menteeIds = null, { clanId = null } = {}) {
    const recurringSlotMaterializer = require('./recurringSlotMaterializer');
    return recurringSlotMaterializer.activateSlotForMentor(mentorId, slotId, menteeIds, { clanId });
  }
}

module.exports = new ScheduleTemplateService();
