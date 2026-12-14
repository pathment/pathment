/**
 * A selection round shows who it is waiting on: accepted through its intake,
 * invited, not signed up yet. 166 of UEIT's 204 accepted applicants were in
 * that state and the round showed none of them.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const words = load(path.resolve(__dirname, '../lib/utils/round-sign-up.ts'));
const summary = (o = {}) => ({ total: 166, pending: 166, expiringSoon: 0, needsResend: 0, nextExpiry: null, ...o });

test('the banner says how many, and that they join on their own', () => {
  assert.equal(words.bannerTitle(summary()), "166 accepted applicants haven't signed up yet");
  assert.equal(words.bannerTitle(summary({ total: 1 })), "1 accepted applicant hasn't signed up yet");
  assert.match(words.bannerDetail(summary()), /join this round automatically/);
  assert.equal(words.bannerTone(summary()), 'brand');
});

test('no banner when nobody is waiting', () => {
  assert.equal(words.bannerTitle(summary({ total: 0 })), null);
  assert.equal(words.bannerTitle(undefined), null);
});

test('the banner turns amber when invitations need a person', () => {
  const s = summary({ needsResend: 4 });
  assert.equal(words.bannerTone(s), 'amber');
  assert.match(words.bannerDetail(s), /4 invitations have expired and should be sent again/);
  assert.match(words.bannerDetail(summary({ expiringSoon: 1 })), /1 invitation expires within 3 days/);
});

test('each person has a countdown', () => {
  assert.equal(words.countdownLabel('pending', 12), 'Expires in 12 days');
  assert.equal(words.countdownLabel('expiring_soon', 1), 'Expires tomorrow');
  assert.equal(words.countdownLabel('expiring_soon', 0), 'Expires today');
  assert.equal(words.countdownLabel('expired', null), 'Invitation expired');
  assert.equal(words.countdownTone('pending'), 'brand');
  assert.equal(words.countdownTone('expiring_soon'), 'amber');
  assert.equal(words.countdownTone('expired'), 'red');
  assert.ok(words.needsResend('expired') && words.needsResend('revoked') && !words.needsResend('pending'));
});

test('the round page shows the banner and the tab, and resends through the round API', () => {
  const page = read('app/admin/pools/rounds/[id]/page.tsx');
  assert.match(page, /<RoundSignUpBanner summary=\{data\.awaitingSignUp\}/);
  assert.match(page, /key: 'waiting', label: 'Waiting to sign up'/);
  const tab = read('components/admin/rounds/RoundAwaitingSignUp.tsx');
  assert.match(tab, /roundApi\.resendSignUp\(/);
  assert.match(tab, /await confirm\(/, 'sending email to many people asks first');
  assert.match(read('lib/services/round-api.ts'), /awaiting-sign-up\/resend/);
});

test('no long dashes and no indigo in the new screens', () => {
  for (const file of ['lib/utils/round-sign-up.ts', 'components/admin/rounds/RoundSignUpBanner.tsx', 'components/admin/rounds/RoundAwaitingSignUp.tsx']) {
    const text = read(file);
    assert.ok(!text.includes('—'), `${file} has a long dash`);
    assert.doesNotMatch(text, /indigo-/, file);
  }
});
