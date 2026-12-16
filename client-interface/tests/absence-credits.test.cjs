const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const m = load('lib/utils/absence-credits.ts');
const { peopleCsv } = load('lib/utils/absence-credits-csv.ts');

test('typed amounts become exact minor units, or nothing', () => {
  const cases = { 500: 50000, '19.99': 1999, '4.5': 450, '1,000': 100000, ' 5 ': 500, '0.07': 7, '': null, '-5': null, '5.001': null, abc: null, '1e3': null };
  for (const [text, minor] of Object.entries(cases)) assert.equal(m.parseAmount(text), minor, text);
});

test('an amount survives being shown in an input and read back', () => {
  for (const minor of [1, 7, 99, 100, 450, 1999, 50000, 10000000]) assert.equal(m.parseAmount(m.amountText(minor)), minor);
});

test('currencies are listed side by side, never added together', () => {
  const total = m.addTotals([{ PKR: 50000 }, { PKR: 50000, USD: 500 }, {}]);
  assert.deepEqual(total, { PKR: 100000, USD: 500 });
  assert.equal(m.formatTotals(total), 'PKR 1,000 + USD 5');
  assert.equal(m.formatTotals({}), 'Nothing');
  assert.equal(m.formatBalance({ PKR: -50000 }, 'to get back'), 'PKR 500 to get back');
  assert.equal(m.formatMoney(-450, 'USD'), '-USD 4.50');
});

test('a mentee pays fines in one currency, never money owed back to them', () => {
  const c = (id, over) => ({ id, kind: 'absence', status: 'open', currency: 'PKR', amountMinor: 50000, sessionDate: '2026-11-01', ...over });
  const charges = [c('late', { sessionDate: '2026-11-08' }), c('early'), c('paid', { status: 'settled' }), c('back', { kind: 'refund', amountMinor: -50000 }), c('usd', { currency: 'USD', amountMinor: 500 })];
  const ids = (wanted) => m.payableFines(charges, wanted).fines.map((f) => f.id);
  assert.deepEqual(ids(), ['early', 'late']);
  assert.deepEqual(ids('USD'), ['usd']);
  assert.deepEqual(ids('EUR'), ['early', 'late']);
  assert.deepEqual(m.payableFines([]), { currencies: [], currency: '', fines: [] });
});

test('people are narrowed by status, gender and name together', () => {
  const { selectPeople, genderOptions } = load('lib/utils/absence-people.ts');
  const p = (name, over) => ({ name, clanName: 'Harbor', inClan: true, absences: 0, unpaidFines: 0, creditsLeft: 2, owed: {}, ...over });
  const people = [
    p('Sara', { gender: 'female', absences: 1, unpaidFines: 1, owed: { PKR: 50000 } }),
    p('Maya', { gender: 'female', absences: 5, unpaidFines: 5, owed: { PKR: 250000 } }),
    p('Omar', { gender: 'male', absences: 3, unpaidFines: 3, owed: { PKR: 150000 } }),
    p('Hina', { gender: null }),
  ];
  const names = (filters) => selectPeople(people, filters).map((x) => x.name);
  assert.deepEqual(names({}), ['Maya', 'Omar', 'Sara', 'Hina']);
  assert.deepEqual(names({ gender: 'female', status: 'owes', sort: 'name' }), ['Maya', 'Sara']);
  assert.deepEqual(names({ gender: 'unknown' }), ['Hina']);
  assert.deepEqual(names({ status: 'clear' }), ['Hina']);
  assert.deepEqual(names({ search: ' OM' }), ['Omar']);
  assert.deepEqual(genderOptions(people).map((o) => o.label), ['Any gender', 'Girls (2)', 'Boys (1)', 'Not stated (1)']);
  assert.equal(genderOptions(people.map(({ gender, ...rest }) => rest)), null);
});

test('months back land on a real day', () => {
  assert.equal(m.monthsAgo(2, new Date(2026, 11, 16)), '2026-10-16');
  assert.equal(m.monthsAgo(1, new Date(2026, 11, 31)), '2026-11-30');
  assert.equal(m.monthsAgo(12, new Date(2028, 1, 29)), '2027-02-28');
  assert.equal(m.monthsAgo(0, new Date(2026, 0, 5)), '2026-01-05');
});

test('periods include both ends and the quarter starts on its first day', () => {
  const now = new Date(2026, 11, 16);
  assert.deepEqual(m.periodRange('quarter', { from: '', to: '' }, now), { from: '2026-10-01', to: '' });
  assert.deepEqual(m.periodRange('4weeks', { from: '', to: '' }, now), { from: '2026-11-18', to: '' });
  assert.equal(m.inRange('2026-11-18', { from: '2026-11-18', to: '2026-11-18' }), true);
  assert.equal(m.inRange('2026-11-19', { from: '2026-11-18', to: '2026-11-18' }), false);
});

test('the CSV keeps one currency per row and cannot carry a formula', () => {
  const row = { name: '=HYPERLINK("x")', programName: 'A, B', clanName: 'North', inClan: true, absences: 3, creditsLeft: 0, owed: { PKR: 50000 }, collected: { USD: 500 }, waived: {} };
  const lines = peopleCsv([row]).split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[1], `"'=HYPERLINK(""x"")","A, B",North,Yes,3,0,PKR,500.00,0.00,0.00`);
  assert.equal(lines[2].split(',').slice(-4).join(), 'USD,0.00,5.00,0.00');
});
