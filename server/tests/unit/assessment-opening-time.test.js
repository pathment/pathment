'use strict';

/**
 * An intake's assessment opens at a set time. Before it, the server neither
 * sends the questions nor starts an attempt; after the last time to start,
 * whoever already began keeps the time they were given.
 */
const { models } = require('../../src/db');
const publicIntake = require('../../src/services/publicIntakeService');
const assessmentService = require('../../src/services/assessmentService');
const cohortIntake = require('../../src/services/cohortIntakeService');
const pipeline = require('../../src/services/assessmentPipelineService');
const emailService = require('../../src/services/emailService');
const { assessmentWindow, onOwnClock, describeMoment, isTimeZone } = require('../../src/utils/assessmentWindow');
const { zonedWallClockToUtc } = require('../../src/utils/timezone');

const MIN = 60 * 1000;
const fromNow = (ms) => new Date(Date.now() + ms);
const SECRET = 'What is the secret of question one?';

const paper = (extra = {}) => ({
  id: 'paper', title: 'Qantara', timeLimitMins: 40, enforceTimeLimit: true, proctored: true, status: 'published',
  questions: [
    { id: 'q1', type: 'mcq', prompt: SECRET, required: true, position: 0, options: [{ id: 'a', label: 'Option alpha' }, { id: 'b', label: 'B' }], correctOptionIds: ['a'], config: { section: 'Part one' } },
    { id: 'q2', type: 'code', prompt: 'Write it', required: false, position: 1, options: [], config: { section: 'Part two', starterCode: 'const starter = 1;' } },
  ],
  ...extra,
});

/** The service with its rows stubbed. Returns the attempt row so tests can look at it. */
function given({ cohort = {}, assessment = paper(), submission = null, application = {} } = {}) {
  const row = submission && {
    id: 's1', answers: {}, proctorLog: [], submissionCount: 1, updatedAt: new Date(), ...submission,
    update: jest.fn(async function update(p) { Object.assign(this, p); return this; }), reload: jest.fn(async function reload() { return this; }),
  };
  const app = {
    id: 'app1', status: 'assessment_sent', email: 'a@example.com', linkOpenedAt: new Date(), assessmentInvitedAt: fromNow(-60 * MIN), responses: {},
    update: jest.fn(async function update(p) { Object.assign(this, p); return this; }),
    ...application,
    cohort: { id: 'c1', name: 'Intake', assessmentMode: 'on_invite', assessmentRequired: true, timezone: 'Asia/Karachi', levels: [], intakeFormSchema: [], ...cohort },
  };
  jest.spyOn(publicIntake, '_findByAccessToken').mockResolvedValue(app);
  jest.spyOn(assessmentService, 'ensureAssignedAssessment').mockResolvedValue('paper');
  jest.spyOn(assessmentService, 'getAssessment').mockResolvedValue(assessment);
  jest.spyOn(models.AssessmentSubmission, 'findOne').mockResolvedValue(row);
  jest.spyOn(models.AssessmentSubmission, 'create').mockImplementation(async (v) => ({ id: 's1', proctorLog: [], updatedAt: new Date(), ...v }));
  jest.spyOn(require('../../src/proctoring/media'), 'appendProctorEvents').mockResolvedValue();
  jest.spyOn(require('../../src/services/poolAutomationService'), 'safely').mockImplementation(() => {});
  return { app, row };
}
const begin = () => publicIntake.startAssessment('t', { capabilities: ['screen', 'video', 'audio'] });

afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

describe('before it opens', () => {
  const cohort = { assessmentOpensAt: fromNow(30 * MIN), assessmentDeadline: fromNow(180 * MIN) };

  it('says when, and sends no question wording, options or starter code', async () => {
    given({ cohort });
    const out = await publicIntake.getApplicationStatus('t');
    expect(out).toMatchObject({ assessmentNotOpen: true, canEditAssessment: false, assessmentTimezone: 'Asia/Karachi' });
    expect(out.assessmentOpensAt).toEqual(cohort.assessmentOpensAt);
    expect(out.assessment.questions).toHaveLength(2);
    const wire = JSON.stringify(out);
    for (const secret of [SECRET, 'Option alpha', 'const starter', 'correctOptionIds']) expect(wire).not.toContain(secret);
  });

  it('holds back an untimed, unproctored paper too', async () => {
    given({ cohort, assessment: paper({ proctored: false, enforceTimeLimit: false }) });
    expect(JSON.stringify(await publicIntake.getApplicationStatus('t'))).not.toContain(SECRET);
  });

  it('refuses every way in, with a code the client can read', async () => {
    given({ cohort });
    const doors = {
      start: begin,
      draft: () => publicIntake.saveAssessmentDraft('t', { q1: { optionIds: ['a'] } }),
      submit: () => publicIntake.submitAssessment('t', { q1: { optionIds: ['a'] } }),
      upload: () => publicIntake.uploadAssessmentFile('t', { buffer: Buffer.from('x') }),
      proctor: () => publicIntake.logAssessmentProctor('t', []),
      snapshot: () => publicIntake.uploadAssessmentSnapshot('t', {}),
      sign: () => publicIntake.signAssessmentVideo('t', 'q1'),
      attach: () => publicIntake.attachAssessmentVideo('t', 'q1', {}),
    };
    for (const [name, open] of Object.entries(doors)) {
      // eslint-disable-next-line no-await-in-loop
      const error = await open().then(() => null, (e) => e);
      expect([name, error?.code]).toEqual([name, 'ASSESSMENT_NOT_OPEN']);
    }
    expect(models.AssessmentSubmission.create).not.toHaveBeenCalled();
  });

  it('opens on the server clock, to the second', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-26T11:59:59.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    given({ cohort: { assessmentOpensAt: new Date('2026-12-26T12:00:00.000Z') } });
    await expect(begin()).rejects.toMatchObject({ code: 'ASSESSMENT_NOT_OPEN' });
    jest.setSystemTime(new Date('2026-12-26T12:00:00.000Z'));
    await expect(begin()).resolves.toMatchObject({ status: 'in_progress' });
  });
});

describe('once it is open', () => {
  const cohort = { assessmentOpensAt: fromNow(-10 * MIN), assessmentDeadline: fromNow(60 * MIN) };

  it('keeps a timed or proctored paper back until they begin, then hands it over', async () => {
    given({ cohort });
    const before = await publicIntake.getApplicationStatus('t');
    expect(before).toMatchObject({ assessmentNotOpen: false, canEditAssessment: true, assessment: { questionsHeld: true } });
    expect(JSON.stringify(before)).not.toContain(SECRET);

    const started = await begin();
    expect(started.questions[0].prompt).toBe(SECRET);
    expect(JSON.stringify(started)).not.toContain('correctOptionIds');
  });

  it('gives the questions back on a refresh mid-attempt', async () => {
    given({ cohort, submission: { status: 'in_progress', startedAt: fromNow(-5 * MIN) } });
    const out = await publicIntake.getApplicationStatus('t');
    expect(out.assessment.questions[0].prompt).toBe(SECRET);
    expect(out.assessment.questionsHeld).toBeUndefined();
  });

  it('keeps an attempt going when an admin moves the opening later', async () => {
    given({ cohort: { ...cohort, assessmentOpensAt: fromNow(30 * MIN) }, submission: { status: 'in_progress', startedAt: fromNow(-5 * MIN) } });
    await expect(publicIntake.saveAssessmentDraft('t', {})).resolves.toEqual({ saved: true });
    expect(await publicIntake.getApplicationStatus('t')).toMatchObject({ assessmentNotOpen: false, canEditAssessment: true });
  });
});

describe('after the last time to start', () => {
  const cohort = { assessmentOpensAt: fromNow(-120 * MIN), assessmentDeadline: fromNow(-1 * MIN) };

  it('lets nobody new begin', async () => {
    given({ cohort });
    await expect(begin()).rejects.toMatchObject({ code: 'ASSESSMENT_CLOSED' });
    expect((await publicIntake.getApplicationStatus('t')).canEditAssessment).toBe(false);
  });

  it('gives a late starter their full time: they can reopen, save and submit', async () => {
    const { row } = given({ cohort, submission: { status: 'in_progress', startedAt: fromNow(-11 * MIN) } });
    expect((await publicIntake.getApplicationStatus('t')).canEditAssessment).toBe(true);
    await expect(begin()).resolves.toMatchObject({ status: 'in_progress' });
    await expect(publicIntake.saveAssessmentDraft('t', {})).resolves.toEqual({ saved: true });
    await publicIntake.submitAssessment('t', { q1: { optionIds: ['a'] } });
    expect(row.status).toBe('submitted');
  });

  it('ends that attempt at its own limit, and says it was handed in rather than closed', async () => {
    const { row } = given({ cohort, submission: { status: 'in_progress', startedAt: fromNow(-50 * MIN) } });
    await expect(publicIntake.submitAssessment('t', {})).rejects.toThrow(/time is up/i);
    expect(row.status).toBe('submitted');
    await expect(publicIntake.submitAssessment('t', {})).rejects.toThrow(/already submitted/i);
  });

  it('is still the last moment to submit an untimed one', async () => {
    given({ cohort, assessment: paper({ proctored: false, enforceTimeLimit: false }), submission: { status: 'in_progress', startedAt: fromNow(-5 * MIN) } });
    await expect(publicIntake.submitAssessment('t', {})).rejects.toMatchObject({ code: 'ASSESSMENT_CLOSED' });
  });
});

describe('a new clock cannot be had by changing level', () => {
  it('is refused once a timed attempt has begun', async () => {
    jest.spyOn(models.AssessmentSubmission, 'findAll').mockResolvedValue([{ id: 's1', assessmentId: 'paper' }]);
    const find = jest.spyOn(models.Assessment, 'findByPk').mockResolvedValue(paper());
    await expect(publicIntake._refuseLevelChangeMidAttempt('app1')).rejects.toMatchObject({ code: 'CONFLICT' });
    find.mockResolvedValue(paper({ proctored: false, enforceTimeLimit: false }));
    await expect(publicIntake._refuseLevelChangeMidAttempt('app1')).resolves.toBeUndefined();
  });
});

describe('setting it', () => {
  const save = async (data, stored = {}) => {
    const cohort = { id: 'c1', timezone: 'UTC', update: jest.fn(async function update(p) { Object.assign(this, p); }), ...stored };
    jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue(cohort);
    await cohortIntake.updateCohort('c1', data);
    return cohort;
  };

  it.each([
    ['Asia/Karachi', '2027-01-10', '2027-01-10T12:00:00.000Z'],
    ['Europe/Berlin', '2027-01-10', '2027-01-10T16:00:00.000Z'],
    ['Europe/Berlin', '2027-07-10', '2027-07-10T15:00:00.000Z'],
    ['America/New_York', '2027-03-14', '2027-03-14T21:00:00.000Z'], // the day the clocks go forward
    ['America/New_York', '2027-11-07', '2027-11-07T22:00:00.000Z'], // and back
    ['Asia/Kathmandu', '2027-01-10', '2027-01-10T11:15:00.000Z'],
    ['Pacific/Auckland', '2027-01-10', '2027-01-10T04:00:00.000Z'],
  ])('5 PM in %s on %s is one exact moment', async (timezone, date, instant) => {
    const cohort = await save({ timezone, assessmentOpensDate: date, assessmentOpensTime: '17:00' });
    expect(cohort.assessmentOpensAt.toISOString()).toBe(instant);
  });

  it('can be cleared, and a blank time is the start of that day', async () => {
    expect((await save({ assessmentOpensDate: null }, { assessmentOpensAt: new Date() })).assessmentOpensAt).toBeNull();
    expect((await save({ timezone: 'Asia/Karachi', assessmentOpensDate: '2027-01-10' })).assessmentOpensAt.toISOString()).toBe('2027-01-09T19:00:00.000Z');
  });

  it('must come before the last time to start, whichever of the two is saved', async () => {
    const opens = { assessmentOpensDate: '2027-01-10', assessmentOpensTime: '17:00' };
    await expect(save({ ...opens, assessmentDeadlineDate: '2027-01-10', assessmentDeadlineTime: '17:00' })).rejects.toThrow(/must open before/);
    await expect(save({ assessmentDeadlineDate: '2027-01-09' }, { assessmentOpensAt: new Date('2027-01-10T17:00:00Z') })).rejects.toThrow(/must open before/);
    await expect(save(opens, { applyClosesAt: new Date('2027-01-05') })).rejects.toThrow(/Applications close before/);
    // Clearing the old deadline in the same save counts.
    await expect(save({ ...opens, assessmentDeadlineDate: null }, { assessmentDeadline: new Date('2027-01-01') })).resolves.toBeTruthy();
  });

  it('refuses a timezone that does not exist', async () => {
    await expect(save({ timezone: 'Mars/Olympus' })).rejects.toThrow(/valid timezone/);
  });
});

describe('the invitation email', () => {
  const mail = async (cohort) => {
    const send = jest.spyOn(emailService, 'sendEmail').mockResolvedValue({});
    await pipeline._email({ email: 'a@example.com', firstName: 'Sam' }, { name: 'Intake', timezone: 'Asia/Karachi', ...cohort }, paper(), 'https://x/y');
    return send.mock.lastCall[0]; // the spy is shared, so the first call may be another test's
  };

  it('gives both times in the intake’s timezone and never says it is ready early', async () => {
    const at = zonedWallClockToUtc('2099-01-10', '17:00', 'Asia/Karachi');
    const { text, html } = await mail({ assessmentOpensAt: at, assessmentDeadline: new Date(at.getTime() + 60 * MIN) });
    expect(text).toMatch(/opens on Saturday,? 10 January 2099 at 5:00 PM \(.*GMT\+5\)/);
    expect(text).toMatch(/last time to start is .* at 6:00 PM/);
    expect(text).toMatch(/full 40 minutes/);
    expect(html).not.toMatch(/is ready|Start my assessment/);
  });

  it('describes the camera and browsers as they really are', async () => {
    const { text, html } = await mail({});
    expect(text).toMatch(/Chrome or Edge/);
    expect(text).not.toMatch(/Firefox|UTC/);
    expect(text).toMatch(/camera on if you have one/);
    expect(html).toMatch(/Your assessment is ready/);
  });
});

describe('the rule itself', () => {
  it('has no gate when nothing is set, and falls back to when applications close', () => {
    expect(assessmentWindow({})).toMatchObject({ opensAt: null, closesAt: null, notOpen: false, closed: false });
    expect(assessmentWindow({ applyClosesAt: fromNow(-1) }).closed).toBe(true);
  });
  it('only a running timed attempt is on its own clock', () => {
    expect(onOwnClock(paper(), { status: 'in_progress', startedAt: new Date() })).toBe(true);
    expect(onOwnClock(paper(), { status: 'submitted', startedAt: new Date() })).toBe(false);
    expect(onOwnClock(paper({ enforceTimeLimit: false }), { status: 'in_progress', startedAt: new Date() })).toBe(false);
  });
  it('falls back to UTC for a zone it does not know', () => {
    expect(isTimeZone('Nope/Nope')).toBe(false);
    expect(describeMoment('2027-01-10T12:00:00Z', 'Nope/Nope')).toMatch(/12:00 PM \(Coordinated Universal Time/);
  });
});

describe('migration 176', () => {
  it('adds one nullable column, twice without harm, and takes it away again', async () => {
    jest.resetModules();
    const query = jest.fn().mockResolvedValue();
    jest.doMock('../../scripts/migrations/_db', () => ({ query }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const migration = require('../../scripts/migrations/176_assessment_opens_at');
    await migration.up({ dryRun: true });
    expect(query).not.toHaveBeenCalled();
    await migration.up(); await migration.up(); await migration.down();
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      ...Array(2).fill('ALTER TABLE cohorts ADD COLUMN IF NOT EXISTS assessment_opens_at TIMESTAMPTZ'),
      'ALTER TABLE cohorts DROP COLUMN IF EXISTS assessment_opens_at',
    ]);
  });
});
