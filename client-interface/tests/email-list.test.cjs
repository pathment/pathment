const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/utils/email-list.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { parseEmails } = mod.exports;

test('reads addresses however they are typed or pasted, once each', () => {
  assert.deepEqual(parseEmails('A@x.com, b@x.com;c@x.com\nd@x.com a@x.com'), { emails: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'], invalid: [] });
  assert.deepEqual(parseEmails('Sam Lee <sam@x.com>, Jo <jo@x.com>'), { emails: ['sam@x.com', 'jo@x.com'], invalid: [] });
  assert.deepEqual(parseEmails('  '), { emails: [], invalid: [] });
});

test('says which address is wrong', () => {
  assert.deepEqual(parseEmails('a@x.com, bob'), { emails: ['a@x.com'], invalid: ['bob'] });
});
