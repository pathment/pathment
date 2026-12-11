const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Importing applicants from a CSV: a sheet exported from Google Forms / Excel
 * (BOM, quoted answers holding commas and line breaks) reaches the server as one
 * row per applicant with every answer in its own column.
 */
function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const { parseCsvToRows } = load(path.resolve(__dirname, '../lib/utils/csv-rows.ts'));

test('a quoted answer with commas stays one column', () => {
  const rows = parseCsvToRows('First name,Email,University,Shift\r\nAsra,a@x.com,"University of Education, Lahore",Morning\r\n');
  assert.deepEqual(rows, [{ 'First name': 'Asra', Email: 'a@x.com', University: 'University of Education, Lahore', Shift: 'Morning' }]);
});

test('a BOM does not stick to the first header', () => {
  const rows = parseCsvToRows('﻿Email,Name\nx@y.com,X\n');
  assert.deepEqual(Object.keys(rows[0]), ['Email', 'Name']);
});

test('line breaks and doubled quotes inside a quoted answer stay in that answer', () => {
  const rows = parseCsvToRows('Email,CV\nx@y.com,"Line one\nsaid ""hi""\nline three"\nz@y.com,short\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].CV, 'Line one\nsaid "hi"\nline three');
  assert.equal(rows[1].Email, 'z@y.com');
});

test('blank lines are skipped and a header-only file has no rows', () => {
  assert.equal(parseCsvToRows('Email\n\n\nx@y.com\n\n').length, 1);
  assert.deepEqual(parseCsvToRows('Email\n'), []);
});
