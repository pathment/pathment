/**
 * Quiet hours: the part of the day a phone must not buzz.
 *
 * Stored on `user_settings.quiet_hours` as
 * `{ enabled, startTime: 'HH:mm', endTime: 'HH:mm' }` and always read on the
 * person's own clock (`user_settings.timezone`), never the server's.
 */
const { ValidationError } = require('./errors/errorTypes');

const DEFAULT_QUIET_HOURS = Object.freeze({ enabled: false, startTime: '22:00', endTime: '08:00' });
const STRICT_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutes past midnight, or null. Also reads the bare hour ('22') of older rows. */
function minutesOf(time) {
  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(time ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/**
 * What this person has chosen, or null when they have never chosen.
 *
 * App versions up to 1.4.0 saved the switch under `preferences.notifications`,
 * which nothing read. Those choices still count until a newer one is saved.
 */
function quietHoursOf(settings) {
  const saved = settings?.quietHours;
  if (saved && typeof saved === 'object' && typeof saved.enabled === 'boolean') return saved;

  const older = settings?.preferences?.notifications;
  if (older && typeof older.quietHoursEnabled === 'boolean') {
    return {
      enabled: older.quietHoursEnabled,
      startTime: older.quietFrom || DEFAULT_QUIET_HOURS.startTime,
      endTime: older.quietTo || DEFAULT_QUIET_HOURS.endTime,
    };
  }
  return null;
}

/** Merge a partial change into what is stored, refusing anything unusable. */
function mergeQuietHours(settings, change) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) {
    throw new ValidationError('quietHours must be an object');
  }
  const current = { ...DEFAULT_QUIET_HOURS, ...(quietHoursOf(settings) || {}) };
  const next = {
    enabled: change.enabled ?? current.enabled,
    startTime: change.startTime ?? current.startTime,
    endTime: change.endTime ?? current.endTime,
  };
  if (typeof next.enabled !== 'boolean') throw new ValidationError('quietHours.enabled must be true or false');
  if (!STRICT_TIME.test(next.startTime) || !STRICT_TIME.test(next.endTime)) {
    throw new ValidationError('Quiet hours need a start and an end time, such as 22:00 and 08:00');
  }
  if (next.startTime === next.endTime) {
    throw new ValidationError('Quiet hours must start and end at different times');
  }
  return next;
}

function minutesNowIn(timezone, now) {
  const read = (timeZone) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now);
    const part = (type) => Number(parts.find((p) => p.type === type).value);
    return part('hour') * 60 + part('minute');
  };
  try { return read(timezone || 'UTC'); } catch { return read('UTC'); }
}

function isQuietNow(settings, now = new Date()) {
  const quiet = quietHoursOf(settings);
  if (!quiet?.enabled) return false;

  const start = minutesOf(quiet.startTime);
  const end = minutesOf(quiet.endTime);
  if (start === null || end === null || start === end) return false;

  const current = minutesNowIn(settings.timezone, now);
  return start < end
    ? current >= start && current < end
    : current >= start || current < end; // wraps past midnight
}

module.exports = { DEFAULT_QUIET_HOURS, quietHoursOf, mergeQuietHours, isQuietNow };
