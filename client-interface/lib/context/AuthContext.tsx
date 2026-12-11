'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { User, AuthResponse, LoginCredentials, RegisterData, TwoFactorLoginResponse, UserRole, Capability } from '../types';
import { isAxiosError } from 'axios';
import { activeWorkspaceSlug } from '../services/workspace-scope';
import { apiClient } from '../services/api-client';
import { apiConfig } from '../config/api';
import { tokenStore } from '../services/token-store';
import { SessionExpiredError, startAuthSession, resetAuthSession, restoreAccessToken } from '../services/auth-session';

const PORTAL_ROLES: UserRole[] = ['admin', 'mentor', 'mentee'];

/** An explicit empty capability list grants no role views. */
function getCapabilities(user: User | null): Capability[] {
  if (!user) return [];
  return user.capabilities ?? [user.role];
}

/**
 * Only the capabilities that are a portal of their own.
 *
 * `candidate` is not: a selection-pool candidate works in the learner
 * workspace, with their round in the scope picker. Keeping it out of
 * `availableRoles` is what stops it appearing in the role switcher as a
 * fourth portal that does not exist.
 */
function getPortalRoles(user: User | null): UserRole[] {
  return getCapabilities(user).filter((c): c is UserRole => PORTAL_ROLES.includes(c as UserRole));
}

interface RegistrationResult {
  clanJoin?: { joinPath?: string };
  organization?: { name: string; slug: string };
  requiresEmailVerification?: boolean;
  [key: string]: unknown;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  requiresTwoFactor: boolean;
  temporaryToken: string | null;
  /** How the pending 2FA step is answered: an app code, or a code we emailed (after an admin reset). */
  twoFactorMethod: 'app' | 'email';
  /** Email another code (email-code accounts only). */
  resendTwoFactorCode: () => Promise<{ sent: boolean; throttled: boolean }>;
  /** The role view the user is currently in (one of their capabilities). */
  activeRole: UserRole | null;
  /** All role views the user may switch into. */
  availableRoles: UserRole[];
  /** Switch the active role view (no-op if not one of the user's capabilities). */
  setActiveRole: (role: UserRole) => void;
  login: (credentials: LoginCredentials, rememberMe?: boolean) => Promise<{ requiresTwoFactor: boolean; user?: User }>;
  /** Spend a one-time sign-in link from an email. Same outcome as a password. */
  signInWithLink: (token: string, rememberMe?: boolean) => Promise<{ requiresTwoFactor: boolean; user?: User }>;
  verify2FA: (code: string, rememberMe?: boolean) => Promise<User>;
  register: (data: RegisterData) => Promise<RegistrationResult>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateUser: (updates: Partial<User>) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const getHttpStatus = (error: unknown): number | undefined => {
  return (error as { response?: { status?: number } })?.response?.status;
};

/**
 * Drop everything cached for the account that was signed in.
 *
 * The clan choice is deliberately NOT dropped. It is stored per account
 * (`lib/services/clan-choice`), so it cannot leak to whoever signs in next —
 * and deleting it here was the reason a mentor's or mentee's selected clan
 * never survived coming back.
 */
function clearUserScopedClientState(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.clear();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [temporaryToken, setTemporaryToken] = useState<string | null>(null);
  const [pendingRemember, setPendingRemember] = useState(true);
  const [twoFactorMethod, setTwoFactorMethod] = useState<'app' | 'email'>('app');
  const [activeRole, setActiveRoleState] = useState<UserRole | null>(null);

  const authCheckVersion = useRef(0);

  // Renew the access token in the background — shortly before it expires, and
  // whenever the tab wakes or the network returns. Without this the ONLY way we
  // discover an expired token is by failing a request, which is exactly when the
  // user is mid-task (e.g. in a live review call).
  useEffect(() => startAuthSession(), []);

  // Keep activeRole valid as the user changes: prefer a persisted choice if it
  // is still one of the user's capabilities, otherwise fall back to the
  // primary role. Single-role users always resolve to their one role.
  useEffect(() => {
    if (!user) {
      setActiveRoleState(null);
      return;
    }
    const caps = getPortalRoles(user);
    const stored = (typeof window !== 'undefined'
      ? (localStorage.getItem('activeRole') as UserRole | null)
      : null);
    // A pool candidate with no portal role still lands in the learner
    // workspace (see `workspaceLandingPath`), so 'mentee' is the view there.
    const fallback = caps.length ? null : (getCapabilities(user).includes('candidate') ? 'mentee' as UserRole : null);
    const next = stored && caps.includes(stored)
      ? stored
      : (caps.includes(user.role) ? user.role : (caps[0] ?? fallback));
    setActiveRoleState(next);
    if (typeof window !== 'undefined') {
      if (next) localStorage.setItem('activeRole', next);
      else localStorage.removeItem('activeRole');
    }
  }, [user]);

  const setActiveRole = (role: UserRole) => {
    if (!getCapabilities(user).includes(role)) return;
    setActiveRoleState(role);
    if (typeof window !== 'undefined') {
      localStorage.setItem('activeRole', role);
    }
  };

  const checkAuth = useCallback(async () => {
    setIsLoading(true);
    const version = ++authCheckVersion.current;
    const workspace = activeWorkspaceSlug();
    const isCurrent = () => version === authCheckVersion.current && workspace === activeWorkspaceSlug();
    try {
      const token = await restoreAccessToken();
      const cachedUser = tokenStore.getUser<User>();
      const cachedWorkspace = tokenStore.getCachedUserWorkspace();
      if (!token) {
        if (cachedUser) tokenStore.clearSession();
        setUser(null);
        setActiveRoleState(null);
        return;
      }

      setUser(null);
      setActiveRoleState(null);
      try {
        const response = await apiClient.get<{ data?: { user?: User } }>(apiConfig.endpoints.me);
        if (!isCurrent() || !tokenStore.getToken()) return;
        const userData = response.data?.user;
        if (userData) {
          tokenStore.setUser(userData);
          setUser(userData);
        } else {
          tokenStore.invalidateCachedUserWorkspace();
        }
      } catch (error) {
        if (!isCurrent()) return;
        const status = getHttpStatus(error);
        const transient = status === 408 || status === 429 ||
          (status !== undefined && status >= 500 && status <= 599) ||
          (status === undefined && isAxiosError(error) && !!error.request && error.code !== 'ERR_CANCELED');
        if (transient && workspace !== null && cachedWorkspace === workspace &&
            tokenStore.getCachedUserWorkspace() === workspace && tokenStore.getToken() && cachedUser) {
          setUser(cachedUser);
        } else {
          setUser(null);
          setActiveRoleState(null);
          // Denial in one workspace does not revoke the global identity. Keep
          // tokens and the raw identity for handoff, but invalidate capabilities.
          if (!transient && cachedWorkspace === workspace) tokenStore.invalidateCachedUserWorkspace();
          if (status === 401) tokenStore.clearSession();
        }
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Auth check failed:', error);
      setUser(null);
      setActiveRoleState(null);
      if (error instanceof SessionExpiredError || getHttpStatus(error) === 401) tokenStore.clearSession();
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkAuth();
    return () => { authCheckVersion.current += 1; };
  }, [checkAuth]);

  const login = async (credentials: LoginCredentials, rememberMe = true) => {
    try {
      const response = await apiClient.post<{ data: AuthResponse & Partial<TwoFactorLoginResponse> }>(
        apiConfig.endpoints.login,
        { ...credentials, rememberMe }
      );

      // apiClient.post returns response.data directly
      // Response structure: { success: true, message: "...", data: { user, tokens } }
      const responseData = response.data;

      // Check if 2FA is required
      if (responseData?.requiresTwoFactor) {
        setRequiresTwoFactor(true);
        setTemporaryToken(responseData?.temporaryToken ?? null);
        setTwoFactorMethod(responseData?.twoFactorMethod === 'email' ? 'email' : 'app');
        setUser(responseData?.user);
        setPendingRemember(rememberMe); // carry the choice into the 2FA step
        console.log('2FA required, temporary token set');
        return { requiresTwoFactor: true };
      }

      // Normal login flow (no 2FA)
      const user = responseData?.user;
      const accessToken = responseData?.tokens?.accessToken;
      const refreshToken = responseData?.tokens?.refreshToken;

      if (!user || !accessToken || !refreshToken) {
        throw new Error('Invalid login response structure');
      }

      tokenStore.setSession({ token: accessToken, refreshToken, user }, rememberMe);
      resetAuthSession(); // fresh session: re-arm proactive renewal, clear any prior expiry latch
      clearUserScopedClientState(queryClient);
      setUser(user);
      setRequiresTwoFactor(false);
      setTemporaryToken(null);
      return { requiresTwoFactor: false, user };
    } catch (error) {
      const status = getHttpStatus(error);
      // Invalid credentials are expected user input errors; keep console clean.
      if (status !== 400 && status !== 401) {
        console.error('Login error:', error);
      }
      throw error;
    }
  };

  /**
   * Signing in by link.
   *
   * The server has issued these for a long time and nothing in the browser
   * ever spent one, so the link in the email landed on this page and the
   * person was asked for the password they had just avoided typing.
   *
   * It ends exactly where `login` ends, two factor included: the link proves
   * the address, a second factor is a separate question, and an account that
   * has one still has to answer it.
   */
  const signInWithLink = async (token: string, rememberMe = true) => {
    const response = await apiClient.post<{ data: AuthResponse & Partial<TwoFactorLoginResponse> }>(
      apiConfig.endpoints.verifySignInLink,
      { token, client: 'web' }
    );

    const responseData = response.data;

    if (responseData?.requiresTwoFactor) {
      setRequiresTwoFactor(true);
      setTemporaryToken(responseData?.temporaryToken ?? null);
      setTwoFactorMethod(responseData?.twoFactorMethod === 'email' ? 'email' : 'app');
      setUser(responseData?.user);
      setPendingRemember(rememberMe);
      return { requiresTwoFactor: true };
    }

    const linkedUser = responseData?.user;
    const accessToken = responseData?.tokens?.accessToken;
    const refreshToken = responseData?.tokens?.refreshToken;

    if (!linkedUser || !accessToken || !refreshToken) {
      throw new Error('Invalid sign-in link response structure');
    }

    tokenStore.setSession({ token: accessToken, refreshToken, user: linkedUser }, rememberMe);
    resetAuthSession();
    clearUserScopedClientState(queryClient);
    setUser(linkedUser);
    setRequiresTwoFactor(false);
    setTemporaryToken(null);
    return { requiresTwoFactor: false, user: linkedUser };
  };

  const verify2FA = async (code: string, rememberMe = pendingRemember) => {
    if (!temporaryToken) {
      throw new Error('No temporary token available. Please login first.');
    }

    try {
      const response = await apiClient.post<{ data: AuthResponse }>(
        apiConfig.endpoints.verify2FALogin,
        { code, rememberMe },
        {
          headers: {
            Authorization: `Bearer ${temporaryToken}`,
          },
        }
      );

      // apiClient.post returns response.data directly
      const responseData = response.data;
      const currentUser = responseData?.user;
      const accessToken = responseData?.tokens?.accessToken;
      const refreshToken = responseData?.tokens?.refreshToken;

      if (!currentUser || !accessToken || !refreshToken) {
        throw new Error('Invalid 2FA verification response');
      }

      tokenStore.setSession({ token: accessToken, refreshToken, user: currentUser }, rememberMe);
      resetAuthSession();
      clearUserScopedClientState(queryClient);
      setUser(currentUser);

      // Clear 2FA state
      setRequiresTwoFactor(false);
      setTemporaryToken(null);
      return currentUser;
    } catch (error) {
      const status = getHttpStatus(error);
      if (status !== 400 && status !== 401) {
        console.error('2FA verification error:', error);
      }
      throw error;
    }
  };

  const resendTwoFactorCode = async () => {
    if (!temporaryToken) throw new Error('No temporary token available. Please login first.');
    const response = await apiClient.post<{ data: { sent: boolean; throttled: boolean } }>(
      apiConfig.endpoints.resend2FAEmailCode,
      {},
      { headers: { Authorization: `Bearer ${temporaryToken}` } }
    );
    return { sent: !!response.data?.sent, throttled: !!response.data?.throttled };
  };

  const register = async (data: RegisterData) => {
    try {
      const response = await apiClient.post<RegistrationResult & { data?: RegistrationResult }>(apiConfig.endpoints.register, data);
      return response?.data || response;
    } catch (error) {
      throw error;
    }
  };

  const logout = async () => {
    try {
      const refreshToken = tokenStore.getRefreshToken();
      if (refreshToken) {
        await apiClient.post(apiConfig.endpoints.logout, { refreshToken });
      }
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      tokenStore.clearSession();
      if (typeof window !== 'undefined') localStorage.removeItem('activeRole');
      clearUserScopedClientState(queryClient);
      setUser(null);
    }
  };

  const refreshUser = async () => {
    await checkAuth();
  };

  const updateUser = (updates: Partial<User>) => {
    if (user) {
      const updatedUser = { ...user, ...updates };
      setUser(updatedUser);
      tokenStore.setUser(updatedUser);
    }
  };

  const value = {
    user,
    isLoading,
    isAuthenticated: !!user && !requiresTwoFactor,
    requiresTwoFactor,
    temporaryToken,
    twoFactorMethod,
    resendTwoFactorCode,
    activeRole: activeRole && getCapabilities(user).includes(activeRole) ? activeRole : null,
    availableRoles: getPortalRoles(user),
    setActiveRole,
    login,
    signInWithLink,
    verify2FA,
    register,
    logout,
    refreshUser,
    updateUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
