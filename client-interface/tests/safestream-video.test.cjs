/** Which links play in SafeStream's own player. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const file = path.join(__dirname, '..', 'lib', 'utils', 'video.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const mod = { exports: {} };
new Function('module', 'exports', 'process', outputText)(mod, mod.exports, { env: {} });
const { videoEmbed } = mod.exports;

const ID = 'a1ab3ad6-8376-4d8f-a6de-3b5ee8f96784';
const WEB = 'https://safestream-learn.vercel.app';

test('a SafeStream link opens the SafeStream player', () => {
  for (const link of [`${WEB}/watch/${ID}`, `${WEB}/watch/${ID}?t=30`]) {
    assert.equal(videoEmbed(link).src, `${WEB}/embed/${ID}`);
  }
});

test('other SafeStream pages and look-alike sites do not', () => {
  for (const link of [`${WEB}/videos/series/${ID}`, `${WEB}/watch/not-an-id`, `${WEB}.evil.example/watch/${ID}`]) {
    assert.equal(videoEmbed(link), null);
  }
});

test('YouTube talks already in the library still play', () => {
  assert.match(videoEmbed('https://youtu.be/SxdOUGdseq4').src, /youtube-nocookie\.com\/embed\/SxdOUGdseq4/);
});
