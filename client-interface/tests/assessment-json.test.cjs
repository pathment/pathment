const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Assessment JSON import/export: what an admin pastes becomes the editor's
 * questions, what the editor exports pastes back the same, and a broken paste
 * says which question is wrong instead of failing at Save.
 */
function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const {
  parseAssessmentJson, assessmentToJsonString, assessmentJsonFileName, ASSESSMENT_JSON_TEMPLATE,
} = load(path.resolve(__dirname, '../lib/utils/assessment-json.ts'));

const paper = (questions, assessment = { title: 'T' }) => JSON.stringify({ assessment, questions });
const mcq = (extra = {}) => ({
  type: 'mcq', prompt: 'Pick', points: 3,
  options: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], correctOptionIds: ['b'], ...extra,
});

test('the example in the panel imports', () => {
  const res = parseAssessmentJson(ASSESSMENT_JSON_TEMPLATE);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.assessment.title, 'Intake Assessment');
  assert.equal(res.data.assessment.timeLimitMins, 45);
  assert.equal(res.data.assessment.enforceTimeLimit, true);
  assert.deepEqual(res.data.questions.map((q) => q.type), ['mcq', 'true_false', 'long_text', 'code', 'audio']);
});

test('option ids are kept, so the correct answer still points at the right option', () => {
  const res = parseAssessmentJson(paper([mcq()]));
  assert.deepEqual(res.data.questions[0].options.map((o) => o.id), ['a', 'b']);
  assert.deepEqual(res.data.questions[0].correctOptionIds, ['b']);
});

test('a true/false question needs no options and gets True and False', () => {
  const res = parseAssessmentJson(paper([{ type: 'true_false', prompt: 'Git is GitHub', correctOptionIds: ['false'] }]));
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.questions[0].options.map((o) => o.id), ['true', 'false']);
  assert.deepEqual(res.data.questions[0].correctOptionIds, ['false']);
});

test('settings, sections, rubrics and recording length come through', () => {
  const res = parseAssessmentJson(paper([
    { type: 'audio', prompt: 'Talk', points: 15, rubric: 'Clarity', config: { section: 'Communication', maxRecordingSeconds: 90 } },
    { type: 'code', prompt: 'Code', points: 12, config: { starterCode: 'function f() {}' } },
  ], { title: 'Intake', passingScore: 40, timeLimitMins: 45, enforceTimeLimit: true, proctored: false, aiRubric: 'Reason' }));
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.assessment.passingScore, 40);
  assert.equal(res.data.assessment.aiRubric, 'Reason');
  assert.equal(res.data.questions[0].config.maxRecordingSeconds, 90);
  assert.equal(res.data.questions[0].config.section, 'Communication');
  assert.equal(res.data.questions[0].rubric, 'Clarity');
  assert.equal(res.data.questions[1].config.codeLanguage, 'javascript');
  assert.equal(res.data.questions[0].required, true, 'required defaults to true');
});

test('a bare array of questions is accepted', () => {
  const res = parseAssessmentJson(JSON.stringify([mcq()]));
  assert.equal(res.ok, true);
  assert.equal(res.data.questions.length, 1);
});

test('broken pastes name the question that is wrong', () => {
  const cases = [
    ['{ "questions": [', /isn't valid JSON/],
    [JSON.stringify({ assessment: { title: 'x' } }), /"questions" array/],
    [paper([mcq(), { type: 'essay', prompt: 'x' }]), /Question 2: unknown type "essay"/],
    [paper([mcq({ prompt: '  ' })]), /Question 1: "prompt" is empty/],
    [paper([mcq({ correctOptionIds: ['z'] })]), /Question 1: correct answer "z" is not one of its option ids/],
    [paper([mcq({ correctOptionIds: [] })]), /Question 1: mark the correct answer/],
    [paper([mcq({ correctOptionIds: ['a', 'b'] })]), /use "multi_select"/],
    [paper([mcq({ options: [{ id: 'a', label: 'Only' }] })]), /at least 2 options/],
    [paper([mcq({ options: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] })]), /share the same "id"/],
    [paper([{ type: 'true_false', prompt: 'x', correctOptionIds: ['yes'] }]), /\["true"\] or \["false"\]/],
    [paper([mcq({ points: -1 })]), /"points" must be a number ≥ 0/],
    [paper([mcq()], { title: 'x', enforceTimeLimit: true }), /no "timeLimitMins"/],
    [paper([mcq()], { title: 'x', timeLimitMins: 2.5 }), /whole number of minutes/],
  ];
  for (const [text, message] of cases) {
    const res = parseAssessmentJson(text);
    assert.equal(res.ok, false, `should refuse: ${text.slice(0, 60)}`);
    assert.match(res.error, message);
  }
});

test('export → import gives back the same paper, without a status', () => {
  const first = parseAssessmentJson(ASSESSMENT_JSON_TEMPLATE).data;
  const exported = assessmentToJsonString(first);
  assert.equal(JSON.parse(exported).assessment.status, undefined);
  const again = parseAssessmentJson(exported);
  assert.equal(again.ok, true, again.error);
  assert.deepEqual(again.data, first);
});

test('the download is named after the title', () => {
  assert.equal(assessmentJsonFileName('Qantara Fellowship Intake Assessment'), 'qantara-fellowship-intake-assessment.json');
  assert.equal(assessmentJsonFileName(''), 'assessment.json');
});
