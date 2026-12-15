const crypto = require('crypto');
const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { labelledResponses } = require('../utils/intakeResponses');
const { createAuditLog } = require('../utils/auditContext');

/**
 * Evidence-based level placement for intake applicants.
 *
 * Applicants self-select a level on the apply form; nothing verifies it, so a
 * "Beginner" with three years of experience (or an "Advanced" who has never
 * shipped anything) stays misplaced. This reads what they actually wrote —
 * intake answers, assessment answers, score — and recommends a level.
 *
 * The split matters:
 *   - the AI only EXTRACTS evidence: per criterion true/false/unclear plus a
 *     verbatim quote from the applicant's own words,
 *   - a DETERMINISTIC rule then decides the level from those verdicts.
 * The policy stays the admin's, identical for every applicant and auditable —
 * the model never silently promotes anyone.
 *
 * Rules live on the cohort (`levelRules`) so they're set before review starts
 * and can be edited any time; a cohort without them gets the defaults below.
 */

/** Conservative: only an explicit `true` counts. `unclear`/null never promotes. */
const isMet = (v) => v === true;

/**
 * Default criteria — the Dev-Weekends model, which is a good general shape:
 * a top criterion strong enough to qualify on its own, plus supporting ones
 * where any two together qualify. Every field here is editable per cohort.
 */
function defaultCriteriaForTopLevel() {
  return [
    {
      key: 'experience_1yr',
      label: '1+ year of real experience',
      how: 'True only when the answers clearly show at least 12 months of real software work — a job title, company or client, with dates. Substantive dated internships count. Course projects, bootcamps and tutorial work do NOT count. Use unclear when there is nothing to judge from.',
      soloQualifies: true,
    },
    {
      key: 'production_fullstack',
      label: 'Multi-vendor / production-grade full-stack project',
      how: 'True when they describe a real production full-stack effort — multi-vendor, multi-tenant, or genuinely deployed and used by real people, with frontend, backend and persistence. Their own role and the hard parts should be clear. Tutorial clones and course assignments do NOT count.',
      soloQualifies: false,
    },
    {
      key: 'leetcode_150_plus',
      label: 'LeetCode 150–200+ problems solved',
      how: 'True when they state a solved count of roughly 150 or more, link a profile with credible activity, or show contest history. A count below 150, or a generic "I practise LeetCode" with no number, is False.',
      soloQualifies: false,
    },
    {
      key: 'dw_bronze',
      label: 'Dev Weekends bronze certification',
      how: 'True when they name a Dev Weekends credential — bronze or above (silver, gold). Otherwise False.',
      soloQualifies: false,
    },
  ];
}

function defaultCriteriaForMiddleLevel() {
  // DW's model has no separate bar for L1: it is where a coding-track applicant
  // lands when they don't clear the top level. Add criteria here only if you
  // want a middle level someone must actively qualify for.
  return [];
}

class LevelRecommendationService {
  // ── Rules ────────────────────────────────────────────────────────────────
  /**
   * The cohort's level rules, seeded from the defaults when unset. Levels are
   * ordered highest-first (the order they're evaluated in); the lowest level is
   * the base everyone falls back to.
   */
  async getRules(cohortId) {
    const cohort = await models.Cohort.findByPk(cohortId);
    if (!cohort) throw new NotFoundError('Cohort not found');
    const levels = Array.isArray(cohort.levels) ? cohort.levels : [];
    const stored = cohort.levelRules;
    /*
     * The intake's automation switches, both on unless an admin turns them off:
     *   autoReview  Pathment AI reviews each applicant on its own (on apply, or
     *               when their assessment comes in) and SETS their level; off,
     *               a review only recommends and an admin applies it.
     *   readGithub  the review reads the applicant's public GitHub as evidence.
     */
    const automation = {
      autoReview: stored?.autoReview !== false,
      readGithub: stored?.readGithub !== false,
    };

    if (stored && Array.isArray(stored.levels) && stored.levels.length) {
      // Drop rules whose level no longer exists (the admin renamed/removed it).
      const valid = new Set(levels.map((l) => l.key));
      const baseKey = valid.has(stored.baseLevelKey) ? stored.baseLevelKey : (levels[0] ? levels[0].key : null);
      return {
        levels: stored.levels.filter((r) => valid.has(r.levelKey)),
        baseLevelKey: baseKey,
        fallthroughLevelKey: valid.has(stored.fallthroughLevelKey)
          ? stored.fallthroughLevelKey
          : (levels[1] ? levels[1].key : baseKey),
        baseLevelLocked: stored.baseLevelLocked !== false,
        cohortLevels: levels,
        seeded: false,
        ...automation,
      };
    }
    return { ...this.defaultRules(levels), cohortLevels: levels, seeded: true, ...automation };
  }

  /**
   * Defaults for a cohort's level list. `levels` is in the admin's own order
   * (lowest → highest), so the LAST entry is the top level.
   */
  defaultRules(levels = []) {
    if (!levels.length) return { levels: [], baseLevelKey: null };
    if (levels.length === 1) return { levels: [], baseLevelKey: levels[0].key };

    const ordered = [...levels];
    const base = ordered[0];
    const top = ordered[ordered.length - 1];
    const middles = ordered.slice(1, -1);

    const rules = [
      { levelKey: top.key, minMet: 2, criteria: defaultCriteriaForTopLevel() },
      ...middles.map((m) => ({ levelKey: m.key, minMet: 1, criteria: defaultCriteriaForMiddleLevel() })),
    ];
    // Highest first — the engine takes the first level whose bar is cleared.
    // Anyone who applied ABOVE the base level and clears nothing lands on the
    // lowest non-base level, NOT the base: the base track sits a different
    // assessment entirely, so dropping a coding-track applicant into it would
    // be a placement error, not a demotion.
    return {
      levels: rules,
      baseLevelKey: base.key,
      fallthroughLevelKey: ordered[1] ? ordered[1].key : base.key,
      baseLevelLocked: true,
    };
  }

  /** Replace the cohort's rules (validated). */
  async setRules(cohortId, rules) {
    const cohort = await models.Cohort.findByPk(cohortId);
    if (!cohort) throw new NotFoundError('Cohort not found');
    const levels = Array.isArray(cohort.levels) ? cohort.levels : [];
    const validKeys = new Set(levels.map((l) => l.key));

    if (!rules || !Array.isArray(rules.levels)) throw new ValidationError('levels must be an array');
    const cleaned = rules.levels.map((r) => {
      if (!validKeys.has(r.levelKey)) throw new ValidationError(`Unknown level: ${r.levelKey}`);
      const criteria = (Array.isArray(r.criteria) ? r.criteria : []).map((c, i) => {
        const label = String(c.label || '').trim();
        if (!label) throw new ValidationError('Every criterion needs a label');
        return {
          key: String(c.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_')).slice(0, 60) || `c_${i}`,
          label: label.slice(0, 160),
          how: String(c.how || '').trim().slice(0, 2000),
          soloQualifies: c.soloQualifies === true,
        };
      });
      const minMet = Number.isFinite(Number(r.minMet)) ? Math.max(1, Math.trunc(Number(r.minMet))) : 1;
      return { levelKey: r.levelKey, minMet, criteria };
    });

    const baseLevelKey = validKeys.has(rules.baseLevelKey) ? rules.baseLevelKey : (levels[0] ? levels[0].key : null);
    // Keep what this form does not edit (the automation switches, fall-through).
    const prev = cohort.levelRules || {};
    await cohort.update({ levelRules: {
      ...prev,
      levels: cleaned,
      baseLevelKey,
      ...(rules.autoReview !== undefined ? { autoReview: rules.autoReview !== false } : {}),
      ...(rules.readGithub !== undefined ? { readGithub: rules.readGithub !== false } : {}),
      ...(rules.baseLevelLocked !== undefined ? { baseLevelLocked: rules.baseLevelLocked !== false } : {}),
    } });
    return this.getRules(cohortId);
  }

  /** Turn the intake's automatic AI review / GitHub reading on or off. */
  async setAutomation(cohortId, { autoReview, readGithub } = {}) {
    const cohort = await models.Cohort.findByPk(cohortId);
    if (!cohort) throw new NotFoundError('Cohort not found');
    const prev = cohort.levelRules || {};
    await cohort.update({ levelRules: {
      ...prev,
      ...(autoReview !== undefined ? { autoReview: Boolean(autoReview) } : {}),
      ...(readGithub !== undefined ? { readGithub: Boolean(readGithub) } : {}),
    } });
    return this.getRules(cohortId);
  }

  // ── The deterministic decision ───────────────────────────────────────────
  /**
   * Given per-criterion verdicts, pick the level. Evaluated highest-first: a
   * level is reached when ANY solo-qualifying criterion is met, or when at
   * least `minMet` of its criteria are met. Otherwise fall through to base.
   * Pure and synchronous — same inputs always give the same placement.
   */
  decide(rules, verdicts = {}, selfSelectedLevel = null) {
    const trail = [];
    const baseKey = rules.baseLevelKey || null;

    // Someone who applied on the BASE track sat a different assessment, so
    // there's nothing comparable to promote them on — leave them where they
    // are. (Turn off with baseLevelLocked: false to let the criteria move them.)
    if (rules.baseLevelLocked !== false && baseKey && selfSelectedLevel === baseKey) {
      return { levelKey: baseKey, via: 'base-locked', metKeys: [], trail };
    }

    for (const rule of (rules.levels || [])) {
      const met = (rule.criteria || []).filter((c) => isMet(verdicts[c.key]));
      const solo = met.find((c) => c.soloQualifies);
      if (solo) {
        trail.push({ levelKey: rule.levelKey, reached: true, via: 'solo', criterion: solo.key, met: met.map((c) => c.key) });
        return { levelKey: rule.levelKey, via: 'solo', soloCriterion: solo.key, metKeys: met.map((c) => c.key), trail };
      }
      if (met.length >= rule.minMet) {
        trail.push({ levelKey: rule.levelKey, reached: true, via: 'count', met: met.map((c) => c.key) });
        return { levelKey: rule.levelKey, via: 'count', metKeys: met.map((c) => c.key), trail };
      }
      trail.push({ levelKey: rule.levelKey, reached: false, met: met.map((c) => c.key), needed: rule.minMet });
    }
    // Cleared nothing. A base-track applicant stays at base; anyone who applied
    // above it lands on the lowest non-base level rather than being dropped
    // into a track they never applied for.
    const appliedAboveBase = selfSelectedLevel && baseKey && selfSelectedLevel !== baseKey;
    const landing = appliedAboveBase ? (rules.fallthroughLevelKey || baseKey) : baseKey;
    return { levelKey: landing, via: appliedAboveBase ? 'fallthrough' : 'base', metKeys: [], trail };
  }

  /** Plain-English "why", so the reviewer never sees an unexplained level. */
  buildReason(rules, decision, verdicts, labelFor) {
    const nameOf = (lvlKey) => labelFor(lvlKey) || lvlKey || 'the base level';
    if (decision.via === 'base-locked') {
      return `Kept at ${nameOf(decision.levelKey)}: they applied on this track and sat its assessment, so there is nothing comparable to move them on.`;
    }
    if (decision.via === 'solo') {
      const c = (rules.levels || []).flatMap((r) => r.criteria || []).find((x) => x.key === decision.soloCriterion);
      return `Placed at ${nameOf(decision.levelKey)}: met "${c ? c.label : decision.soloCriterion}", which qualifies on its own.`;
    }
    if (decision.via === 'count') {
      const rule = (rules.levels || []).find((r) => r.levelKey === decision.levelKey);
      const labels = (rule?.criteria || []).filter((c) => decision.metKeys.includes(c.key)).map((c) => `"${c.label}"`);
      return `Placed at ${nameOf(decision.levelKey)}: met ${decision.metKeys.length} of the ${rule?.criteria.length || 0} criteria (${labels.join(', ')}), meeting the bar of ${rule?.minMet}.`;
    }
    const via = decision.via === 'fallthrough' ? 'Placed at' : 'Placed at';
    const missed = (rules.levels || []).map((r) => {
      const met = (r.criteria || []).filter((c) => isMet(verdicts[c.key])).length;
      return `${nameOf(r.levelKey)} (met ${met} of ${r.criteria.length}, needs ${r.minMet})`;
    });
    return missed.length
      ? `${via} ${nameOf(decision.levelKey)}: did not clear ${missed.join('; ')}.`
      : `${via} ${nameOf(decision.levelKey)}.`;
  }

  // ── Has anything new happened? ───────────────────────────────────────────
  /**
   * Everything a review is decided on, as one short string: their own pick,
   * their form answers, and the state of their assessment attempt.
   *
   * The automatic review runs again on every re-save of the form and every
   * assessment revision. The model extracts evidence rather than inventing a
   * level, but it is not perfectly deterministic, so re-running it on the SAME
   * evidence could land somewhere else — and a moved level cancels the
   * candidate's level-targeted work, hands out the new level's, and emails
   * them about it. Equal fingerprints mean there is nothing new to judge.
   */
  fingerprintOf(application, submission = null) {
    const answers = crypto.createHash('sha1')
      .update(JSON.stringify(application.responses || {}))
      .digest('hex').slice(0, 12);
    const attempt = submission
      ? `${submission.id}:${submission.submittedAt ? new Date(submission.submittedAt).toISOString() : 'open'}:${submission.submissionCount || 0}`
      : 'none';
    // Same chain `recommendForApplication` reads their pick from, so a row that
    // predates the column fingerprints the same value it is about to be pinned to.
    const pick = application.selfSelectedLevel || application.levelEvidence?.selfSelected || application.level || '-';
    return [pick, answers, attempt].join('|');
  }

  /** `fingerprintOf` for an application, reading its latest attempt. */
  async evidenceFingerprint(application) {
    const submission = await models.AssessmentSubmission.findOne({
      where: { applicationId: application.id },
      order: [['submittedAt', 'DESC']],
      attributes: ['id', 'submittedAt', 'submissionCount'],
    });
    return this.fingerprintOf(application, submission);
  }

  // ── The AI evidence pass ─────────────────────────────────────────────────
  /** Everything the applicant actually wrote, as grading context. */
  async _evidenceFor(application, { readGithub = true } = {}) {
    // Resolve each answer against the question that was actually asked — the
    // model can't judge "1+ year of experience" from `q_1a2b3c: 2 years`.
    const cohort = await models.Cohort.findByPk(application.cohortId, { attributes: ['intakeFormSchema'] });
    const lines = labelledResponses(application.responses, cohort && cohort.intakeFormSchema);

    let answerBlock = '';
    const sub = await models.AssessmentSubmission.findOne({
      where: { applicationId: application.id },
      order: [['submittedAt', 'DESC']],
    });
    if (sub && sub.assessmentId) {
      const assessment = await models.Assessment.findByPk(sub.assessmentId, {
        include: [{ model: models.AssessmentQuestion, as: 'questions' }],
      });
      const questions = [...((assessment && assessment.questions) || [])].sort((a, b) => a.position - b.position);
      const answers = sub.answers || {};
      const parts = [];
      for (const q of questions) {
        const a = answers[q.id] || {};
        let text = '';
        if (q.type === 'mcq' || q.type === 'multi_select') {
          const byId = new Map((q.options || []).map((o) => [o.id, o.label]));
          text = (a.optionIds || []).map((id) => byId.get(id) || id).join('; ');
        } else if (q.type === 'file_upload') text = a.fileUrl ? `(file: ${a.fileName || a.fileUrl})` : '';
        else if (q.type === 'external_link') text = a.link || '';
        else text = a.text || '';
        if (text) parts.push(`Q: ${q.prompt}\nA: ${text}`);
      }
      answerBlock = parts.join('\n\n');
    }
    // Their public GitHub, read rather than taken on trust.
    const github = readGithub
      ? await require('../utils/githubProfile').githubEvidence(lines, application.responses).catch(() => null)
      : null;
    return { profileLines: lines, answerBlock, submission: sub, github };
  }

  /**
   * Recommend a level for ONE applicant. The AI returns a verdict + verbatim
   * quote per criterion; the rule engine decides. Stores both on the
   * application so the reviewer can see exactly why.
   */
  async recommendForApplication(applicationId, actorId) {
    const groqService = require('./groqService');
    const application = await models.Application.findByPk(applicationId);
    if (!application) throw new NotFoundError('Application not found');

    const rules = await this.getRules(application.cohortId);
    const allCriteria = (rules.levels || []).flatMap((r) => r.criteria || []);
    if (!allCriteria.length) {
      return { applicationId, recommended: false, reason: 'no_level_rules' };
    }

    const { profileLines, answerBlock, submission, github } = await this._evidenceFor(application, { readGithub: rules.readGithub !== false });
    const labelFor = (key) => (rules.cohortLevels || []).find((l) => l.key === key)?.label || key;

    /*
     * The applicant's OWN pick, never the level we last decided for them.
     * `level` is overwritten with the review's own answer (that is what applying
     * a recommendation means), so reading it here would feed this pass its
     * previous output: the base-track lock and the fall-through both branch on
     * it, so a second run could land somewhere else, swap the candidate's
     * level-targeted work and email them about it. Older rows have no column
     * value — fall back to what the first review recorded, then to `level`.
     */
    const selfSelected = application.selfSelectedLevel
      || application.levelEvidence?.selfSelected
      || application.level
      || null;

    const criteriaBlock = allCriteria
      .map((c) => `- key: ${c.key}\n  criterion: ${c.label}\n  how to judge: ${c.how || '(judge on the plain meaning of the criterion)'}`)
      .join('\n');

    const prompt = [
      `LEVELS AVAILABLE: ${(rules.cohortLevels || []).map((l) => l.label).join(' · ') || '(none)'}`,
      `APPLICANT SELF-SELECTED: ${labelFor(selfSelected) || '(none)'}`,
      application.assessmentScore != null ? `ASSESSMENT SCORE: ${application.assessmentScore}` : '',
      '',
      'CRITERIA TO VERIFY:',
      criteriaBlock,
      '',
      'APPLICANT PROFILE (their intake answers):',
      profileLines.length ? profileLines.join('\n') : '(none)',
      '',
      'ASSESSMENT ANSWERS:',
      answerBlock || '(no assessment answers)',
      '',
      'GITHUB (fetched from their public profile, factual):',
      github ? github.lines.join('\n') : '(no GitHub given)',
    ].filter(Boolean).join('\n');

    const raw = await groqService.generateText({
      feature: 'assessment',
      userId: actorId,
      // Reviewing an intake is admin work, whoever holds the grant.
      orgKey: true,
      temperature: 0.1,
      maxTokens: Math.min(2000, 220 * allCriteria.length + 300),
      system: [
        'You verify placement criteria for a training-program applicant. You do NOT choose their level — you only report, for each criterion, whether the applicant\'s own words prove it.',
        'For EACH criterion return exactly one verdict: true (the evidence clearly proves it), false (the evidence clearly contradicts it or is plainly absent), or unclear (you cannot tell).',
        'Be conservative: only answer true when a specific, concrete detail supports it. Claims with no substance ("I am passionate about coding", "I know many technologies") are NOT evidence. When torn, answer unclear — never guess true.',
        'Every true or false MUST carry `quote`: a short VERBATIM extract from the applicant\'s text OR from the GITHUB block that justifies it. Never invent or paraphrase a quote; leave it empty only for unclear.',
        'The GITHUB block is fetched from their public profile and is factual: use it to confirm or contradict what they claim (real projects, languages, recent activity, account age). A GitHub with no repositories of their own does not prove experience.',
        'Also report `coherence`: one short line if their claims contradict the quality of their answers (e.g. claims years of experience but the answers read as a beginner), else an empty string.',
        'Reply with STRICT JSON only, no text outside it: {"criteria":[{"key":"<exact key given>","verdict":"true|false|unclear","quote":"<verbatim or empty>","note":"<one short sentence>"}],"coherence":"<one line or empty>"}.',
      ].join(' '),
      prompt,
    });

    let parsed = {};
    try {
      const m = raw.match(/\{[\s\S]*\}/);
      parsed = m ? JSON.parse(m[0]) : {};
    } catch { parsed = {}; }

    const byKey = new Map(allCriteria.map((c) => [c.key, c]));
    const verdicts = {};
    const details = {};
    for (const row of (Array.isArray(parsed.criteria) ? parsed.criteria : [])) {
      const c = row && byKey.get(String(row.key));
      if (!c) continue;
      const v = String(row.verdict || '').toLowerCase();
      const verdict = v === 'true' ? true : v === 'false' ? false : null;
      verdicts[c.key] = verdict;
      details[c.key] = {
        verdict,
        quote: row.quote ? String(row.quote).slice(0, 500) : '',
        note: row.note ? String(row.note).slice(0, 300) : '',
      };
    }
    // Anything the model skipped stays unknown rather than silently counting.
    for (const c of allCriteria) {
      if (!(c.key in verdicts)) { verdicts[c.key] = null; details[c.key] = { verdict: null, quote: '', note: 'not assessed' }; }
    }

    /*
     * The base-track lock exists because the base level sits a DIFFERENT
     * assessment, so its score says nothing about the levels above. Someone
     * who sat no assessment at all was judged on the same form (and GitHub)
     * as everyone else, so the criteria decide for them too.
     */
    const effectiveRules = submission ? rules : { ...rules, baseLevelLocked: false };
    const decision = this.decide(effectiveRules, verdicts, selfSelected);
    const reason = this.buildReason(effectiveRules, decision, verdicts, labelFor);

    // If nothing could be judged, the criteria don't match what this cohort's
    // form/assessment actually asks — surface that instead of silently placing
    // everyone at the base level.
    const judged = Object.values(details).filter((d) => d.verdict !== null).length;
    const quoted = Object.values(details).filter((d) => d.quote).length;

    const evidence = {
      evidenceThin: judged === 0,
      judgedCount: judged,
      quotedCount: quoted,
      criteriaCount: allCriteria.length,
      criteria: details,
      decision: { via: decision.via, metKeys: decision.metKeys, trail: decision.trail },
      reason,
      coherence: parsed.coherence ? String(parsed.coherence).slice(0, 300) : '',
      selfSelected,
      // What this verdict was reached on — so the automatic review can tell
      // that nothing has changed and leave the applicant's level alone.
      fingerprint: this.fingerprintOf(application, submission),
      github: github ? { username: github.username, read: !/could not be read|does not exist/.test(github.lines[0] || '') } : null,
      matchesSelfSelected: selfSelected === (decision.levelKey || null),
      submissionId: submission ? submission.id : null,
      at: new Date().toISOString(),
    };

    await application.update({
      recommendedLevel: decision.levelKey,
      levelEvidence: evidence,
      // Pin the applicant's own pick the first time anything reviews them, so a
      // row created before the column existed can never lose it to the review.
      ...(application.selfSelectedLevel ? {} : { selfSelectedLevel: selfSelected }),
    });
    return { applicationId, recommended: true, recommendedLevel: decision.levelKey, evidence };
  }

  /** Apply the recommendation as the applicant's actual level (admin action). */
  async applyRecommendation(applicationId, actorId = null) {
    const application = await models.Application.findByPk(applicationId);
    if (!application) throw new NotFoundError('Application not found');
    if (!application.recommendedLevel) throw new ValidationError('No recommendation to apply — run level recommendation first');
    return this.confirmLevel(applicationId, application.recommendedLevel, actorId);
  }

  /**
   * A human settles the level.
   *
   * This is what the rest of the intake waits for: the paper goes out on the
   * review's answer so nobody is blocked, but placement and level-based work
   * only move once somebody has accepted the level.
   *
   * An override that lands AFTER the applicant has sat their paper is flagged
   * rather than acted on. Re-papering somebody who has finished would throw
   * away work they have already done, and silently leaving it would score them
   * against a paper written for another level — so a human is told instead.
   */
  async confirmLevel(applicationId, level, actorId = null) {
    const application = await models.Application.findByPk(applicationId);
    if (!application) throw new NotFoundError('Application not found');

    const next = level ? String(level).trim() : null;
    const cohort = await models.Cohort.findByPk(application.cohortId, { attributes: ['id', 'levels'] });
    const known = Array.isArray(cohort?.levels) ? cohort.levels : [];
    if (known.length && next && !known.some((l) => l.key === next)) {
      throw new ValidationError('Choose one of this intake\'s levels');
    }

    const moved = next !== (application.level || null);
    const sat = moved && Boolean(await models.AssessmentSubmission.findOne({
      where: { applicationId: application.id }, attributes: ['id'],
    }));

    await application.update({
      level: next,
      levelSource: 'admin',
      levelConfirmedAt: new Date(),
      levelConfirmedBy: actorId,
      ...(sat ? { levelChangedAfterAssessment: true } : {}),
    });
    await createAuditLog({
      userId: actorId,
      action: 'APPLICATION_LEVEL_CONFIRMED',
      entityType: 'Application',
      entityId: application.id,
      newValues: { level: next, movedAfterAssessment: sat },
    }).catch(() => {});
    return application;
  }
}

/**
 * Settle many applicants' levels at once — what the single "confirm level"
 * button does, for a selection.
 *
 * `use` says which level each one gets:
 *   - 'recommended': the review's suggestion;
 *   - 'self': the level they picked on the form (stored, or read from the
 *     raw "Your level" answer of rows imported before the import read it);
 *   - 'level': the one `level` given, for everybody.
 * Somebody without the chosen level is skipped and says why. `dry` reports
 * what would happen and changes nothing, so the screen can show the counts
 * before anyone presses Approve.
 */
LevelRecommendationService.prototype.bulkConfirmLevels = async function bulkConfirmLevels(
  cohortId, applicationIds, { use = 'recommended', level = null, dry = false } = {}, actorId = null,
) {
  const { Op } = require('sequelize');
  const { levelFromCell } = require('./applicationService');
  if (!['recommended', 'self', 'level'].includes(use)) throw new ValidationError('Choose which level to approve');
  const ids = [...new Set((applicationIds || []).filter(Boolean))];
  if (!ids.length) throw new ValidationError('Select at least one applicant');
  if (ids.length > 1000) throw new ValidationError('Approve at most 1000 at a time');

  const cohort = await models.Cohort.findByPk(cohortId, { attributes: ['id', 'levels'] });
  if (!cohort) throw new NotFoundError('Intake not found');
  const levels = Array.isArray(cohort.levels) ? cohort.levels : [];
  if (use === 'level' && !levels.some((l) => l.key === level)) throw new ValidationError('Choose one of this intake\'s levels');

  const apps = await models.Application.findAll({
    where: { id: { [Op.in]: ids }, cohortId },
    attributes: ['id', 'level', 'levelConfirmedAt', 'recommendedLevel', 'selfSelectedLevel', 'levelEvidence', 'responses'],
  });
  const ownAnswer = (a) => a.selfSelectedLevel
    || a.levelEvidence?.selfSelected
    || levelFromCell(Object.entries(a.responses || {}).find(([k]) => /^(your\s*)?level$/i.test(String(k).trim()))?.[1], levels)
    || null;

  const plan = [];
  const skipped = ids.filter((id) => !apps.some((a) => a.id === id)).map((id) => ({ id, reason: 'Not in this intake' }));
  for (const a of apps) {
    const next = use === 'recommended' ? a.recommendedLevel : use === 'self' ? ownAnswer(a) : level;
    if (!next) {
      skipped.push({ id: a.id, reason: use === 'recommended' ? 'No suggested level yet: run Check levels first' : 'No level on their form' });
      continue;
    }
    plan.push({ id: a.id, level: next, changes: next !== (a.level || null), alreadyConfirmed: Boolean(a.levelConfirmedAt) && next === a.level });
  }

  const byLevel = {};
  for (const p of plan) byLevel[p.level] = (byLevel[p.level] || 0) + 1;
  const summary = {
    toApprove: plan.length,
    changing: plan.filter((p) => p.changes).length,
    alreadyConfirmed: plan.filter((p) => p.alreadyConfirmed).length,
    byLevel,
    skipped,
  };
  if (dry) return { ...summary, dry: true };

  const automation = require('./poolAutomationService');
  const failed = [];
  for (const p of plan) {
    try {
      // Keep the applicant's own pick on record when it was only in the raw answer.
      if (use === 'self') {
        const a = apps.find((x) => x.id === p.id);
        if (!a.selfSelectedLevel) await a.update({ selfSelectedLevel: p.level });
      }
      await this.confirmLevel(p.id, p.level, actorId);
      await automation.afterLevelSettled(p.id).catch(() => {});
    } catch (error) {
      failed.push({ id: p.id, reason: error.message });
    }
  }
  return { ...summary, approved: plan.length - failed.length, failed };
};

module.exports = new LevelRecommendationService();
module.exports.defaultCriteriaForTopLevel = defaultCriteriaForTopLevel;
module.exports.defaultCriteriaForMiddleLevel = defaultCriteriaForMiddleLevel;
