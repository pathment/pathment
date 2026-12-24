import { LEAVE_RULE_TEXT } from '@/lib/proctoring/leaving';

/**
 * What an applicant reads before starting an intake assessment: the facts the
 * "ready" card shows and the instructions written out as numbered steps.
 * Built from the assessment itself (time, proctoring, recorded questions,
 * sections), so the steps never promise something the paper doesn't do.
 */

/** Sections in the order they appear, with how many questions each has. */
export function sectionsOf(questions: { config?: Record<string, unknown> | null }[]): { name: string; count: number }[] {
  const out: { name: string; count: number }[] = [];
  for (const q of questions) {
    const name = typeof q.config?.section === 'string' ? q.config.section.trim() : '';
    if (!name) continue;
    const last = out[out.length - 1];
    if (last && last.name === name) last.count += 1; else out.push({ name, count: 1 });
  }
  return out;
}

export interface LaunchFacts {
  title: string;
  description?: string;
  instructions?: string;
  minutes?: number | null;
  timed: boolean;
  proctored: boolean;
  questionCount: number;
  sections: { name: string; count: number }[];
  hasVideo: boolean;
  hasAudio: boolean;
  /** A recorded answer may be typed by someone without a camera or mic. */
  anyTypable: boolean;
  /** Some answer can only be recorded, so the camera or microphone is required. */
  mustRecord?: boolean;
  /** Once submitted (or the clock runs out) the answers are final. */
  oneSitting: boolean;
  needsCheck: boolean;
  dueAt?: string | null;
}

export interface InstructionStep { title: string; body: string }

export function buildInstructionSteps(f: LaunchFacts): InstructionStep[] {
  const steps: InstructionStep[] = [];
  steps.push({
    title: 'Get ready',
    body: `Sit in a quiet, well lit place${f.minutes ? ` where you can stay for ${f.minutes} minutes without a break` : ''}. Use a laptop or desktop computer with Chrome or Edge, plug in your charger, and check your internet connection.`,
  });
  if (f.needsCheck) {
    steps.push({
      title: 'Check your setup',
      body: `On the next screen we turn on your ${f.hasAudio || f.hasVideo ? 'camera and microphone' : 'camera'} to make sure they really work. You will see yourself and a sound bar that moves when you speak. Nothing is recorded during this check. ${f.mustRecord ? 'This assessment has answers that must be recorded, so both have to work.' : 'If one is missing or broken you can still take the assessment, and the reviewers will see that you continued without it.'}`,
    });
  }
  if (f.proctored) {
    steps.push({
      title: 'Use one screen and share it',
      body: 'Disconnect any second monitor or TV before you start, even one that only shows a copy of your screen. You will share your entire screen (if your browser shows a small sharing bar, press Hide on it before you begin), and your camera, if you have a working one, stays on until you submit. Pictures of both are taken at random moments.',
    });
  }
  if (f.timed && f.minutes) {
    steps.push({
      title: 'The clock starts when you press Begin',
      body: `You have ${f.minutes} minutes. The timer keeps running if you close the page or lose your connection, and your answers are submitted automatically when it reaches zero.`,
    });
  }
  const parts = f.sections.length > 1
    ? ` in ${f.sections.length} parts: ${f.sections.map((s) => s.name).join(', ')}`
    : '';
  steps.push({
    title: 'Answer the questions',
    body: `There are ${f.questionCount} questions${parts}. Your answers save automatically as you go, so you can move between questions freely.`,
  });
  if (f.hasAudio || f.hasVideo) {
    steps.push({
      title: f.hasVideo ? 'Record your spoken answers' : 'Speak your answers out loud',
      body: `Some questions ask you to answer out loud. Press Record, speak clearly in English, then press Stop. Your recording uploads in the background, so keep this page open until it has sent.${f.anyTypable ? ' If your microphone is missing or stops working, you can type that answer instead.' : ''}`,
    });
  }
  if (f.proctored) {
    steps.push({
      title: 'Stay on this page',
      body: `The assessment runs in fullscreen. Close your other apps and turn off notifications first. Switching tabs, refreshing or opening another app counts as leaving. ${LEAVE_RULE_TEXT} Do not take screenshots, and do not use your phone, another person, or AI tools.`,
    });
  }
  steps.push({
    title: 'Submit when you finish',
    body: `Make sure every question has an answer, then press Submit.${f.oneSitting ? ' You cannot change your answers after you submit.' : ' You can come back and update your answers until the deadline.'}`,
  });
  return steps;
}

