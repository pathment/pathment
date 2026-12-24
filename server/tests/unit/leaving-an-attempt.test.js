'use strict';

/**
 * Leaving a proctored attempt, as the server counts it when the attempt is
 * reopened: from its own log, so a refresh or another device doesn't start the
 * count again. It never ends the attempt.
 */
const { rules, media } = require('../../src/proctoring');
const { models } = require('../../src/db');
const publicIntake = require('../../src/services/publicIntakeService');
const assessmentService = require('../../src/services/assessmentService');

const at = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const left = (s, reason = 'tab_hidden') => ({ type: 'left_assessment', at: at(s), meta: { reason } });
const back = (s, awayMs, closed) => ({ type: 'returned_to_assessment', at: at(s), meta: { awayMs, ...(closed ? { closed } : {}) } });

describe('countLeaves', () => {
  it('counts every leave, and says when the last has not come back', () => {
    expect(rules.countLeaves([left(1), back(6, 5000)])).toEqual({ leaves: 1, open: false });
    expect(rules.countLeaves([left(1), back(6, 5000), left(20)])).toEqual({ leaves: 2, open: true });
  });
  it('counts a batch that was sent twice once', () => {
    expect(rules.countLeaves([left(1), left(1), back(5, 4000), back(5, 4000)])).toEqual({ leaves: 1, open: false });
  });
  it('does not call a crash or a power cut a leave', () => {
    expect(rules.countLeaves([{ type: 'attempt_opened', at: at(0), meta: {} }])).toEqual({ leaves: 0, open: false });
  });
  it('starts an interview redo clean', () => {
    const session = { proctorLog: [left(1), back(3, 2000), left(9)], submittedAt: at(10), updatedAt: new Date() };
    expect(rules.sessionLeaving(session)).toEqual({ leaves: 0 });
  });
});

describe('an intake attempt', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stays open however often and however long they left, and the time away is recorded', async () => {
    const append = jest.spyOn(media, 'appendProctorEvents').mockResolvedValue();
    const asItStands = jest.spyOn(publicIntake, '_submitAsItStands');
    const submission = { id: 's1', status: 'in_progress', updatedAt: new Date(Date.now() - 600000), proctorLog: [left(1), back(4, 3000), left(9), back(20, 9000), left(30, 'page_closed')] };
    expect(await publicIntake._leavesSoFar(submission, { proctored: true })).toBe(3);
    expect(asItStands).not.toHaveBeenCalled();
    const event = append.mock.calls[0][2][0];
    expect(event.type).toBe('returned_to_assessment');
    expect(event.meta.awayMs).toBeGreaterThanOrEqual(600000);
  });

  it('is not counted when the paper is not proctored', async () => {
    const submission = { id: 's1', status: 'in_progress', updatedAt: new Date(), proctorLog: [left(1), left(9)] };
    expect(await publicIntake._leavesSoFar(submission, { proctored: false })).toBe(0);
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
