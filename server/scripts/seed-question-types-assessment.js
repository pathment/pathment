/**
 * Seed one assessment that exercises EVERY question type, for testing.
 *
 * Ten questions, one of each type the builder supports, so the applicant's
 * runner, the proctoring, the grader and the admin's review screen can all be
 * walked end to end without inventing a paper each time. The media questions
 * are the point: video and audio are the two that need a real device and are
 * the easiest to break without noticing.
 *
 * It is created PUBLISHED but attached to NOTHING. Attaching an assessment to
 * an intake is what sends it to real applicants, and that is a decision for a
 * person with the intake in front of them, not for a seed script.
 *
 * Idempotent: a second run finds the assessment by title and replaces its
 * questions rather than creating a second copy.
 *
 * Run:  DATABASE_URL=… node server/scripts/seed-question-types-assessment.js --workspace=<slug> [--title="…"]
 */
const { models } = require('../src/db');
const { runWithRequestContext } = require('../src/utils/auditContext');

const DEFAULT_TITLE = 'Question types test (all 10 types)';

/** One question of every type the builder supports, in the order people meet them. */
const QUESTIONS = [
  {
    type: 'mcq', points: 5, required: true,
    prompt: 'Which of these is a JavaScript runtime?',
    options: [
      { id: 'node', label: 'Node.js' },
      { id: 'django', label: 'Django' },
      { id: 'laravel', label: 'Laravel' },
      { id: 'rails', label: 'Ruby on Rails' },
    ],
    correctOptionIds: ['node'],
    config: { section: 'Quick checks' },
  },
  {
    type: 'multi_select', points: 5, required: true,
    prompt: 'Which of these are version control systems? Choose every one that applies.',
    options: [
      { id: 'git', label: 'Git' },
      { id: 'svn', label: 'Subversion' },
      { id: 'mysql', label: 'MySQL' },
      { id: 'merc', label: 'Mercurial' },
    ],
    correctOptionIds: ['git', 'svn', 'merc'],
    config: { section: 'Quick checks' },
  },
  {
    type: 'true_false', points: 2, required: true,
    prompt: 'A pull request can be reviewed before it is merged.',
    correctOptionIds: ['true'],
    config: { section: 'Quick checks' },
  },
  {
    type: 'short_text', points: 5, required: true,
    prompt: 'In one sentence, what are you hoping to get out of this programme?',
    rubric: 'Any specific, concrete answer scores. Generic enthusiasm with no detail does not.',
    config: { section: 'About you' },
  },
  {
    type: 'long_text', points: 10, required: true,
    prompt: 'Tell us about something you built or learned recently. What was hard about it, and what would you do differently?',
    rubric: 'Looking for a real example with a specific difficulty named and a concrete lesson drawn from it. Reward honesty about what went wrong.',
    config: { section: 'About you' },
  },
  {
    type: 'video', points: 10, required: true,
    prompt: 'Record a short introduction: who you are, and why this programme. Up to 2 minutes.',
    rubric: 'Clear, audible, and answers both halves of the question.',
    config: { section: 'Recorded answers', maxRecordingSeconds: 120 },
  },
  {
    type: 'audio', points: 10, required: true,
    prompt: 'In your own voice, describe a time you had to learn something quickly. Up to 90 seconds.',
    rubric: 'A specific situation rather than a general claim about being a fast learner.',
    config: { section: 'Recorded answers', maxRecordingSeconds: 90 },
  },
  {
    type: 'code', points: 10, required: true,
    prompt: 'Write a function that returns the sum of two numbers.',
    rubric: 'Correct, readable, handles the obvious case. Do not penalise style.',
    config: {
      section: 'Practical',
      codeLanguage: 'javascript',
      starterCode: 'function add(a, b) {\n  // your code here\n}\n',
    },
  },
  {
    type: 'file_upload', points: 5, required: false,
    prompt: 'Attach your CV or a piece of work you are proud of. Optional.',
    config: { section: 'Practical' },
  },
  {
    type: 'external_link', points: 5, required: false,
    prompt: 'Link to your GitHub, portfolio or anything else you would like us to look at. Optional.',
    config: { section: 'Practical' },
  },
];

function arg(name, fallback = null) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

async function main() {
  const slug = arg('workspace');
  const title = arg('title', DEFAULT_TITLE);
  if (!slug) throw new Error('Say which workspace: --workspace=<slug>');

  const org = await models.Organization.findOne({
    where: { slug }, attributes: ['id', 'name', 'slug'], skipOrganizationScope: true,
  });
  if (!org) throw new Error(`No workspace with slug "${slug}"`);

  /*
   * Enter the workspace deliberately. A script has no ambient request
   * context, and this database holds six workspaces, so the scoping hook's
   * "first organisation" fallback would be a coin toss.
   */
  await runWithRequestContext({ organizationId: org.id }, async () => {
    const assessmentService = require('../src/services/assessmentService');

    // Who owns it: this workspace's owner, else any admin in it.
    const membership = await models.OrganizationMembership.findOne({
      where: { organizationId: org.id, role: 'owner' }, attributes: ['userId'],
      skipOrganizationScope: true,
    }) || await models.OrganizationMembership.findOne({
      where: { organizationId: org.id, role: 'admin' }, attributes: ['userId'],
      skipOrganizationScope: true,
    });
    const owner = membership && await models.User.findByPk(membership.userId, { attributes: ['id', 'email'] });
    if (!owner) throw new Error('No admin or owner in this workspace to own the assessment');

    let assessment = await models.Assessment.findOne({ where: { title } });
    if (assessment) {
      console.log(`  · "${title}" already exists — replacing its questions`);
    } else {
      assessment = await assessmentService.createAssessment({
        title,
        description: 'A test paper with one question of every type, for checking the applicant runner end to end.',
        instructions: [
          'This paper exists so the team can test every kind of question.',
          'Answer anything you like — nobody is being judged on it.',
          'The video and audio questions need a working camera and microphone.',
        ].join(' '),
        passingScore: null,
        timeLimitMins: null,
        enforceTimeLimit: false,
        // Deliberately off: proctoring puts a camera and screen-share gate in
        // front of the paper, which gets in the way of testing the questions
        // themselves. Turn it on in the builder when that is what you are testing.
        proctored: false,
      }, owner.id);
      console.log(`  ✓ created "${title}"`);
    }

    await assessmentService.setQuestions(assessment.id, QUESTIONS);
    console.log(`  ✓ ${QUESTIONS.length} questions set, one of each type`);

    if (assessment.status !== 'published') {
      await assessmentService.updateAssessment(assessment.id, { status: 'published' });
      console.log('  ✓ published');
    }

    console.log(`\n✅ "${title}" is live in ${org.name} (${org.slug}), attached to no intake.`);
    console.log(`   Assessment id: ${assessment.id}`);
    console.log('   Attach it from an intake\'s Admissions settings when you want somebody to sit it.');
  });
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error('❌', e.message); process.exit(1); });
