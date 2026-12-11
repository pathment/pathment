const authService = require('../services/authService');
const securityService = require('../services/securityService');
const { successResponse } = require('../utils/responses');
const { AUTH_MESSAGES } = require('../utils/responses/messages');
const { AuthenticationError } = require('../utils/errors/errorTypes');
const { catchAsync } = require('../middlewares/errorHandler');

class AuthController {
  createDomainHandoff = catchAsync(async (req, res) => {
    require('../utils/domainHandoff').assertHandoffOrigin(req);
    res.set('Cache-Control', 'no-store');
    const result = await authService.createDomainHandoff(req.user, req.organization, req.body);
    res.status(201).json(successResponse('Secure workspace handoff created', result, 201));
  });

  consumeDomainHandoff = catchAsync(async (req, res) => {
    require('../utils/domainHandoff').assertHandoffOrigin(req, true);
    res.set('Cache-Control', 'no-store');
    const result = await authService.consumeDomainHandoff(req.body.token, req.body.workspace, req.organization, req.body.codeVerifier);
    res.status(200).json(successResponse('Workspace session transferred', {
      user: result.user,
      rememberSession: result.rememberSession,
      tokens: { accessToken: result.accessToken, refreshToken: result.refreshToken },
    }));
  });

  /**
   * Register a new user
   * POST /api/auth/register
   */
  register = catchAsync(async (req, res) => {
    const result = await authService.register(req.body);

    res.status(201).json(
      successResponse(
        AUTH_MESSAGES.REGISTER_SUCCESS,
        {
          user: result.user,
          ...(result.clanJoin ? { clanJoin: result.clanJoin } : {}),
          ...(result.organization ? { organization: result.organization } : {}),
          ...(result.requiresEmailVerification ? { requiresEmailVerification: true } : {})
        },
        201
      )
    );
  });

  /**
   * Validate registration invite token
   * GET /api/auth/invites/:token
   */
  validateInvite = catchAsync(async (req, res) => {
    const { token } = req.params;
    const invite = await authService.getRegistrationInviteDetails(token);

    res.status(200).json(
      successResponse('Invite is valid', { invite })
    );
  });

  /**
   * Accept a clan invite onto an existing account.
   * POST /api/auth/invites/:token/accept
   */
  acceptInvite = catchAsync(async (req, res) => {
    const result = await authService.acceptRegistrationInvite(req.user, req.params.token);
    res.status(200).json(successResponse('Invitation accepted', result));
  });

  /**
   * Validate a public clan join slug for registration
   * GET /api/auth/clan-join/:token
   */
  validateClanJoin = catchAsync(async (req, res) => {
    const details = await authService.getClanJoinRegistrationDetails(req.params.token);
    res.status(200).json(successResponse('Clan join link is valid', { clanJoin: details }));
  });

  /**
   * Login user
   * POST /api/auth/login
   */
  login = catchAsync(async (req, res) => {
    const { email, password, rememberMe, client } = req.body;
    const result = await authService.login(email, password, rememberMe === true, client);

    // Check if 2FA is required
    if (result.requiresTwoFactor) {
      res.status(200).json(
        successResponse(
          AUTH_MESSAGES.LOGIN_SUCCESS,
          {
            requiresTwoFactor: true,
            temporaryToken: result.temporaryToken,
            twoFactorMethod: result.twoFactorMethod || 'app',
            user: result.user
          }
        )
      );
    } else {
      // Normal login flow
      res.status(200).json(
        successResponse(
          AUTH_MESSAGES.LOGIN_SUCCESS,
          {
            user: result.user,
            tokens: {
              accessToken: result.accessToken,
              refreshToken: result.refreshToken
            }
          }
        )
      );
    }
  });

  /**
   * Ask for a sign-in link
   * POST /api/auth/sign-in-link
   */
  requestSignInLink = catchAsync(async (req, res) => {
    await authService.requestSignInLink(req.body.email, { ip: req.ip });

    // Always the same answer. Whether the address has an account behind it is
    // not something an unauthenticated caller gets to learn from a status code.
    res.status(200).json(
      successResponse('If that address has a Pathment account, a sign-in link is on its way.')
    );
  });

  /**
   * Spend a sign-in link
   * POST /api/auth/sign-in-link/verify
   */
  verifySignInLink = catchAsync(async (req, res) => {
    const result = await authService.consumeSignInLink(req.body.token, { client: req.body.client });

    if (result.requiresTwoFactor) {
      res.status(200).json(
        successResponse(AUTH_MESSAGES.LOGIN_SUCCESS, {
          requiresTwoFactor: true,
          temporaryToken: result.temporaryToken,
          twoFactorMethod: result.twoFactorMethod || 'app',
          user: result.user
        })
      );
      return;
    }

    res.status(200).json(
      successResponse(AUTH_MESSAGES.LOGIN_SUCCESS, {
        user: result.user,
        tokens: {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken
        }
      })
    );
  });

  /**
   * Refresh access token
   * POST /api/auth/refresh
   */
  refreshToken = catchAsync(async (req, res) => {
    const { refreshToken } = req.body;
    const result = await authService.refreshAccessToken(refreshToken);

    res.status(200).json(
      successResponse(
        AUTH_MESSAGES.TOKEN_REFRESH_SUCCESS,
        {
          accessToken: result.accessToken,
          // Refresh tokens rotate: the presented one is now spent. A client that
          // ignores this field keeps replaying a dead token and will be signed
          // out at the next refresh, so store it.
          refreshToken: result.refreshToken,
          refreshTokenExpiresAt: result.expiresAt
        }
      )
    );
  });

  /**
   * Logout user
   * POST /api/auth/logout
   */
  logout = catchAsync(async (req, res) => {
    const { refreshToken } = req.body;
    await authService.logout(refreshToken);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.LOGOUT_SUCCESS)
    );
  });

  /**
   * Sign out on every device
   * POST /api/auth/logout-all
   */
  logoutAll = catchAsync(async (req, res) => {
    const result = await authService.logoutAll(req.user.id);

    res.status(200).json(
      successResponse('Signed out on all devices', result)
    );
  });

  /**
   * Verify email
   * POST /api/auth/verify-email
   */
  verifyEmail = catchAsync(async (req, res) => {
    const { token } = req.body;
    await authService.verifyEmail(token);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.EMAIL_VERIFIED)
    );
  });

  /**
   * Request password reset
   * POST /api/auth/forgot-password
   */
  forgotPassword = catchAsync(async (req, res) => {
    const { email } = req.body;
    await authService.forgotPassword(email);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.PASSWORD_RESET_SENT)
    );
  });

  /**
   * Resend email verification
   * POST /api/auth/resend-verification
   */
  resendVerification = catchAsync(async (req, res) => {
    const { email } = req.body;
    await authService.resendVerificationEmail(email);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.EMAIL_VERIFICATION_SENT)
    );
  });

  /**
   * Reset password
   * POST /api/auth/reset-password
   */
  resetPassword = catchAsync(async (req, res) => {
    const { token, password } = req.body;
    await authService.resetPassword(token, password);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.PASSWORD_RESET_SUCCESS)
    );
  });

  /**
   * Change password (authenticated user)
   * POST /api/auth/change-password
   */
  changePassword = catchAsync(async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    await authService.changePassword(req.user.id, currentPassword, newPassword);

    res.status(200).json(
      successResponse(AUTH_MESSAGES.PASSWORD_CHANGE_SUCCESS)
    );
  });

  /**
   * Get current user
   * GET /api/auth/me
   */
  getCurrentUser = catchAsync(async (req, res) => {
    const user = await authService.getCurrentUser(req.user.id);

    res.status(200).json(
      successResponse(
        'User retrieved successfully',
        { user }
      )
    );
  });

  /**
   * Get active sessions
   * GET /api/auth/sessions
   */
  getActiveSessions = catchAsync(async (req, res) => {
    const sessions = await securityService.getActiveSessions(req.user.id);

    res.status(200).json(
      successResponse('Active sessions retrieved successfully', sessions)
    );
  });

  /**
   * Revoke a session
   * DELETE /api/auth/sessions/:sessionId
   */
  revokeSession = catchAsync(async (req, res) => {
    const { sessionId } = req.params;
    await securityService.revokeSession(req.user.id, sessionId);

    res.status(200).json(
      successResponse('Session revoked successfully')
    );
  });

  /**
   * Revoke all other sessions
   * POST /api/auth/sessions/revoke-all-others
   */
  revokeAllOtherSessions = catchAsync(async (req, res) => {
    const sessionId = req.sessionId; // Extracted from token middleware
    await securityService.revokeAllOtherSessions(req.user.id, sessionId);

    res.status(200).json(
      successResponse('All other sessions revoked successfully')
    );
  });

  /**
   * Get audit logs
   * GET /api/auth/audit-logs
   */
  getAuditLogs = catchAsync(async (req, res) => {
    const { limit = 50, offset = 0, search = '', includeNoise, onlyFailed, days } = req.query;
    // A window in whole days, which is how the question is actually asked
    // ("anything odd yesterday?"). Anything else means no window at all.
    const windowDays = [1, 7, 30, 90].includes(Number(days)) ? Number(days) : null;
    const result = await securityService.getAuditLogs(req.user.id, {
      limit: Math.min(200, Math.max(1, parseInt(limit, 10) || 50)),
      offset: Math.max(0, parseInt(offset, 10) || 0),
      search: String(search || '').slice(0, 120),
      includeNoise: ['1', 'true'].includes(String(includeNoise || '').toLowerCase()),
      onlyFailed: ['1', 'true'].includes(String(onlyFailed || '').toLowerCase()),
      since: windowDays ? new Date(Date.now() - windowDays * 86400000) : null,
    });

    res.status(200).json(
      successResponse('Audit logs retrieved successfully', result)
    );
  });

  /**
   * Setup 2FA
   * POST /api/auth/2fa/setup
   */
  setup2FA = catchAsync(async (req, res) => {
    const result = await securityService.setup2FA(req.user.id);

    res.status(200).json(
      successResponse('2FA setup initiated. Scan the QR code or enter the secret key.', result)
    );
  });

  /**
   * Verify and enable 2FA
   * POST /api/auth/2fa/verify
   */
  verify2FA = catchAsync(async (req, res) => {
    const { token } = req.body;
    const result = await securityService.verify2FA(req.user.id, token);

    res.status(200).json(
      successResponse('2FA verified and enabled successfully', result)
    );
  });

  /**
   * Disable 2FA
   * POST /api/auth/2fa/disable
   */
  disable2FA = catchAsync(async (req, res) => {
    const result = await securityService.disable2FA(req.user.id);

    res.status(200).json(
      successResponse(result.message)
    );
  });

  /**
   * Get 2FA status
   * GET /api/auth/2fa/status
   */
  get2FAStatus = catchAsync(async (req, res) => {
    const result = await securityService.get2FAStatus(req.user.id);

    res.status(200).json(
      successResponse('2FA status retrieved successfully', result)
    );
  });

  /**
   * Verify 2FA code during login
   * POST /api/auth/verify-2fa-login
   */
  verify2FALogin = catchAsync(async (req, res) => {
    const code = req.body.code || req.body.token;
    
    // Extract user ID from temporary token (done by middleware)
    const userId = req.user?.id;
    if (!userId) {
      throw new AuthenticationError('Invalid temporary token');
    }

    const result = await authService.verify2FADuringLogin(
      userId,
      code,
      req.body.rememberMe === true,
      req.body.client
    );

    res.status(200).json(
      successResponse('2FA verified successfully', {
        user: result.user,
        setUpTwoFactorApp: Boolean(result.setUpTwoFactorApp),
        tokens: {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken
        }
      })
    );
  });

  /**
   * Email another sign-in code (accounts whose 2FA an admin reset).
   * POST /api/auth/2fa/email-code/resend  (temporary token)
   */
  resendTwoFactorEmailCode = catchAsync(async (req, res) => {
    const userId = req.user?.id;
    if (!userId) throw new AuthenticationError('Invalid temporary token');
    const result = await authService.resendTwoFactorEmailCode(userId, { ip: req.ip });
    res.status(200).json(successResponse(result.sent ? 'A new code is on its way' : 'Please use the code we already sent', result));
  });

  /**
   * Regenerate backup codes
   * POST /api/auth/2fa/regenerate-backup-codes
   */
  regenerateBackupCodes = catchAsync(async (req, res) => {
    const result = await securityService.regenerateBackupCodes(req.user.id);

    res.status(200).json(
      successResponse('Backup codes regenerated successfully', result)
    );
  });
}

module.exports = new AuthController();
