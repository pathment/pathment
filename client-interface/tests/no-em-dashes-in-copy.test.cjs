/**
 * Copy people read in the app has no em dashes and no decorative emoji. Both are
 * the best-known signs of machine-written text, so the app's words use a period,
 * colon, comma or parentheses instead.
 *
 * Only text a user can see is checked: string literals, template literals and JSX
 * text in the client and in server/src. Comments, imports, classNames and log calls
 * are skipped. A lone dash shown for an empty value ("-" in a table cell) is fine,
 * and so are the chat reaction emoji.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const repo = path.join(__dirname, '..', '..');
const ROOTS = ['client-interface/app', 'client-interface/components', 'client-interface/lib', 'server/src'];
const SKIP = /node_modules|[\\/]\.next[\\/]|__tests__|\.test\./;
// The reaction picker offers emoji on purpose.
const EMOJI_ALLOWED_IN = new Set(['client-interface/components/shared/messages/MessageItem.tsx']);
const EMOJI = /(?![©®™])\p{Extended_Pictographic}/u;
// Dashes that are data, not copy: roadmap names already stored as
// "<clan or round> — <level>" are looked up by that exact prefix, and the
// community report note is split on its separator. Renaming them needs a data
// migration first.
const DASH_ALLOWED = [
  ['server/src/services/poolClanService.js', /^ — /],
  ['client-interface/components/admin/rounds/RoundLevelWork.tsx', /^ — $/],
  ['server/src/services/communityService.js', /^ — $/],
];
const dashAllowed = (rel, text) => DASH_ALLOWED.some(([f, re]) => f === rel && re.test(text));
// A dash on its own is the usual "no value" mark in a table cell, unless it has
// spaces around it, which makes it a separator between words.
const isPlaceholder = (text) => /^\s*[\u2014\u2013]\s*$/.test(text) && !/ [\u2014\u2013] /.test(text);

function files() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (SKIP.test(p)) continue;
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?|cjs|mjs)$/.test(e.name)) out.push(p);
    }
  };
  ROOTS.forEach((r) => walk(path.join(repo, r)));
  return out;
}

function kindOf(f) {
  if (f.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (f.endsWith('.ts')) return ts.ScriptKind.TS;
  if (f.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function isCopy(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return false;
  if (ts.isJsxAttribute(p) && /^(className|href|src|key|id|data-)/.test(p.name.getText())) return false;
  for (let a = node, i = 0; a && i < 4; a = a.parent, i += 1) {
    if (ts.isCallExpression(a)) {
      if (/console\.|logger\.|log\.(info|warn|error|debug)|require/.test(a.expression.getText())) return false;
      break;
    }
  }
  return true;
}

function offenders() {
  const found = [];
  for (const file of files()) {
    const src = fs.readFileSync(file, 'utf8');
    if (!src.includes('\u2014') && !EMOJI.test(src)) continue;
    const rel = path.relative(repo, file).replace(/\\/g, '/');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kindOf(file));
    const visit = (n) => {
      const isText = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)
        || n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle
        || n.kind === ts.SyntaxKind.TemplateTail;
      if (isText && n.text.trim() && isCopy(n)) {
        const text = n.text;
        const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
        const shown = text.replace(/\s+/g, ' ').trim().slice(0, 100);
        if (text.includes('\u2014') && !isPlaceholder(text) && !dashAllowed(rel, text)) {
          found.push(`${rel}:${line} em dash: ${shown}`);
        }
        if (EMOJI.test(text) && !EMOJI_ALLOWED_IN.has(rel)) found.push(`${rel}:${line} emoji: ${shown}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return found;
}

test('user-facing copy has no em dashes or decorative emoji', () => {
  const found = offenders();
  assert.deepEqual(found, [], `Rewrite these without an em dash or emoji:\n${found.join('\n')}`);
});
