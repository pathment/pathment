'use strict';

/**
 * Leaving a proctored attempt, as the server decides it when the attempt is
 * reopened: from its own log, so a refresh or another device doesn't start the
 * count again. And a submit made because they left is accepted unfinished.
 */
const { rules, media } = require('../../src/proctoring');
const { models } = require('../../src/db');
const publicIntake = require('../../src/services/publicIntakeService');
const assessmentService = require('../../src/services/assessmentService');

const at = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const left = (s, reason = 'tab_hidden') => ({ type: 'left_assessment', at: at(s), meta: { reason } });
const back = (s, awayMs, closed) => ({ type: 'returned_to_assessment', at: at(s), meta: { awayMs, ...(closed ? { closed } : {}) } });

describe('leaveVerdict', () => {
  it('lets one short leave go, and ends on the second', () => {
    expect(rules.leaveVerdict([left(1), back(6, 5000)])).toMatchObject({ leaves: 1, end: false });
    expect(rules.leaveVerdict([left(1), back(6, 5000), left(20)])).toMatchObject({ leaves: 2, end: true, reason: 'left_again' });
  });
  it('ends on one long absence', () => {
    expect(rules.leaveVerdict([left(1), back(40, 39000)])).toMatchObject({ end: true, reason: 'away_too_long' });
  });
  it('gives a refresh time to set up again, but not for ever', () => {
    expect(rules.leaveVerdict([left(1, 'page_closed'), back(50, 60000, true)]).end).toBe(false);
    expect(rules.leaveVerdict([left(1, 'page_closed')], { gapMs: 60000 }).end).toBe(false);
    expect(rules.leaveVerdict([left(1, 'page_closed')], { gapMs: 200000 })).toMatchObject({ end: true, reason: 'away_too_long' });
  });
  it('counts a batch that was sent twice once', () => {
    expect(rules.leaveVerdict([left(1), left(1), back(5, 4000), back(5, 4000)])).toMatchObject({ leaves: 1, end: false });
  });
  it('does not call a crash or a power cut a leave', () => {
    expect(rules.leaveVerdict([{ type: 'attempt_opened', at: at(0), meta: {} }], { gapMs: 3600000 })).toMatchObject({ leaves: 0, end: false });
  });
  it('starts an interview redo clean', () => {
    const session = { proctorLog: [left(1), back(3, 2000), left(9)], submittedAt: at(10), updatedAt: new Date() };
    expect(rules.sessionLeaving(session)).toEqual({ leaves: 0, endedReason: null });
  });
});

describe('an intake attempt', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is submitted on reopening when they had already left twice', async () => {
    const submission = { id: 's1', status: 'in_progress', updatedAt: new Date(), proctorLog: [left(1), back(4, 3000), left(30)] };
    const asItStands = jest.spyOn(publicIntake, '_submitAsItStands').mockResolvedValue({ ...submission, status: 'submitted' });
    jest.spyOn(require('../../src/services/poolAutomationService'), 'safely').mockImplementation(() => {});
    const out = await publicIntake._finalizeIfLeft(submission, { proctored: true }, { id: 'a1' });
    expect(out).toMatchObject({ endedReason: 'left_again', row: { status: 'submitted' } });
    expect(asItStands.mock.calls[0][4]).toMatchObject({ type: 'auto_submitted_left_page' });
  });

  it('carries on with the count when they had left once', async () => {
    const append = jest.spyOn(media, 'appendProctorEvents').mockResolvedValue();
    const submission = { id: 's1', status: 'in_progress', updatedAt: new Date(Date.now() - 20000), proctorLog: [left(1, 'page_closed')] };
    const out = await publicIntake._finalizeIfLeft(submission, { proctored: true }, { id: 'a1' });
    expect(out).toMatchObject({ leaves: 1, endedReason: null });
    expect(append.mock.calls[0][2][0]).toMatchObject({ type: 'returned_to_assessment' });
  });

  it('is left alone when the paper is not proctored', async () => {
    const submission = { id: 's1', status: 'in_progress', updatedAt: new Date(), proctorLog: [left(1), left(9)] };
    expect((await publicIntake._finalizeIfLeft(submission, { proctored: false }, { id: 'a1' })).endedReason).toBeNull();
  });
});

describe('deleting an attempt\'s pictures', () => {
  afterEach(() => jest.restoreAllMocks());
  it('waits until it is submitted', async () => {
    jest.spyOn(models.AssessmentSubmission, 'findByPk').mockResolvedValue({ id: 's1', status: 'in_progress' });
    await expect(assessmentService.deleteSnapshots('s1')).rejects.toThrow(/submitted/);
  });
  it('keeps the record of what happened', async () => {
    const update = jest.fn();
    jest.spyOn(models.AssessmentSubmission, 'findByPk').mockResolvedValue({ id: 's1', status: 'submitted', proctorLog: [left(1)], update });
    expect(await assessmentService.deleteSnapshots('s1')).toEqual({ deleted: 0 });
    expect(update).toHaveBeenCalledWith({ proctorLog: [left(1)] });
  });
});
