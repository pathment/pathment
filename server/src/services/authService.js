const bcrypt = require('bcrypt');
const { Op } = require('sequelize');
const { sequelize, models } = require('../db');
const { 
  AuthenticationError, 
  ConflictError, 
  NotFoundError,
  ValidationError,
  AuthorizationError
} = require('../utils/errors/errorTypes');
const { AUTH_MESSAGES } = require('../utils/responses/messages');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  generateRandomToken,
  hashToken
} = require('../utils/jwt');
const notificationOrchestrator = require('./notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { mapResponsesToProfile } = require('../config/intakeProfileFields');
const logger = require('../utils/logger');
const { orgLogoThumb } = require('../utils/imageUrl');

/**
 * How long after rotation a spent refresh token is still treated as a retry
 * rather than a replay.
 *
 * Two honest clients can present the same token at once — a page firing several
 * requests at expiry, or a phone resuming from background. Below this window we
 * assume the race; above it we assume theft and end every session. 60s is well
 * past any real retry and far short of anything useful to an attacker.
 */
const REUSE_GRACE_MS = 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A remembered session lasts this long after it was last USED (it slides). */
const LONG_SESSION_MS = 30 * DAY_MS;
/** A "don't remember me" web session: one day from sign-in, never extended. */
const SHORT_SESSION_MS = DAY_MS;
/** However actively a session is used, it ends this long after the sign-in. */
const SESSION_CEILING_MS = 90 * DAY_MS;

/**
 * A refresh token carries its session's facts, so rotation needs no extra
 * columns: `ss` (session start, epoch seconds), `sl` (sliding length in
 * seconds, 0 for a fixed one-day session) and a short random `n` so two tokens
 * minted in the same second are never the same string.
 */
const mintRefresh = (userId, { ss, sl }, expiresAt) => generateRefreshToken(
  { id: userId, ss, sl, n: require('crypto').randomBytes(3).toString('hex') },
  `${Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000))}s`,
);

class AuthService {
  async getActiveInviteByToken(inviteToken, transaction) {
    const tokenHash = hashToken(inviteToken);
    const invite = await models.RegistrationInvite.findOne({
      where: { tokenHash },
      ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
      transaction
    });

    if (!invite) {
      throw new ValidationError('Invalid invite token');
    }

    if (invite.revokedAt) {
      throw new ValidationError('This invite has been revoked');
    }

    if (invite.usedAt) {
      throw new ValidationError('This invite has already been used');
    }

    if (new Date(invite.expiresAt) <= new Date()) {
      throw new ValidationError('This invite has expired');
    }

    return invite;
  }

  async getRegistrationInviteDetails(inviteToken) {
    if (!inviteToken) {
      throw new ValidationError('Invite token is required');
    }

    const invite = await this.getActiveInviteByToken(inviteToken);

    // Surface the placement so the registration page can show (read-only)
    // which program/clan the person is joining.
    const [organization, program, clan, application] = await Promise.all([
      models.Organization.findByPk(invite.organizationId, {
        attributes: ['id', 'name', 'slug', 'logoUrl'],
        skipOrganizationScope: true
      }),
      invite.programId ? models.Program.findByPk(invite.programId, { attributes: ['id', 'name', 'pictureUrl'] }) : null,
      invite.clanId ? models.Clan.findByPk(invite.clanId, { attributes: ['id', 'name'] }) : null,
      // If this invite came from an application, prefill the registrant's name
      // so they don't re-type what they already gave at intake.
      models.Application.findOne({ where: { inviteId: invite.id }, attributes: ['firstName', 'lastName'] })
    ]);

    const existingUser = await models.User.findOne({ where: { email: invite.email } });

    return {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
      existingAccount: Boolean(existingUser),
      organization: organization ? {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logoUrl: orgLogoThumb(organization.logoUrl || null) || null
      } : null,
      program: program ? { id: program.id, name: program.name, pictureUrl: program.pictureUrl || null } : null,
      clan: clan ? { id: clan.id, name: clan.name } : null,
      applicant: application ? { firstName: application.firstName || '', lastName: application.lastName || '' } : null,
      // A System Pool invitation: the person lands in the candidate area, not
      // the mentee portal, once they have an account.
      pool: invite.metadata?.pool ? { id: invite.metadata.poolId || null } : null
    };
  }

  /**
   * Logged-in user accepts a clan invite for their existing account.
   * Email on the invite must match the authenticated user; client cannot pick userId.
   */
  async acceptRegistrationInvite(actor, inviteToken) {
    if (!actor?.id) throw new AuthenticationError('Authentication required');
    if (!inviteToken) throw new ValidationError('Invite token is required');
    const organizationService = require('./organizationService');
    return sequelize.transaction(async transaction => {
      const invite = await this.getActiveInviteByToken(inviteToken, transaction);
      if (invite.email.toLowerCase() !== String(actor.email || '').toLowerCase()) {
        throw new AuthorizationError('This invite is for a different account');
      }
      const organizationId = invite.organizationId;
      await models.OrganizationSubscription.findOne({
        where: { organizationId }, transaction, lock: transaction.LOCK.UPDATE,
      });
      let workspaceMembership = await models.OrganizationMembership.findOne({
        where: { organizationId, userId: actor.id }, transaction,
      });
      if (workspaceMembership?.status === 'suspended') {
        throw new AuthorizationError('Your workspace membership is suspended');
      }
      if (workspaceMembership?.status !== 'active') {
        await organizationService.assertLimit(organizationId, 'members', null, { transaction, role: invite.role });
        if (workspaceMembership) {
          await workspaceMembership.update({ status: 'active', joinedAt: new Date() }, { transaction });
        } else {
          workspaceMembership = await models.OrganizationMembership.create({
            organizationId, userId: actor.id, role: 'member', status: 'active',
            joinedAt: new Date(), invitedBy: invite.invitedBy,
          }, { transaction });
        }
      }
      const poolMemberService = require('./poolMemberService');
      const poolOnly = poolMemberService.isPoolOnlyInvite(invite);
      // A pool-only invitation makes a CANDIDATE, not a mentee: no mentee
      // profile, so no mentee portal until they are placed in a clan.
      if (!poolOnly) {
        const profile = invite.role === 'mentor' ? models.MentorProfile : models.MenteeProfile;
        await profile.findOrCreate({ where: { userId: actor.id }, transaction });
      }
      let membership = null;
      // Already a mentee there: an existing account accepted from an intake is
      // placed in its round the moment it is accepted, before it ever opens the
      // invitation that says so. Opening it must not then fail on "already a
      // mentee of this clan".
      const alreadyThere = invite.clanId && invite.role !== 'mentor'
        ? await models.ClanMembership.findOne({
          where: { clanId: invite.clanId, userId: actor.id, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
          transaction,
        })
        : null;
      if (alreadyThere) {
        membership = alreadyThere;
      } else if (invite.clanId) {
        membership = await require('./clanService').addMember(invite.clanId, {
          userId: actor.id, role: invite.role === 'mentor' ? 'co_mentor' : 'mentee',
        }, null, { transaction });
      } else if (invite.role === 'mentee' && invite.programId) {
        await models.Enrollment.findOrCreate({
          where: { menteeId: actor.id, programId: invite.programId },
          defaults: { status: 'pending_match', enrolledAt: new Date() }, transaction,
        });
      } else if (invite.role === 'mentor') {
        throw new ValidationError('A mentor invite must specify a clan');
      }
      // An invitation issued from an intake application belongs to this account
      // now, so the applicant row points at it (the admin's intake list reads
      // the account from there, as it does for someone who registers fresh).
      await require('./applicationService').linkUserByInvite(invite.id, actor.id, transaction);
      // Any invitation proves the address: link every pool membership waiting on it.
      const poolMemberIds = await poolMemberService.activateForUser(actor, { organizationId, transaction });
      // Consume the invitation in the same transaction as membership/placement.
      await invite.update({ usedAt: new Date(), usedBy: actor.id }, { transaction });
      return { membership, clanId: invite.clanId, role: invite.role, poolMemberIds };
    }).then(async (result) => {
      // Hand out the pools' work only once the account is committed.
      if (result.poolMemberIds?.length) {
        await require('./poolMemberService').afterActivation(result.poolMemberIds)
          .catch((e) => console.warn('pool activation follow-up failed:', e.message));
      }
      // An applicant accepted before they had an account joins the round their
      // intake feeds now that they do.
      await require('./poolAutomationService').placeAcceptedForUser(actor.id)
        .catch((e) => console.warn('round placement after invite failed:', e.message));
      return result;
    });
  }

  /**
   * Public clan join slug → registration context (email not locked; membership
   * still requires a later join request + lead approval).
   */
  async getClanJoinRegistrationDetails(clanJoinSlug) {
    const clanPublicJoinService = require('./clanPublicJoinService');
    return clanPublicJoinService.getRegistrationDetailsForSlug(clanJoinSlug);
  }

  /**
   * Register a new user
   */
  async register(userData) {
    const {
      firstName,
      lastName,
      email,
      password,
      inviteToken,
      clanJoinSlug,
      organization,
      phoneNumber,
      dateOfBirth,
      bio
    } = userData;

    if (organization && !inviteToken && !clanJoinSlug) {
      return this._registerOrganizationOwner({ firstName, lastName, email, password, organization });
    }

    if (clanJoinSlug && !inviteToken) {
      return this._registerViaClanJoinSlug({
        firstName,
        lastName,
        email,
        password,
        clanJoinSlug,
        phoneNumber,
        dateOfBirth
      });
    }

    if (!inviteToken) {
      throw new ValidationError('Invite token is required');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const hashedPassword = await bcrypt.hash(password, 12);

    // Captured inside the txn so we can notify the clan's mentors after commit.
    let placedMenteeClan = null; // { id, name } when a mentee is placed into a clan
    let activatedPoolMemberIds = []; // System Pool memberships this account activated

    const result = await sequelize.transaction(async (transaction) => {
      const invite = await this.getActiveInviteByToken(inviteToken, transaction);

      if (invite.email.toLowerCase() !== normalizedEmail) {
        throw new ValidationError('This invite is only valid for a specific email address');
      }

      const role = invite.role;

      const organizationService = require('./organizationService');
      const organizationId = invite.organizationId || await organizationService.currentId();
      await organizationService.assertLimit(organizationId, 'members', null, { transaction, role });

      // Check if email already exists
      const existingUser = await models.User.findOne({ where: { email: normalizedEmail }, transaction });
      if (existingUser) {
        throw new ConflictError(AUTH_MESSAGES.EMAIL_ALREADY_EXISTS);
      }

      // Carry forward whatever the applicant already gave at intake - so they
      // never re-type it. Map the linked application's answers onto the user +
      // mentee profile, and skip the onboarding steps they've effectively done.
      const application = await models.Application.findOne({ where: { inviteId: invite.id }, transaction });
      const { userPatch, profilePatch } = application
        ? mapResponsesToProfile(application.responses)
        : { userPatch: {}, profilePatch: {} };
      // The mentee-profile step is satisfied once we have any of the core fields.
      const coreProfileKnown = ['currentEducation', 'currentOccupation', 'learningGoals', 'interests']
        .some((k) => profilePatch[k] != null && (!Array.isArray(profilePatch[k]) || profilePatch[k].length));

      const user = await models.User.create({
        firstName: firstName || application?.firstName || null,
        lastName: lastName || application?.lastName || null,
        email: normalizedEmail,
        passwordHash: hashedPassword,
        role,
        phoneNumber,
        dateOfBirth,
        // Pre-fill location/contact collected at intake (explicit form input wins).
        ...userPatch,
        // Skip the profile step of onboarding when intake already captured it.
        onboardingStep: role === 'mentee' && coreProfileKnown ? 1 : 0,
        // Email is already proven valid - invite was sent to this exact address
        emailVerified: true,
        emailVerifiedAt: new Date(),
        status: 'active'
        // The invite decides the workspace, not whichever one the request came through.
      }, { transaction, workspaceMembership: false });

      await models.OrganizationMembership.findOrCreate({
        where: { organizationId, userId: user.id },
        defaults: { role: role === 'admin' ? 'admin' : 'member', status: 'active', joinedAt: new Date(), invitedBy: invite.invitedBy },
        transaction,
      });

      const poolMemberService = require('./poolMemberService');
      if (role === 'mentor') {
        await models.MentorProfile.create({
          userId: user.id,
          bio: bio || null,
          specialization: [],
          yearsOfExperience: 0,
          maxMentees: 5
        }, { transaction });
      } else if (!poolMemberService.isPoolOnlyInvite(invite)) {
        // A pool-only invitation makes a CANDIDATE: no mentee profile, so no
        // mentee portal until placement creates one (clanService.addMember).
        await models.MenteeProfile.create({
          userId: user.id,
          interests: [],
          currentEducation: null,
          currentOccupation: null,
          priorExperience: null,
          preferredLearningStyle: 'visual',
          learningGoals: [],
          currentLevel: 1,
          totalPoints: 0,
          // Overlay anything the applicant already provided at intake.
          ...profilePatch
        }, { transaction });
      }

      await models.UserSettings.create({ userId: user.id }, { transaction });

      // Any invitation proves the address: link every System Pool membership
      // waiting on it in this workspace. Their work is handed out after commit.
      activatedPoolMemberIds = await poolMemberService.activateForUser(user, { organizationId, transaction });

      // The invite is the placement - enroll/place strictly from the token,
      // never from anything the registrant sent. Stale placement (program/clan
      // deleted after the invite was issued) degrades gracefully.
      if (role === 'mentee' && invite.programId) {
        const program = await models.Program.findByPk(invite.programId, { transaction });
        if (program) {
          await models.Enrollment.create({
            menteeId: user.id,
            programId: invite.programId,
            // Trace the enrollment back to its intake cohort, when present.
            cohortId: invite.cohortId || null,
            // Placed into a clan on the same invite ⇒ already matched.
            status: invite.clanId ? 'active' : 'pending_match',
            enrolledAt: new Date()
          }, { transaction });
        }
      }

      if (invite.clanId) {
        const clan = await models.Clan.findByPk(invite.clanId, { transaction });
        if (clan) {
          let membershipRole = 'mentee';
          if (role === 'mentor') {
            // First mentor on the clan becomes its lead; later ones co-mentor.
            if (!clan.leadMentorId) {
              membershipRole = 'lead_mentor';
              clan.leadMentorId = user.id;
              await clan.save({ transaction });
            } else {
              membershipRole = 'co_mentor';
            }
          }
          await models.ClanMembership.create({
            clanId: clan.id,
            userId: user.id,
            role: membershipRole,
            status: 'active'
          }, { transaction });

          if (membershipRole === 'mentee') {
            placedMenteeClan = { id: clan.id, name: clan.name };
          }
        }
      }

      // Apply any pre-assigned role grants carried on the invite (e.g. an
      // "invite with access" that makes the new account a program_admin).
      const pendingGrants = Array.isArray(invite.metadata?.pendingGrants) ? invite.metadata.pendingGrants : [];
      for (const g of pendingGrants) {
        if (!g || !g.role) continue;
        await models.RoleAssignment.create({
          userId: user.id,
          role: g.role,
          scopeType: g.scopeType || 'org',
          scopeId: g.scopeId || null,
          grantedBy: invite.invitedBy
        }, { transaction }).catch(() => {});
      }

      // Link the originating application (if this invite came from intake).
      await models.Application.update(
        { userId: user.id },
        { where: { inviteId: invite.id }, transaction }
      );

      invite.usedAt = new Date();
      invite.usedBy = user.id;
      await invite.save({ transaction });

      return { user };
    });

    notificationOrchestrator.sendWelcomeEmail(result.user).catch((error) => {
      console.warn('welcome email failed:', error.message);
    });

    // Tell the clan's mentors a new mentee actually joined their clan.
    if (placedMenteeClan) {
      this._notifyClanMentorsOfNewMentee({ clan: placedMenteeClan, mentee: result.user }).catch((e) =>
        console.warn('new-mentee notify failed:', e.message)
      );
    }

    // Now the account is committed, hand out the pools' qualifying work.
    if (activatedPoolMemberIds.length) {
      await require('./poolMemberService').afterActivation(activatedPoolMemberIds)
        .catch((e) => console.warn('pool activation follow-up failed:', e.message));
    }
    // And join the selection round of any intake that already accepted them.
    await require('./poolAutomationService').placeAcceptedForUser(result.user.id)
      .catch((e) => console.warn('round placement after register failed:', e.message));

    const userResponse = result.user.toJSON();
    delete userResponse.passwordHash;

    return { user: userResponse };
  }

  /**
   * Public organization signup. The account and its first workspace are one
   * atomic operation, so a slug conflict or plan/setup failure cannot leave a
   * user stranded without an organization. Member registration remains invite
   * based; this path always creates an admin owner.
   */
  async _registerOrganizationOwner({ firstName, lastName, email, password, organization }) {
    const organizationService = require('./organizationService');
    if (!organizationService.organizationSignupEnabled()) {
      throw new AuthorizationError('New organization signup is temporarily unavailable');
    }

    const normalizedEmail = String(email || '').trim().toLowerCase();
    const hashedPassword = await bcrypt.hash(password, 12);
    const verificationToken = generateRandomToken();
    const tokenHash = hashToken(verificationToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const result = await sequelize.transaction(async (transaction) => {
      const existingUser = await models.User.findOne({ where: { email: normalizedEmail }, transaction });
      if (existingUser) throw new ConflictError(AUTH_MESSAGES.EMAIL_ALREADY_EXISTS);

      const user = await models.User.create({
        firstName,
        lastName,
        email: normalizedEmail,
        passwordHash: hashedPassword,
        role: 'admin',
        emailVerified: false,
        status: 'active',
        // Their only workspace is the one created next, as owner. Never the
        // default tenant this unscoped request happens to resolve to.
      }, { transaction, workspaceMembership: false });

      await models.UserSettings.create({ userId: user.id }, { transaction });
      const createdOrganization = await organizationService.create(user.id, organization, {
        transaction,
        allowInitialWorkspace: true,
      });
      await models.EmailVerificationToken.create({
        userId: user.id,
        token: tokenHash,
        expiresAt,
      }, { transaction });

      return { user, organization: createdOrganization };
    });

    notificationOrchestrator.sendEmailVerificationEmail(result.user, verificationToken, result.organization.slug).catch((error) => {
      console.warn('organization owner verification email failed:', error.message);
    });

    const userResponse = result.user.toJSON();
    delete userResponse.passwordHash;
    return { user: userResponse, organization: result.organization, requiresEmailVerification: true };
  }

  /**
   * Register via a public clan joining slug. Creates a mentee account + program
   * enrollment (pending_match). Does NOT create ClanMembership — the user must
   * still submit a join request and get Lead Mentor approval.
   */
  async _registerViaClanJoinSlug({
    firstName,
    lastName,
    email,
    password,
    clanJoinSlug,
    phoneNumber,
    dateOfBirth
  }) {
    const clanPublicJoinService = require('./clanPublicJoinService');
    const { clan } = await clanPublicJoinService.requireOpenBySlug(clanJoinSlug);

    const normalizedEmail = email.trim().toLowerCase();
    const hashedPassword = await bcrypt.hash(password, 12);

    const result = await sequelize.transaction(async (transaction) => {
      const existingUser = await models.User.findOne({ where: { email: normalizedEmail }, transaction });
      if (existingUser) {
        throw new ConflictError(AUTH_MESSAGES.EMAIL_ALREADY_EXISTS);
      }

      const organizationService = require('./organizationService');
      const organizationId = await organizationService.currentId();
      // Self-registration always creates a mentee.
      await organizationService.assertLimit(organizationId, 'members', null, { transaction, role: 'mentee' });

      const user = await models.User.create({
        firstName,
        lastName,
        email: normalizedEmail,
        passwordHash: hashedPassword,
        role: 'mentee',
        phoneNumber,
        dateOfBirth,
        onboardingStep: 0,
        // Possession of an admin-authorized, enabled join link is the invite gate.
        emailVerified: true,
        emailVerifiedAt: new Date(),
        status: 'active'
      }, { transaction });

      await models.OrganizationMembership.findOrCreate({
        where: { organizationId, userId: user.id },
        defaults: { role: 'member', status: 'active', joinedAt: new Date() },
        transaction,
      });

      await models.MenteeProfile.create({
        userId: user.id,
        interests: [],
        currentEducation: null,
        currentOccupation: null,
        priorExperience: null,
        preferredLearningStyle: 'visual',
        learningGoals: [],
        currentLevel: 1,
        totalPoints: 0
      }, { transaction });

      await models.UserSettings.create({ userId: user.id }, { transaction });

      if (clan.programId) {
        const program = await models.Program.findByPk(clan.programId, { transaction });
        if (program) {
          await models.Enrollment.create({
            menteeId: user.id,
            programId: clan.programId,
            status: 'pending_match',
            enrolledAt: new Date()
          }, { transaction });
        }
      }

      return { user, clanJoinSlug: clan.publicJoinSlug };
    });

    notificationOrchestrator.sendWelcomeEmail(result.user).catch((error) => {
      console.warn('welcome email failed:', error.message);
    });

    const userResponse = result.user.toJSON();
    delete userResponse.passwordHash;

    return {
      user: userResponse,
      clanJoin: {
        slug: result.clanJoinSlug,
        joinPath: `/clan/join/${result.clanJoinSlug}`,
        requiresApproval: true
      }
    };
  }

  /** Notify a clan's mentors (lead + co) that a new mentee has joined their clan. */
  async _notifyClanMentorsOfNewMentee({ clan, mentee }) {
    const mentors = await models.ClanMembership.findAll({
      where: { clanId: clan.id, role: ['lead_mentor', 'co_mentor'], status: 'active' },
      attributes: ['userId']
    });
    const recipientIds = [...new Set(mentors.map((m) => m.userId).filter((id) => id && id !== mentee.id))];
    if (recipientIds.length === 0) return;

    const menteeName = `${mentee.firstName || ''} ${mentee.lastName || ''}`.trim() || mentee.email;
    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.NEW_MENTEE_IN_CLAN,
      recipients: recipientIds.map((userId) => ({ userId })),
      payload: {
        title: 'New mentee in your clan',
        message: `${menteeName} has joined your clan "${clan.name}".`,
        actionUrl: '/mentor/mentees',
        actionLabel: 'View mentees',
        relatedEntityType: 'new_mentee',
        relatedEntityId: mentee.id,
        emailSubject: `Pathment: ${menteeName} joined your clan`
      }
      // Dedupe falls back to the payload (new_mentee + mentee.id), which is a real UUID.
    });
  }

  /**
   * Login user
   */
  async login(email, password, rememberMe = false, client = 'web') {
    const normalizedEmail = email.trim().toLowerCase();

    // Find user
    const user = await models.User.findOne({ 
      where: { email: normalizedEmail },
      include: [
        { model: models.MentorProfile, as: 'mentorProfile' },
        { model: models.MenteeProfile, as: 'menteeProfile' },
        { model: models.AdminProfile, as: 'adminProfile' }
      ]
    });

    if (!user) {
      // Run a dummy bcrypt check so non-existent emails match real timing.
      await bcrypt.compare(password, '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6S3B7m1rG8Q2jF6y9Q1zW9dN8c3f1eG').catch(() => {});
      throw new AuthenticationError(AUTH_MESSAGES.INVALID_CREDENTIALS);
    }

    // Verify password BEFORE revealing account status (prevents email/status enumeration).
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      throw new AuthenticationError(AUTH_MESSAGES.INVALID_CREDENTIALS);
    }

    // Check if account is active
    if (user.status === 'suspended') {
      throw new AuthenticationError('Your account has been blocked. Please contact an administrator.');
    } else if (user.status !== 'active') {
      throw new AuthenticationError(AUTH_MESSAGES.ACCOUNT_DISABLED);
    }

    if (!user.emailVerified) {
      throw new AuthenticationError(AUTH_MESSAGES.EMAIL_NOT_VERIFIED);
    }

    // Check if 2FA is enabled
    if (user.twoFactorEnabled) {
      return this._twoFactorChallenge(user);
    }

    // Update last login
    user.lastLoginAt = new Date();
    await user.save();

    // Generate tokens
    const accessToken = generateAccessToken({ 
      id: user.id, 
      email: user.email, 
      role: user.role 
    });
    // "Remember me" drives the session length: 30 days when checked, otherwise a
    // short 1-day session (the client also holds these tokens in session storage
    // so they vanish when the browser closes).
    const { refreshToken } = await this._issueRefreshToken(user, { rememberMe, client });

    // Remove password from response
    const userResponse = await this.getCurrentUser(user.id);

    if (userResponse.capabilities.includes('mentee')) {
      const gamificationService = require('./gamificationService');
      // Finish this non-critical write before the request returns. Leaving it
      // detached let the next request/test reset collide with its database
      // locks and could also drop the award when a short-lived process exited.
      await gamificationService.awardDailyLoginPoint(user.id).catch(() => {});
    }

    return {
      user: userResponse,
      accessToken,
      refreshToken
    };
  }

  /**
   * Refresh access token, ROTATING the refresh token as we go.
   *
   * Every exchange spends the presented token and issues a successor, so a
   * refresh token is valid exactly once. That turns a stolen token from a
   * long-lived master key into a single-use one, and — because the legitimate
   * device will inevitably present the same token afterwards — makes the theft
   * detectable rather than silent.
   *
   * A remembered session slides with use (30 days from the last refresh, never
   * past SESSION_CEILING_MS from sign-in); a one-day session keeps its fixed end.
   *
   * Cases, in order:
   *   1. active token                        → rotate and return a new pair
   *   2. spent, successor never used         → the reply was lost; hand the same
   *                                            successor back (any age)
   *   3. spent, chain moved on < 60s ago     → two tabs racing; hand back the live end
   *   4. spent, successor already used       → two parties hold one session; revoke
   *                                            that session only, not other devices
   */
  async refreshAccessToken(refreshToken) {
    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch (error) {
      throw new AuthenticationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    // Check the account BEFORE spending the token: a disabled user should be
    // turned away without their session being rotated underneath them.
    const user = await this._activeUserOrThrow(decoded.id);

    // The lookup and the rotation happen together, under a row lock, so two
    // refreshes arriving at once are serialised: the first rotates, the second
    // sees an already-revoked row and takes the retry path. Without the lock
    // both would pass the "is active" check and each mint a successor, leaving
    // a live refresh token nobody is tracking.
    const outcome = await sequelize.transaction(async (transaction) => {
      // Deliberately NOT filtered on revokedAt — a revoked row is not merely
      // "invalid", it is the signal that something replayed a spent token.
      const row = await models.RefreshToken.findOne({
        where: { token: refreshToken, userId: decoded.id },
        lock: transaction.LOCK.UPDATE,
        transaction
      });

      if (!row) return { kind: 'unknown' };
      if (row.revokedAt) return { kind: 'spent', row };
      if (new Date(row.expiresAt) <= new Date()) return { kind: 'expired' };

      // How long the successor lives. A remembered session SLIDES: using the
      // app keeps it alive, so an active person is never cut off at day 30 —
      // only 30 days of not coming back ends it, and nothing outlives the
      // ceiling. A one-day session keeps its fixed end. Tokens minted before
      // these claims existed were all long sessions bar one in ~300, so they
      // are treated as long, starting now.
      const nowMs = Date.now();
      const ss = Number(decoded.ss) || Math.floor(nowMs / 1000);
      const sl = decoded.sl === undefined ? LONG_SESSION_MS / 1000 : Number(decoded.sl) || 0;
      const expiresAt = sl > 0
        ? new Date(Math.min(nowMs + sl * 1000, ss * 1000 + SESSION_CEILING_MS))
        : new Date(row.expiresAt);
      if (expiresAt.getTime() <= nowMs) return { kind: 'expired' };
      const successor = mintRefresh(user.id, { ss, sl }, expiresAt);

      await models.RefreshToken.create({
        userId: user.id,
        token: successor,
        expiresAt,
        client: row.client,
        lastUsedAt: new Date()
      }, { transaction });

      await row.update({
        revokedAt: new Date(),
        revokedReason: 'rotated',
        replacedByToken: successor,
        lastUsedAt: new Date()
      }, { transaction });

      return { kind: 'rotated', token: successor, expiresAt };
    });

    if (outcome.kind === 'rotated') {
      return {
        accessToken: generateAccessToken({ id: user.id, email: user.email, role: user.role }),
        refreshToken: outcome.token,
        expiresAt: outcome.expiresAt
      };
    }

    if (outcome.kind === 'spent') {
      const { row } = outcome;
      const rotatedAgo = Date.now() - new Date(row.revokedAt).getTime();
      const successor = row.revokedReason === 'rotated' && row.replacedByToken
        ? await models.RefreshToken.findOne({ where: { token: row.replacedByToken } })
        : null;

      /*
       * The token this one was rotated into has NEVER been presented (it is
       * still live): whoever holds it never got to use it. On a real device
       * that is the reply to a refresh that never arrived — the page reloaded,
       * the tab closed, the laptop slept, the network dropped after the server
       * had already rotated. Production showed this, minutes or hours later,
       * signing ~2-5 people out of every device a day as a "theft". Hand the
       * same successor back: nobody else has used the chain, so there is
       * nothing to protect against yet. If a thief and the owner BOTH use it,
       * the next presentation of a spent link is caught below.
       */
      if (successor && !successor.revokedAt && new Date(successor.expiresAt) > new Date()) {
        if (rotatedAgo > REUSE_GRACE_MS) {
          // Allow one lost-reply recovery, then seal this spent token so it
          // cannot be replayed indefinitely without touching the successor.
          await models.RefreshToken.update(
            { revokedReason: 'rotated_recovered' },
            { where: { id: row.id, revokedReason: 'rotated' } }
          );
          logger.info('Refresh reply was lost; handed back the unused successor once', { userId: user.id, rotatedAgoMs: rotatedAgo });
        }
        return {
          accessToken: generateAccessToken({ id: user.id, email: user.email, role: user.role }),
          refreshToken: successor.token,
          expiresAt: successor.expiresAt
        };
      }

      // Its successor was rotated within the retry window (two tabs racing):
      // answer with the chain's live end rather than signing anyone out.
      const tip = await this._liveTipOf(row);
      if (tip && rotatedAgo <= REUSE_GRACE_MS) {
        return {
          accessToken: generateAccessToken({ id: user.id, email: user.email, role: user.role }),
          refreshToken: tip.token,
          expiresAt: tip.expiresAt
        };
      }

      /*
       * A spent link presented after its successor was already used: two
       * parties hold the same session, and we cannot tell the thief from the
       * owner. End THIS session (every token descended from the replayed one)
       * so both must sign in again — but leave the person's other devices
       * alone. Revoking every session they had is what logged people out of
       * their phone because of something that happened in a browser tab.
       */
      const family = await this._descendantsOf(row);
      if (family.length) {
        await models.RefreshToken.update(
          { revokedAt: new Date(), revokedReason: 'reuse_detected' },
          { where: { id: family.map((t) => t.id), revokedAt: null } }
        );
      }
      logger.warn('Refresh token reuse detected; revoked that session', {
        userId: user.id,
        rotatedAgoMs: rotatedAgo,
        previousReason: row.revokedReason,
        revoked: family.filter((t) => !t.revokedAt).length,
      });
      throw new AuthenticationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    throw new AuthenticationError(AUTH_MESSAGES.INVALID_TOKEN);
  }

  /** Every token rotated out of `row`, following the chain forward (bounded). */
  async _descendantsOf(row) {
    const chain = [];
    let token = row.replacedByToken;
    for (let i = 0; token && i < 10000; i++) {
      const next = await models.RefreshToken.findOne({ where: { token } });
      if (!next) break;
      chain.push(next);
      token = next.replacedByToken;
    }
    return chain;
  }

  /** The live token at the end of `row`'s chain, if the session is still alive. */
  async _liveTipOf(row) {
    const chain = await this._descendantsOf(row);
    const tip = chain[chain.length - 1];
    return tip && !tip.revokedAt && new Date(tip.expiresAt) > new Date() ? tip : null;
  }

  /**
   * Mint and persist a refresh token for a fresh sign-in.
   *
   * One place for the session-length rule, because login and the 2FA completion
   * path both need it and had drifted into two copies.
   *
   * A native client always gets the long session: there is no "close the browser"
   * moment on a phone, the token lives in the Keychain/Keystore rather than in
   * web storage, and a 1-day session would mean re-authenticating an app people
   * open for two minutes at a time.
   */
  async _issueRefreshToken(user, { rememberMe = false, client = 'web', transaction } = {}) {
    const longSession = rememberMe || client !== 'web';
    const expiresAt = new Date(Date.now() + (longSession ? LONG_SESSION_MS : SHORT_SESSION_MS));
    const refreshToken = mintRefresh(user.id, {
      ss: Math.floor(Date.now() / 1000),
      sl: longSession ? LONG_SESSION_MS / 1000 : 0,
    }, expiresAt);

    await models.RefreshToken.create({
      userId: user.id,
      token: refreshToken,
      expiresAt,
      client,
      lastUsedAt: new Date()
    }, { transaction });
    return { refreshToken, expiresAt };
  }

  /** Create an opaque, short-lived bridge from a legacy workspace origin. */
  async createDomainHandoff(user, organization, { rememberSession = false, codeChallenge } = {}) {
    require('../utils/domainHandoff').validateChallenge(codeChallenge);
    require('./organizationService').assertWorkspaceAvailable(organization);
    const membership = await models.OrganizationMembership.findOne({
      where: { userId: user.id, organizationId: organization.id, status: 'active' },
      skipOrganizationScope: true,
    });
    if (!membership) throw new AuthorizationError('You do not have access to this workspace');

    const rawToken = generateRandomToken();
    await sequelize.transaction(async transaction => {
      // Keep the temporary table bounded during the rollout without needing a
      // permanent cleanup worker for a temporary compatibility feature.
      await models.DomainHandoffToken.destroy({
        where: { expiresAt: { [Op.lt]: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
        transaction,
        skipOrganizationScope: true,
      });
      await models.DomainHandoffToken.create({
        tokenHash: hashToken(rawToken),
        codeChallenge,
        userId: user.id,
        organizationId: organization.id,
        rememberSession: rememberSession === true,
        expiresAt: new Date(Date.now() + 2 * 60 * 1000),
      }, { transaction, skipOrganizationScope: true });
    });
    return { token: rawToken, workspace: organization.slug, expiresInSeconds: 120 };
  }

  /** Spend a handoff exactly once and mint a session on the shared app origin. */
  async consumeDomainHandoff(rawToken, workspaceSlug, selectedOrganization = null, codeVerifier) {
    const organization = await models.Organization.findOne({
      where: { slug: String(workspaceSlug || '').trim().toLowerCase(), status: { [Op.in]: ['trial', 'active', 'past_due'] } },
      skipOrganizationScope: true,
    });
    if (!organization) throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    require('./organizationService').assertWorkspaceAvailable(organization);
    if (!selectedOrganization || selectedOrganization.id !== organization.id) {
      throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    return sequelize.transaction(async transaction => {
      const handoff = await models.DomainHandoffToken.findOne({
        where: {
          tokenHash: hashToken(String(rawToken || '')),
          organizationId: organization.id,
          usedAt: null,
          expiresAt: { [Op.gt]: new Date() },
        },
        lock: transaction.LOCK.UPDATE,
        transaction,
        skipOrganizationScope: true,
      });
      if (!handoff) throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
      require('../utils/domainHandoff').verifyChallenge(codeVerifier, handoff.codeChallenge);

      const membership = await models.OrganizationMembership.findOne({
        where: { userId: handoff.userId, organizationId: organization.id, status: 'active' },
        transaction,
        skipOrganizationScope: true,
      });
      if (!membership) throw new AuthorizationError('You no longer have access to this workspace');

      const user = await models.User.findByPk(handoff.userId, {
        include: [
          { model: models.MentorProfile, as: 'mentorProfile' },
          { model: models.MenteeProfile, as: 'menteeProfile' },
          { model: models.AdminProfile, as: 'adminProfile' },
        ],
        transaction,
      });
      if (!user || user.status !== 'active' || !user.emailVerified) {
        throw new AuthenticationError(AUTH_MESSAGES.ACCOUNT_DISABLED);
      }

      const userResponse = user.toJSON();
      delete userResponse.passwordHash;
      const authzService = require('./authzService');
      const assignments = await authzService.getAssignments(user);
      userResponse.capabilities = await authzService.getCapabilities(user, { assignments });
      userResponse.permissions = await authzService.getPermissionUnion(user);
      userResponse.canAccessAdmin = await authzService.hasAdminAccess(user, { assignments });
      userResponse.canAccessPools = await authzService.hasPoolAccess(user, { assignments });

      const accessToken = generateAccessToken({ id: user.id, email: user.email, role: user.role });

      await handoff.update({ usedAt: new Date() }, { transaction });
      const { refreshToken } = await this._issueRefreshToken(user, {
        rememberMe: handoff.rememberSession,
        client: 'web',
        transaction,
      });
      return { user: userResponse, accessToken, refreshToken, rememberSession: handoff.rememberSession };
    });
  }

  /** Shared by the refresh paths: the account must still be usable. */
  async _activeUserOrThrow(userId) {
    const user = await models.User.findByPk(userId);
    if (!user || user.status !== 'active') {
      throw new AuthenticationError(AUTH_MESSAGES.USER_NOT_FOUND);
    }
    return user;
  }

  /**
   * Logout — revoke one session.
   *
   * Deliberately keyed on the refresh token ALONE. Logout most often happens
   * when the app has been closed for a while, which is exactly when the access
   * token has expired; requiring one meant "sign out" silently failed to revoke
   * anything and the refresh token stayed live for its full lifetime.
   *
   * If the token was already rotated we revoke its successor too, so signing out
   * mid-refresh cannot leave a live descendant behind.
   */
  async logout(refreshToken) {
    if (!refreshToken) return true;

    const stored = await models.RefreshToken.findOne({ where: { token: refreshToken } });
    if (!stored) return true; // Already gone: logout is idempotent, never an error.

    const tokens = [refreshToken];
    if (stored.replacedByToken) tokens.push(stored.replacedByToken);

    await models.RefreshToken.update(
      { revokedAt: new Date(), revokedReason: 'logout' },
      { where: { token: { [Op.in]: tokens }, revokedAt: null } }
    );

    return true;
  }

  /**
   * Sign out everywhere — every device, including this one.
   *
   * The honest version of what the security screen promises. Also the right
   * response to "I think someone has my password".
   */
  async logoutAll(userId, reason = 'logout_all') {
    const [count] = await models.RefreshToken.update(
      { revokedAt: new Date(), revokedReason: reason },
      { where: { userId, revokedAt: null } }
    );
    return { revoked: count };
  }

  /**
   * Verify email
   */
  async verifyEmail(token) {
    const hashedToken = hashToken(token);

    // Find token
    const verificationToken = await models.EmailVerificationToken.findOne({
      where: {
        token: hashedToken,
        usedAt: null,
        expiresAt: { [Op.gt]: new Date() }
      }
    });

    if (!verificationToken) {
      throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    // Update user
    await models.User.update(
      { emailVerified: true, emailVerifiedAt: new Date() },
      { where: { id: verificationToken.userId } }
    );

    // Mark token as used
    verificationToken.usedAt = new Date();
    await verificationToken.save();

    return true;
  }

  async resendVerificationEmail(email) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await models.User.findOne({ where: { email: normalizedEmail } });

    if (!user) {
      // Prevent email enumeration.
      return true;
    }

    if (user.emailVerified) {
      return true;
    }

    const verificationToken = generateRandomToken();
    const hashedToken = hashToken(verificationToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await models.EmailVerificationToken.create({
      userId: user.id,
      token: hashedToken,
      expiresAt
    });

    notificationOrchestrator.sendEmailVerificationEmail(user, verificationToken).catch((error) => {
      console.warn('verification resend email failed:', error.message);
    });

    return true;
  }

  /**
   * Request password reset
   */
  async forgotPassword(email) {
    const user = await models.User.findOne({ where: { email } });
    
    if (!user) {
      // Don't reveal if email exists
      return true;
    }

    // Generate reset token
    const resetToken = generateRandomToken();
    const hashedToken = hashToken(resetToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await models.PasswordResetToken.create({
      userId: user.id,
      token: hashedToken,
      expiresAt
    });

    // Send reset email (non-blocking).
    notificationOrchestrator.sendPasswordResetEmail(user, resetToken).catch((error) => {
      console.warn('password reset email failed:', error.message);
    });

    return { resetToken }; // Return for testing, remove in production
  }

  /**
   * Reset password
   */
  async resetPassword(token, newPassword) {
    const hashedToken = hashToken(token);

    // Atomically consume the reset token so concurrent requests cannot race it.
    const [consumed] = await models.PasswordResetToken.update(
      { usedAt: new Date() },
      {
        where: {
          token: hashedToken,
          usedAt: null,
          expiresAt: { [Op.gt]: new Date() }
        }
      }
    );

    if (!consumed) {
      throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    const resetToken = await models.PasswordResetToken.findOne({ where: { token: hashedToken } });

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // Update user password
    await models.User.update(
      { passwordHash: hashedPassword },
      { where: { id: resetToken.userId } }
    );

    // Revoke all refresh tokens for this user
    await models.RefreshToken.update(
      { revokedAt: new Date() },
      { where: { userId: resetToken.userId } }
    );

    return true;
  }

  /**
   * Ask for a sign-in link.
   *
   * Always succeeds from the caller's point of view, whatever the address was.
   * Answering "no such account" would turn this endpoint into a way to ask
   * whether somebody is a Pathment member, and that is not a question a
   * stranger gets to have answered.
   *
   * Outstanding links for the same person are spent first. Somebody who taps
   * the button three times because the first mail was slow should end up with
   * one working link, not three.
   */
  async requestSignInLink(email, { ip = null } = {}) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const user = await models.User.findOne({ where: { email: normalizedEmail } });

    // Every one of these is a silent no. A disabled account and an unverified
    // one are both real accounts, and saying so is the leak.
    if (!user || user.status !== 'active' || !user.emailVerified) {
      return true;
    }

    await models.SignInLinkToken.update(
      { usedAt: new Date() },
      { where: { userId: user.id, usedAt: null } }
    );

    const linkToken = generateRandomToken();
    await models.SignInLinkToken.create({
      userId: user.id,
      token: hashToken(linkToken),
      // Fifteen minutes. A reset link can afford an hour because it still makes
      // you choose a password; this one hands over a session outright.
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      requestedIp: ip
    });

    notificationOrchestrator.sendSignInLinkEmail(user, linkToken).catch((error) => {
      console.warn('sign in link email failed:', error.message);
    });

    return true;
  }

  /**
   * Spend a sign-in link and hand back a session.
   *
   * Two factor is deliberately NOT bypassed. Proving you can read an inbox is
   * one factor, and letting an emailed link skip the second would quietly make
   * two factor mean nothing for everybody who turned it on. So this returns the
   * same challenge a password login returns and the client answers it the same
   * way.
   */
  async consumeSignInLink(token, { client = 'web' } = {}) {
    const hashedToken = hashToken(String(token || ''));

    // Atomically mark spent before anything else so two concurrent requests
    // using the same sign-in link can never both mint a session.
    const [consumed] = await models.SignInLinkToken.update(
      { usedAt: new Date() },
      {
        where: {
          token: hashedToken,
          usedAt: null,
          expiresAt: { [Op.gt]: new Date() }
        }
      }
    );

    if (!consumed) {
      throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    const link = await models.SignInLinkToken.findOne({ where: { token: hashedToken } });

    const user = await models.User.findByPk(link.userId, {
      include: [
        { model: models.MentorProfile, as: 'mentorProfile' },
        { model: models.MenteeProfile, as: 'menteeProfile' },
        { model: models.AdminProfile, as: 'adminProfile' }
      ]
    });

    if (!user) {
      throw new ValidationError(AUTH_MESSAGES.INVALID_TOKEN);
    }

    // Checked when it is spent, not when it was sent. An account suspended in
    // between must not be let in by a link already in flight.
    if (user.status !== 'active') {
      throw new AuthenticationError(AUTH_MESSAGES.ACCOUNT_DISABLED);
    }

    if (user.twoFactorEnabled) {
      return this._twoFactorChallenge(user);
    }

    user.lastLoginAt = new Date();
    await user.save();

    const accessToken = generateAccessToken({ id: user.id, email: user.email, role: user.role });
    const { refreshToken } = await this._issueRefreshToken(user, { rememberMe: false, client });

    const userResponse = await this.getCurrentUser(user.id);

    return { user: userResponse, accessToken, refreshToken };
  }

  /**
   * Change password (when user is logged in)
   */
  async changePassword(userId, currentPassword, newPassword) {
    const user = await models.User.findByPk(userId);
    
    if (!user) {
      throw new NotFoundError(AUTH_MESSAGES.USER_NOT_FOUND);
    }

    // Verify current password
    const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isPasswordValid) {
      throw new AuthenticationError('Current password is incorrect');
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // Update password
    user.passwordHash = hashedPassword;
    await user.save();

    // Revoke all refresh tokens except current session (optional)
    // For simplicity, we revoke all
    await models.RefreshToken.update(
      { isRevoked: true, revokedAt: new Date() },
      { where: { userId: user.id } }
    );

    return true;
  }

  /**
   * Get current user
   */
  async getCurrentUser(userId) {
    const organizationId = require('../utils/auditContext').getRequestContext().organizationId;
    const membership = organizationId && await models.OrganizationMembership.findOne({
      where: { organizationId, userId, status: 'active' },
    });
    if (!organizationId || !membership) {
      // Global identity can accept an invitation without already being a member.
      // Do not join profiles, roles or other workspace records into this response.
      const account = await models.User.findByPk(userId, {
        attributes: { exclude: ['password', 'passwordHash'] }, skipOrganizationScope: true,
      });
      if (!account) throw new NotFoundError(AUTH_MESSAGES.USER_NOT_FOUND);
      return { ...account.toJSON(), capabilities: [], permissions: [], canAccessAdmin: false, workspaceAccess: false };
    }

    const user = await models.User.findByPk(userId, {
      attributes: { exclude: ['password', 'passwordHash'] },
      include: [
        { model: models.MentorProfile, as: 'mentorProfile' },
        { model: models.MenteeProfile, as: 'menteeProfile' },
        { model: models.AdminProfile, as: 'adminProfile' },
        {
          model: models.ClanMembership,
          as: 'clanMemberships',
          required: false,
          where: { status: 'active' },
          include: [{ model: models.Clan, as: 'clan', attributes: ['id', 'name', 'programId', 'status'] }]
        }
      ]
    });

    if (!user) {
      throw new NotFoundError(AUTH_MESSAGES.USER_NOT_FOUND);
    }

    // Capabilities + permissions are DERIVED from the user's live roles, never
    // the stored array, so the role switcher and UI gates reflect reality.
    const authzService = require('./authzService');
    const assignments = await authzService.getAssignments(user);
    const json = user.toJSON();
    json.capabilities = await authzService.getCapabilities(user, { assignments });
    json.permissions = await authzService.getPermissionUnion(user);
    json.canAccessAdmin = await authzService.hasAdminAccess(user, { assignments });
    json.canAccessPools = await authzService.hasPoolAccess(user, { assignments });
    return json;
  }

  /**
   * The second-step challenge a password login and a sign-in link both answer
   * with: a 5-minute temporary token the client trades, with a code, at
   * /auth/verify-2fa-login.
   *
   * An account whose 2FA an admin reset (`twoFactorMethod: 'email'`) gets its
   * code by email, sent now; the response says so (`twoFactorMethod`) so a
   * client can word the screen, but the screen and the call are the same ones
   * an authenticator-app code uses, so an app that does not know about email
   * codes still works.
   */
  async _twoFactorChallenge(user, { ip = null } = {}) {
    const temporaryToken = generateAccessToken(
      { id: user.id, email: user.email, role: user.role, temp: true },
      '5m'
    );
    const pending = { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role, capabilities: [] };

    const twoFactorReset = require('./twoFactorResetService');
    if (twoFactorReset.usesEmailCodes(user)) {
      // A failed send must not hide the challenge: they can ask for another.
      await twoFactorReset.sendCode(user, { ip }).catch((error) => {
        console.warn('2FA email code failed:', error.message);
      });
      return { requiresTwoFactor: true, temporaryToken, user: pending, twoFactorMethod: 'email' };
    }
    return { requiresTwoFactor: true, temporaryToken, user: pending, twoFactorMethod: 'app' };
  }

  /** Email another sign-in code to an account mid-challenge (email-code accounts only). */
  async resendTwoFactorEmailCode(userId, { ip = null } = {}) {
    const user = await models.User.findByPk(userId);
    const twoFactorReset = require('./twoFactorResetService');
    if (!user || !twoFactorReset.usesEmailCodes(user)) {
      throw new ValidationError('This account uses an authenticator app, not email codes');
    }
    const result = await twoFactorReset.sendCode(user, { ip });
    return { sent: result.sent, throttled: Boolean(result.throttled) };
  }

  /**
   * Verify 2FA code during login
   */
  async verify2FADuringLogin(userId, code, rememberMe = false, client = 'web') {
    const securityService = require('./securityService');
    const twoFactorReset = require('./twoFactorResetService');

    // An account reset to email codes answers with the emailed code; every
    // other account with its app code (TOTP) or a backup code.
    const account = await models.User.findByPk(userId, { attributes: ['id', 'twoFactorEnabled', 'twoFactorMethod'] });
    const result = twoFactorReset.usesEmailCodes(account)
      ? await twoFactorReset.verifyCode(userId, code)
      : await securityService.verify2FAToken(userId, code);
    
    // Get user
    const user = await models.User.findByPk(userId, {
      include: [
        { model: models.MentorProfile, as: 'mentorProfile' },
        { model: models.MenteeProfile, as: 'menteeProfile' },
        { model: models.AdminProfile, as: 'adminProfile' }
      ]
    });

    // Update last login
    user.lastLoginAt = new Date();
    await user.save();

    // Generate full tokens
    const accessToken = generateAccessToken({ 
      id: user.id, 
      email: user.email, 
      role: user.role 
    });
    const { refreshToken } = await this._issueRefreshToken(user, { rememberMe, client });

    // Remove password from response
    const userResponse = await this.getCurrentUser(user.id);

    return {
      user: userResponse,
      accessToken,
      refreshToken,
      twoFactorType: result.type,
      // Signed in with an emailed code: their app was reset and is not set up
      // again yet, so the client can point them at Security settings.
      setUpTwoFactorApp: result.type === 'email'
    };
  }
}

module.exports = new AuthService();
