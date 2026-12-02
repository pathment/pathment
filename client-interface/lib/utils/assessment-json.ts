// JSON import/export for ASSESSMENTS (settings + questions).
// Same idea as schedule-json: export → tweak → re-import round-trips cleanly.
// The shape is the one admins write by hand (or with an AI) — `{ assessment, questions }` —
// and what this file exports. Option ids are kept as given ("a", "b", …) so
// `correctOptionIds` keeps pointing at the right option.
//
// Status is deliberately NOT part of the file: importing a paper never publishes it.

export type JsonQuestionType =
  | 'mcq' | 'multi_select' | 'true_false' | 'short_text' | 'long_text'
  | 'file_upload' | 'external_link' | 'video' | 'audio' | 'code';

export const JSON_QUESTION_TYPES: JsonQuestionType[] = [
  'mcq', 'multi_select', 'true_false', 'short_text', 'long_text',
  'file_upload', 'external_link', 'video', 'audio', 'code',
];
const CHOICE: JsonQuestionType[] = ['mcq', 'multi_select'];
const AI_GRADABLE: JsonQuestionType[] = ['short_text', 'long_text', 'code', 'video', 'audio'];

export interface AssessmentJsonMeta {
  title: string;
  description?: string;
  instructions?: string;
  passingScore?: number | null;
  timeLimitMins?: number | null;
  enforceTimeLimit?: boolean;
  proctored?: boolean;
  aiRubric?: string;
}

export interface AssessmentJsonQuestion {
  type: JsonQuestionType;
  prompt: string;
  required: boolean;
  points: number;
  options: { id: string; label: string }[];
  correctOptionIds: string[];
  rubric: string;
  config: Record<string, unknown>;
}

export interface AssessmentJson {
  assessment: AssessmentJsonMeta;
  questions: AssessmentJsonQuestion[];
}

export const ASSESSMENT_JSON_TEMPLATE = `{
  "assessment": {
    "title": "Intake Assessment",
    "description": "A short check of how you think and build.",
    "instructions": "Answer every required question.",
    "passingScore": 60,
    "timeLimitMins": 45,
    "enforceTimeLimit": true,
    "proctored": false,
    "aiRubric": "Reward clear reasoning over length."
  },
  "questions": [
    {
      "type": "mcq",
      "prompt": "Which HTTP status code means 'Not Found'?",
      "required": true,
      "points": 5,
      "options": [
        { "id": "a", "label": "200" },
        { "id": "b", "label": "404" },
        { "id": "c", "label": "500" }
      ],
      "correctOptionIds": ["b"],
      "config": { "section": "Fundamentals" }
    },
    {
      "type": "true_false",
      "prompt": "Git and GitHub are the same thing.",
      "required": true,
      "points": 2,
      "correctOptionIds": ["false"],
      "config": { "section": "Fundamentals" }
    },
    {
      "type": "long_text",
      "prompt": "Describe a problem you solved recently.",
      "required": true,
      "points": 15,
      "rubric": "Look for a root cause, the steps taken, and what they learned.",
      "config": { "section": "Problem solving" }
    },
    {
      "type": "code",
      "prompt": "Write a function sum(arr) that returns the sum of an array of numbers.",
      "required": true,
      "points": 10,
      "rubric": "Model solution: return arr.reduce((a, b) => a + b, 0).",
      "config": { "section": "Coding", "codeLanguage": "javascript", "starterCode": "function sum(arr) {\\n  // your code here\\n}" }
    },
    {
      "type": "audio",
      "prompt": "Introduce yourself in under 90 seconds.",
      "required": true,
      "points": 10,
      "config": { "section": "Introduction", "maxRecordingSeconds": 90 }
    }
  ]
}`;

/** The file an admin downloads or copies. Empty fields are left out so it reads like hand-written JSON. */
export function assessmentToJsonString(data: AssessmentJson): string {
  const m = data.assessment;
  const blank = (s?: string | null) => (s && s.trim() ? s : undefined);
  return JSON.stringify({
    assessment: {
      title: m.title,
      description: blank(m.description),
      instructions: blank(m.instructions),
      passingScore: m.passingScore ?? undefined,
      timeLimitMins: m.timeLimitMins ?? undefined,
      enforceTimeLimit: !!m.enforceTimeLimit,
      proctored: !!m.proctored,
      aiRubric: blank(m.aiRubric),
    },
    questions: data.questions.map((q) => {
      const config = Object.fromEntries(Object.entries(q.config || {}).filter(([, v]) => v !== '' && v != null));
      return {
        type: q.type,
        prompt: q.prompt,
        required: q.required,
        points: q.points,
        options: CHOICE.includes(q.type) ? q.options : undefined,
        correctOptionIds: CHOICE.includes(q.type) || q.type === 'true_false' ? q.correctOptionIds : undefined,
        rubric: AI_GRADABLE.includes(q.type) ? blank(q.rubric) : undefined,
        config: Object.keys(config).length ? config : undefined,
      };
    }),
  }, null, 2);
}

export function assessmentJsonFileName(title: string): string {
  return `${(title || 'assessment').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'assessment'}.json`;
}

type Parsed = { ok: true; data: AssessmentJson } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const optNum = (v: unknown): number | null | 'bad' => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : 'bad';
};

/**
 * Read an assessment from pasted JSON. Accepts `{ assessment, questions }`, a flat
 * object with `questions` next to the settings, or a bare array of questions.
 * Every problem names the question it is in, so a long paste is fixable.
 */
export function parseAssessmentJson(text: string): Parsed {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (e) {
    return { ok: false, error: `That isn't valid JSON — ${(e as Error).message}. Check for missing commas or quotes.` };
  }

  let rawMeta: Record<string, unknown> = {};
  let rawQuestions: unknown;
  if (Array.isArray(parsed)) rawQuestions = parsed;
  else if (isObj(parsed)) {
    rawMeta = isObj(parsed.assessment) ? parsed.assessment : parsed;
    rawQuestions = parsed.questions;
  }
  if (!Array.isArray(rawQuestions)) return { ok: false, error: 'Expected a "questions" array (or an array of questions).' };

  const passingScore = optNum(rawMeta.passingScore);
  if (passingScore === 'bad' || (passingScore !== null && passingScore < 0)) return { ok: false, error: '"passingScore" must be a number ≥ 0.' };
  const timeLimitMins = optNum(rawMeta.timeLimitMins);
  if (timeLimitMins === 'bad' || (timeLimitMins !== null && (!Number.isInteger(timeLimitMins) || timeLimitMins < 1))) {
    return { ok: false, error: '"timeLimitMins" must be a whole number of minutes ≥ 1.' };
  }
  const enforceTimeLimit = rawMeta.enforceTimeLimit === true;
  if (enforceTimeLimit && timeLimitMins === null) return { ok: false, error: '"enforceTimeLimit" is on but there is no "timeLimitMins".' };

  const questions: AssessmentJsonQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const raw = rawQuestions[i];
    const at = `Question ${i + 1}`;
    if (!isObj(raw)) return { ok: false, error: `${at} is not an object.` };
    const type = str(raw.type) as JsonQuestionType;
    if (!JSON_QUESTION_TYPES.includes(type)) {
      return { ok: false, error: `${at}: unknown type "${str(raw.type)}". Use one of: ${JSON_QUESTION_TYPES.join(', ')}.` };
    }
    const prompt = str(raw.prompt).trim();
    if (!prompt) return { ok: false, error: `${at}: "prompt" is empty.` };
    const points = raw.points == null ? 0 : Number(raw.points);
    if (!Number.isFinite(points) || points < 0) return { ok: false, error: `${at}: "points" must be a number ≥ 0.` };

    let options: { id: string; label: string }[] = [];
    let correctOptionIds = Array.isArray(raw.correctOptionIds) ? raw.correctOptionIds.map(str) : [];
    if (CHOICE.includes(type)) {
      if (!Array.isArray(raw.options)) return { ok: false, error: `${at}: a choice question needs an "options" array.` };
      options = raw.options.map((o, j) => (isObj(o)
        ? { id: str(o.id).trim() || String.fromCharCode(97 + j), label: str(o.label).trim() }
        : { id: String.fromCharCode(97 + j), label: str(o).trim() }))
        .filter((o) => o.label);
      if (options.length < 2) return { ok: false, error: `${at}: needs at least 2 options with a label.` };
      if (new Set(options.map((o) => o.id)).size !== options.length) return { ok: false, error: `${at}: two options share the same "id".` };
      const ids = new Set(options.map((o) => o.id));
      const unknown = correctOptionIds.filter((id) => !ids.has(id));
      if (unknown.length) return { ok: false, error: `${at}: correct answer "${unknown[0]}" is not one of its option ids.` };
      if (!correctOptionIds.length) return { ok: false, error: `${at}: mark the correct answer in "correctOptionIds".` };
      if (type === 'mcq' && correctOptionIds.length > 1) return { ok: false, error: `${at}: a one-answer question has ${correctOptionIds.length} correct answers — use "multi_select".` };
    } else if (type === 'true_false') {
      correctOptionIds = correctOptionIds.map((id) => id.toLowerCase());
      if (correctOptionIds.length !== 1 || !['true', 'false'].includes(correctOptionIds[0])) {
        return { ok: false, error: `${at}: a true/false question needs "correctOptionIds": ["true"] or ["false"].` };
      }
      options = [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }];
    } else {
      correctOptionIds = [];
    }

    const config: Record<string, unknown> = isObj(raw.config) ? { ...raw.config } : {};
    if (type === 'video' || type === 'audio') {
      const secs = Number(config.maxRecordingSeconds);
      config.maxRecordingSeconds = Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 120;
    }
    if (type === 'code') {
      config.codeLanguage = str(config.codeLanguage).trim() || 'javascript';
      config.starterCode = str(config.starterCode);
    }

    questions.push({
      type, prompt,
      required: raw.required !== false,
      points: Math.trunc(points),
      options, correctOptionIds,
      rubric: AI_GRADABLE.includes(type) ? str(raw.rubric).trim() : '',
      config,
    });
  }

  const title = str(rawMeta.title).trim();
  return {
    ok: true,
    data: {
      assessment: {
        title,
        description: str(rawMeta.description),
        instructions: str(rawMeta.instructions),
        passingScore,
        timeLimitMins,
        enforceTimeLimit,
        proctored: rawMeta.proctored === true,
        aiRubric: str(rawMeta.aiRubric),
      },
      questions,
    },
  };
}
