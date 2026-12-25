const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Waiting for an assessment to open: the countdown follows the server's clock,
 * dates are typed in the intake's timezone whoever is looking, and the page
 * holds no question before the server hands them over.
 */
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
function load(file) {
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const opening = load('lib/assessments/opening.ts');
const dt = load('lib/utils/datetime.ts');
const server = require('../../server/src/utils/timezone');

test('the countdown ignores a wrong device clock, and one changed while waiting', () => {
  let wall = Date.parse('2031-01-01T00:00:00Z'); // years out
  let steady = 500;
  const clock = opening.serverClock('2027-01-10T11:59:00Z', { wall: () => wall, steady: () => steady });
  steady += 30_000; wall += 30_000;
  assert.equal(new Date(clock.now()).toISOString(), '2027-01-10T11:59:30.000Z');
  assert.equal(clock.drifted(), false);
  wall += 3_600_000; // put forward an hour to get in early
  assert.equal(new Date(clock.now()).toISOString(), '2027-01-10T11:59:30.000Z');
  assert.equal(clock.drifted(), true, 'and the server is asked again');
});

test('it reads zero only when the time has come', () => {
  assert.deepEqual(opening.countdownParts(1), { days: 0, hours: 0, minutes: 0, seconds: 1 });
  assert.deepEqual(opening.countdownParts(0), { days: 0, hours: 0, minutes: 0, seconds: 0 });
  assert.deepEqual(opening.countdownParts(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000), { days: 2, hours: 3, minutes: 4, seconds: 5 });
  assert.equal(opening.countdownText(opening.countdownParts(65_000)), '01:05');
  assert.equal(opening.countdownText(opening.countdownParts(90_000_000)), '1d 01:00:00');
});

test('the form and the server agree on the moment, in every zone and season', () => {
  const zones = ['Asia/Karachi', 'Europe/Berlin', 'America/New_York', 'America/St_Johns', 'Asia/Kathmandu', 'Pacific/Auckland', 'UTC'];
  const days = ['2027-01-10', '2027-03-14', '2027-03-28', '2027-07-01', '2027-10-31', '2027-11-07', '2027-12-31'];
  for (const zone of zones) for (const day of days) for (const time of ['00:00', '02:30', '17:00', '23:59']) {
    const mine = dt.zonedToInstant(day, time, zone);
    assert.equal(mine.getTime(), server.zonedWallClockToUtc(day, time, zone).getTime(), `${zone} ${day} ${time}`);
    // What is stored reads back as it was typed (02:30 may not exist when clocks go forward).
    if (time !== '02:30') assert.deepEqual(dt.splitInZone(mine, zone), { date: day, time }, `${zone} ${day} ${time}`);
  }
});

test('an admin elsewhere sees and saves the intake’s own times', () => {
  const page = read('app/admin/cohorts/[id]/page.tsx');
  assert.doesNotMatch(page, /splitLocal/);
  assert.match(page, /timezone: tz,/);
  assert.match(page, /assessmentOpensDate: assessOpensDate \|\| null/);
});

test('the page never decides for itself that the assessment is open', () => {
  const card = read('components/apply/AssessmentCountdown.tsx');
  assert.doesNotMatch(card, /startAssessment|publicApi/, 'at zero it asks for the status again, nothing more');
  const status = read('app/(public)/apply/status/[token]/page.tsx');
  assert.match(status, /opening=\{data\.assessmentNotOpen && data\.assessmentOpensAt/);
  assert.match(read('components/apply/AssessmentRunner.tsx'), /if \(assessment\.questionsHeld\) setReleased\(res\.questions \?\? \[\]\)/);
});
