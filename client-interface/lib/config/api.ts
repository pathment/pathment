export const apiConfig = {
  baseUrl: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api',
  timeout: 30000,
  endpoints: {
    // Auth
    login: '/auth/login',
    register: '/auth/register',
    verifyEmail: '/auth/verify-email',
    resendVerification: '/auth/resend-verification',
    forgotPassword: '/auth/forgot-password',
    resetPassword: '/auth/reset-password',
    refreshToken: '/auth/refresh',
    logout: '/auth/logout',
    me: '/auth/me',
    verify2FALogin: '/auth/verify-2fa-login',
    resend2FAEmailCode: '/auth/2fa/email-code/resend',
    /** Ask for a one-time sign-in link, and spend the one in an email. */
    signInLink: '/auth/sign-in-link',
    verifySignInLink: '/auth/sign-in-link/verify',
    validateInvite: (token: string) => `/auth/invites/${encodeURIComponent(token)}`,
    acceptInvite: (token: string) => `/auth/invites/${encodeURIComponent(token)}/accept`,
    validateClanJoin: (token: string) => `/auth/clan-join/${encodeURIComponent(token)}`,
    
    // Profile
    profile: '/profile',
    
    // Programs
    programs: '/programs',
    programById: (id: string) => `/programs/${id}`,
    publishProgram: (id: string) => `/programs/${id}/publish`,
    
    // Roadmap
    generateRoadmap: '/roadmap/generate',
    roadmapById: (id: string) => `/roadmap/${id}`,
    updateRoadmap: (id: string) => `/roadmap/${id}`,
    
    // Enrollment
    enrollments: '/enrollments',
    enrollmentById: (id: string) => `/enrollments/${id}`,
    enrollmentStatus: (id: string) => `/enrollments/${id}/status`,
    
    // Matching
    matches: '/matches',
    matchById: (id: string) => `/matches/${id}`,
    matchStatus: (id: string) => `/matches/${id}/status`,
    matchSuggestions: (enrollmentId: string) => `/matches/suggestions/${enrollmentId}`,

    // Mentors
    mentors: '/mentors',
    mentorById: (id: string) => `/mentors/${id}`,

    // Mentees
    mentees: '/mentees',
    menteeById: (id: string) => `/mentees/${id}`,

    // Admin invites
    adminInvites: '/admin/invites',
    bulkAdminInvites: '/admin/invites/bulk',
    revokeAdminInvite: (id: string) => `/admin/invites/${id}/revoke`,
    resendAdminInvite: (id: string) => `/admin/invites/${id}/resend`,
  },
};
