'use strict';

const { isQuietNow, mergeQuietHours, quietHoursOf } = require('../../src/utils/quietHours');
const { shouldCreateNotification } = require('../../src/utils/notificationPreferences');

const NIGHT = { enabled: true, startTime: '22:00', endTime: '08:00' };
const at = (iso) => new Date(iso);

describe('quiet hours', () => {
  it("uses the person's own clock, not the server's", () => {
    // 18:30 UTC is 23:30 in Karachi and 13:30 in New York.
    const now = at('2026-12-25T18:30:00Z');
    expect(isQuietNow({ quietHours: NIGHT, timezone: 'Asia/Karachi' }, now)).toBe(true);
    expect(isQuietNow({ quietHours: NIGHT, timezone: 'America/New_York' }, now)).toBe(false);
  });

  it('follows daylight saving', () => {
    const settings = { quietHours: NIGHT, timezone: 'Europe/Berlin' };
    expect(isQuietNow(settings, at('2026-01-10T20:30:00Z'))).toBe(false); // 21:30
    expect(isQuietNow(settings, at('2026-07-10T20:30:00Z'))).toBe(true); // 22:30
  });

  it('starts on the minute, ends on the minute, and wraps past midnight', () => {
    const settings = { quietHours: { enabled: true, startTime: '22:30', endTime: '07:15' }, timezone: 'UTC' };
    expect(isQuietNow(settings, at('2026-12-25T22:29:00Z'))).toBe(false);
    expect(isQuietNow(settings, at('2026-12-25T22:30:00Z'))).toBe(true);
    expect(isQuietNow(settings, at('2026-12-26T00:00:00Z'))).toBe(true);
    expect(isQuietNow(settings, at('2026-12-26T07:14:00Z'))).toBe(true);
    expect(isQuietNow(settings, at('2026-12-26T07:15:00Z'))).toBe(false);
  });

  it('handles a daytime window', () => {
    const settings = { quietHours: { enabled: true, startTime: '13:00', endTime: '15:00' }, timezone: 'UTC' };
    expect(isQuietNow(settings, at('2026-12-25T14:00:00Z'))).toBe(true);
    expect(isQuietNow(settings, at('2026-12-25T15:00:00Z'))).toBe(false);
  });

  it('never silences anybody who has not asked for it, or whose row is unusable', () => {
    const now = at('2026-12-25T23:00:00Z');
    expect(isQuietNow(null, now)).toBe(false);
    expect(isQuietNow({ quietHours: null }, now)).toBe(false);
    expect(isQuietNow({ quietHours: { ...NIGHT, enabled: false } }, now)).toBe(false);
    expect(isQuietNow({ quietHours: { enabled: true, startTime: 'late', endTime: '08:00' } }, now)).toBe(false);
  });

  it('reads UTC when the stored timezone is not a real one', () => {
    expect(isQuietNow({ quietHours: NIGHT, timezone: 'Nowhere/Land' }, at('2026-12-25T23:00:00Z'))).toBe(true);
  });

  it('honours a choice an older app saved, until a newer one replaces it', () => {
    const older = { preferences: { notifications: { quietHoursEnabled: true, quietFrom: '22:00', quietTo: '08:00' } }, timezone: 'UTC' };
    expect(isQuietNow(older, at('2026-12-25T23:00:00Z'))).toBe(true);
    expect(quietHoursOf({ ...older, quietHours: { ...NIGHT, enabled: false } }).enabled).toBe(false);
  });

  it('merges a partial change and refuses times that cannot work', () => {
    expect(mergeQuietHours({ quietHours: NIGHT }, { endTime: '07:00' })).toEqual({ ...NIGHT, endTime: '07:00' });
    expect(mergeQuietHours(null, { enabled: true })).toEqual(NIGHT);
    expect(() => mergeQuietHours(null, { startTime: '25:00' })).toThrow(/start and an end/);
    expect(() => mergeQuietHours(null, { startTime: '08:00' })).toThrow(/different times/);
    expect(() => mergeQuietHours(null, { enabled: 'yes' })).toThrow(/true or false/);
    expect(() => mergeQuietHours(null, null)).toThrow(/object/);
  });

  it('holds back a push but not an email', () => {
    jest.useFakeTimers().setSystemTime(at('2026-12-25T18:30:00Z'));
    const settings = { quietHours: NIGHT, timezone: 'Asia/Karachi' };
    expect(shouldCreateNotification(settings, 'task_assigned', { checkEmail: false, respectQuietHours: true }).should_create).toBe(false);
    expect(shouldCreateNotification(settings, 'task_assigned', { checkPush: false }).should_create).toBe(true);
    jest.useRealTimers();
  });
});
