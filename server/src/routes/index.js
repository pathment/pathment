const express = require('express');
const router = express.Router();

const authRoutes = require('./auth');
const adminRoutes = require('./admin');
const programRoutes = require('./programs');
const enrollmentRoutes = require('./enrollments');
const matchingRoutes = require('./matching');
const performanceRoutes = require('./performance');
const autoReplyRoutes = require('./autoReply');
const mentorRoutes = require('./mentors');
const menteeRoutes = require('./mentees');
const taskRoutes = require('./tasks');
const submissionRoutes = require('./submissions');
const profileRoutes = require('./profile');
const skillRoutes = require('./skills');
const messagingRoutes = require('./messaging');
const gamificationRoutes = require('./gamification');
const activityRoutes = require('./activity');
const clanRoutes = require('./clans');
const mentorAreaRoutes = require('./mentor');
const handoverPoolRoutes = require('./handoverPool');
const groupDiscussionRoutes = require('./groupDiscussions');
const menteeAreaRoutes = require('./mentee');
const frictionRoutes = require('./friction');
const meetingRoutes = require('./meetings');
const announcementRoutes = require('./announcements');
const communityRoutes = require('./community');
const clanRequestRoutes = require('./clanRequests');
const rewardsRoutes = require('./rewards');
const libraryRoutes = require('./library');
const scheduleRoutes = require('./schedules');
const trackRoutes = require('./tracks');
const linearRoadmapRoutes = require('./linearRoadmaps');
const mentorSpecRoutes = require('./mentorSpec');
const intakeRoutes = require('./intake');
const assessmentRoutes = require('./assessments');
const publicRoutes = require('./public');
const accessRoutes = require('./access');
const aiConnectionRoutes = require('./aiConnections');
const programReviewRoutes = require('./programReviews');
const changelogRoutes = require('./changelog');
const interviewRoutes = require('./interviews');
const quizRoutes = require('./quizzes');

/**
 * API Routes
 */

// Health check
router.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// Auth routes
router.use('/auth', authRoutes);
router.use('/organizations', require('./organizations'));

// Profile and skills routes
router.use('/profile', profileRoutes);
router.use('/email', require('./emailPublic')); // public: one-click unsubscribe
router.use('/skills', skillRoutes);

// Admin routes (protected)
router.use('/admin', adminRoutes);

// Program routes
router.use('/programs', programRoutes);

// Enrollment and matching routes
router.use('/enrollments', enrollmentRoutes);
router.use('/matches', matchingRoutes);

// Performance scores: the mentee's own, a clan ranked, and what it is made of.
router.use('/performance', performanceRoutes);

// Auto reply: setup, readiness and the drafts waiting on a mentor.
router.use('/auto-reply', autoReplyRoutes);

// Mentor and Mentee routes
router.use('/mentors', mentorRoutes);
router.use('/mentees', menteeRoutes);

// System Pool (pre-clan selection): operators/reviewers, and candidates' own work
const poolRoutes = require('./pools');
router.use('/pools', poolRoutes.pools);
router.use('/candidate', poolRoutes.candidate);

// Task routes
router.use('/tasks', taskRoutes);
router.use('/interviews', interviewRoutes);
router.use('/quizzes', quizRoutes);

// Submission routes
router.use('/submissions', submissionRoutes);

// Messaging & notifications routes
router.use('/messaging', messagingRoutes);

// Gamification routes
router.use('/gamification', gamificationRoutes);

// Activity tracking routes
router.use('/activity', activityRoutes);

// Clan routes (mentor-led groups inside a program)
router.use('/clans', clanRoutes);

// Mentor-area routes (logged-in mentor's cohort, etc.)
router.use('/mentor', mentorAreaRoutes);

// Mentee-area routes (logged-in mentee's own progress, etc.)
router.use('/mentee', menteeAreaRoutes);

// The handover pool: mentees offered out of one clan and taken into another.
// Named apart from /pools (the candidate selection pools) on purpose — they are
// different features and the two paths must not read as the same one.
router.use('/handover-pool', handoverPoolRoutes);
// Group discussions: scenarios, their groups, and each group's chat members.
router.use('/group-discussions', groupDiscussionRoutes);

// Blockers & delay events (friction / fairness inputs)
router.use('/', frictionRoutes);

// 1:1 scheduling (availability + meetings)
router.use('/meetings', meetingRoutes);

// Org announcements
router.use('/announcements', announcementRoutes);

// In-app "What's New" changelog (role-filtered feed + admin authoring)
router.use('/changelog', changelogRoutes);

// Mentee cohort community feed
router.use('/community', communityRoutes);

// Admin clan operations (change requests, cross-clan, policies)
router.use('/clan-requests', clanRequestRoutes);

// Rewards (gifts + redemptions)
router.use('/rewards', rewardsRoutes);

// Mentor Library (org documents)
router.use('/library', libraryRoutes);

// Talks library (shared talks with categories)
router.use('/talks', require('./talks'));
router.use('/talk-playlists', require('./talkPlaylists'));

// Schedule engine (templates + per-mentee slot schedules)
router.use('/schedules', scheduleRoutes);

// Tracks (per-mentee personal lanes)
router.use('/tracks', trackRoutes);

// Linear roadmaps: mentee progress (/me) + admin org authoring (/org)
router.use('/roadmaps', linearRoadmapRoutes);

// Mentor handbook (admin-authored org doc, read by mentors)
router.use('/mentor-spec', mentorSpecRoutes);

// Registration intake - cohorts + applications (admin)
router.use('/intake', intakeRoutes);

// Assessment authoring (admin)
router.use('/assessments', assessmentRoutes);

// Public, unauthenticated intake - program catalog + apply + applicant status
router.use('/public', publicRoutes);

// Reference geography - countries, regions, cities, and a country's timezones
router.use('/geo', require('./geo'));

// IAM - scoped role grants + effective-permission lookup
router.use('/access', accessRoutes);

// AI connections - admin BYO provider keys + feature routing
router.use('/ai-connections', aiConnectionRoutes);

// Platform console - operator surface spanning every workspace
router.use('/platform', require('./platform'));

// External apps - platform catalog + per-workspace connections
router.use('/apps', require('./externalApps'));
// Settings → Integrations: API keys, sync connections, sync history (public API: /api/v1).
router.use('/integrations', require('./integrations'));

// External courses (Buildment) - assignable catalog + per-task enrollment/progress
router.use('/courses', require('./courses'));

// Program reviews - anonymous mentee→mentor feedback at completion
router.use('/program-reviews', programReviewRoutes);

// Email queue admin: DLQ inspection, retry, suppression list
router.use('/admin/emails', require('./emailAdmin'));

// In-app feedback / bug reports: anyone submits, admins triage
router.use('/feedback', require('./feedback'));

// Custom Certificate Management System
router.use('/certificates', require('./certificates'));
router.use('/top-performers', require('./topPerformers'));
router.use('/open-source-orgs', require('./openSourceOrgs'));

module.exports = router;
