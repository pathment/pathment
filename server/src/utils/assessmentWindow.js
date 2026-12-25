/**
 * When an intake's assessment may be taken. One place for the rule, so the
 * status page, the start, every save and the email all agree:
 *
 *   opensAt   before this nobody starts and the questions are not sent
 *   closesAt  a TIMED assessment: the last moment to start. Whoever began
 *             before it keeps their full time. Untimed: the last moment to submit.
 *
 * Always judged by the server's clock. Never by anything the browser says.
 */
const TIMED_GRACE_MS = 90 * 1000;

const toDate = (v) => (v ? new Date(v) : null);

/** When a timed attempt ends, or null when it isn't timed or hasn't started. */
const attemptDeadline = (assessment, submission) => (
  assessment?.enforceTimeLimit && assessment?.timeLimitMins && submission?.startedAt
    ? new Date(new Date(submission.startedAt).getTime() + assessment.timeLimitMins * 60 * 1000)
    : null
);

function assessmentWindow(cohort, now = new Date()) {
  const opensAt = toDate(cohort?.assessmentOpensAt);
  const closesAt = toDate(cohort?.assessmentDeadline || cohort?.applyClosesAt);
  return {
    opensAt,
    closesAt,
    notOpen: Boolean(opensAt && now < opensAt),
    closed: Boolean(closesAt && now > closesAt),
  };
}

/** An attempt whose own clock is running outlives the window it started in. */
const onOwnClock = (assessment, submission) => (
  submission?.status === 'in_progress' && attemptDeadline(assessment, submission) !== null
);

/** "Saturday, 26 December 2026 at 5:00 pm (Pakistan Standard Time, GMT+5)" */
function describeMoment(value, timeZone) {
  const d = toDate(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  const zone = isTimeZone(timeZone) ? timeZone : 'UTC';
  const part = (options, type) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...options })
    .formatToParts(d).find((p) => p.type === type)?.value || '';
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  const long = part({ timeZoneName: 'long' }, 'timeZoneName');
  const offset = part({ timeZoneName: 'shortOffset' }, 'timeZoneName');
  return `${date} at ${time} (${[...new Set([long, offset])].filter(Boolean).join(', ')})`;
}

function isTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone }); return true; } catch { return false; }
}

module.exports = { TIMED_GRACE_MS, attemptDeadline, assessmentWindow, onOwnClock, describeMoment, isTimeZone };
