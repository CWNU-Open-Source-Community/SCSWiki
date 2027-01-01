import type { z } from 'zod';
import type {
  authProvidersResponseSchema,
  createGitClaimResponseSchema,
  emailLoginResponseSchema,
  emailRequestResponseSchema,
  gitAuthorsResponseSchema,
  gitClaimsResponseSchema,
  identitiesResponseSchema,
  Identity,
  mergeResponseSchema,
  oauthStartResponseSchema,
  revokeSessionsResponseSchema,
  SessionResponse,
  sessionsResponseSchema,
  SessionUser,
  setPasswordResponseSchema,
  stepUpResponseSchema,
} from '@scswiki/shared/contracts/auth';

export const mockStudentUser: SessionUser = {
  id: '0b8f3f5e-6a53-4c0f-9d0b-0d7c0a7b9a11',
  handle: 'linzhixing',
  displayName: '林知行',
  avatarUrl: null,
  role: 'student',
  isReviewOnly: false,
  qqGroupNotifyEnabled: true,
  hasPassword: false,
  totalPoints: 185,
  gitAttribution: 'github',
  badges: ['legacy_contributor'],
};

export const mockReviewerUser: SessionUser = {
  id: '1c9a4e6f-7b64-4d1a-8e1c-1e8d1b8ca222',
  handle: 'zhoumingyuan',
  displayName: '周明远',
  avatarUrl: null,
  role: 'reviewer',
  isReviewOnly: false,
  qqGroupNotifyEnabled: true,
  hasPassword: true,
  totalPoints: 365,
  gitAttribution: 'github',
  badges: ['legacy_contributor'],
};

export const mockAdminUser: SessionUser = {
  id: '2da15f70-8c75-4e2b-9f2d-2f9e2c9db333',
  handle: 'scswiki-admin',
  displayName: 'SCSWiki 审核总管',
  avatarUrl: null,
  role: 'admin',
  isReviewOnly: true,
  qqGroupNotifyEnabled: false,
  hasPassword: true,
  totalPoints: 0,
  gitAttribution: 'alias',
  badges: [],
};

export const mockStudentSession: Extract<SessionResponse, { authenticated: true }> = {
  authenticated: true,
  csrfToken: 'mock-csrf-student-4Zk0c2u8mPq7',
  user: mockStudentUser,
  session: {
    id: '5d0c8a12-4e3f-4a2b-8c9d-1a2b3c4d5e01',
    authMethod: 'email_otp',
    authenticatedAt: '2026-10-18T06:00:00.000Z',
    expiresAt: '2026-11-17T06:00:00.000Z',
  },
};

export const mockReviewerSession: Extract<SessionResponse, { authenticated: true }> = {
  authenticated: true,
  csrfToken: 'mock-csrf-reviewer-9Xp3v7n1kLr4',
  user: mockReviewerUser,
  session: {
    id: '5d0c8a12-4e3f-4a2b-8c9d-1a2b3c4d5e02',
    authMethod: 'github',
    authenticatedAt: '2026-10-18T05:30:00.000Z',
    expiresAt: '2026-11-17T05:30:00.000Z',
  },
};

export const mockAdminSession: Extract<SessionResponse, { authenticated: true }> = {
  authenticated: true,
  csrfToken: 'mock-csrf-admin-7Qm2w5b8tHy6',
  user: mockAdminUser,
  session: {
    id: '5d0c8a12-4e3f-4a2b-8c9d-1a2b3c4d5e03',
    authMethod: 'password',
    authenticatedAt: '2026-10-18T05:00:00.000Z',
    expiresAt: '2026-11-17T05:00:00.000Z',
  },
};

export const mockAnonymousSession: Extract<SessionResponse, { authenticated: false }> = {
  authenticated: false,
  csrfToken: null,
  user: null,
  session: null,
};

export const mockAuthProviders: z.infer<typeof authProvidersResponseSchema> = {
  items: [
    { id: 'email', label: '邮箱验证码', available: true },
    { id: 'github', label: 'GitHub', available: true },
    { id: 'google', label: 'Google', available: true },
  ],
};

export const mockEmailRequestResponse: z.infer<typeof emailRequestResponseSchema> = {
  challengeId: '7a5d0f43-2f0e-4c4e-8b8b-6f3f0c1b2a90',
  expiresInSeconds: 600,
  resendAfterSeconds: 60,
};

export const mockEmailLoginResponse: z.infer<typeof emailLoginResponseSchema> = {
  ...mockStudentSession,
  isNewUser: false,
  linkedProvider: 'github',
};

export const mockStepUpResponse: z.infer<typeof stepUpResponseSchema> = {
  authenticatedAt: '2026-10-18T06:30:00.000Z',
};

export const mockIdentitiesList: Identity[] = [
  {
    id: 'c0a80101-1111-4222-8333-444455556601',
    provider: 'email',
    label: 'lin***@stu.cwnu.edu.cn',
    linkedAt: '2026-09-01T03:00:00.000Z',
    lastUsedAt: '2026-10-18T06:00:00.000Z',
    canUnlink: true,
  },
  {
    id: 'd1b90202-1111-4222-9333-444455556602',
    provider: 'github',
    label: 'linzhixing-cwnu',
    linkedAt: '2026-09-05T08:20:00.000Z',
    lastUsedAt: '2026-10-16T11:15:00.000Z',
    canUnlink: true,
  },
];

export const mockAdminIdentitiesList: Identity[] = [
  {
    id: 'e2ca0303-1111-4222-9333-444455556603',
    provider: 'email',
    label: 'adm***@scswiki.com',
    linkedAt: '2026-10-01T00:00:00.000Z',
    lastUsedAt: '2026-12-27T08:00:00.000Z',
    canUnlink: false,
  },
];

export const mockIdentitiesResponse: z.infer<typeof identitiesResponseSchema> = {
  items: mockIdentitiesList,
  nextCursor: null,
};

export const mockOauthStartResponse: z.infer<typeof oauthStartResponseSchema> = {
  authorizeUrl: 'https://scswiki.com/account/return?status=ok&linked=1&returnTo=%2Faccount%2F',
};

export const mockMergeResponse: z.infer<typeof mergeResponseSchema> = {
  survivorUserId: mockStudentUser.id,
  mergedUserId: '9c2e41b0-3d12-4a8e-9b11-6a5b4c3d2e10',
  moved: {
    identities: 1,
    submissions: 2,
    qqBindings: 1,
    gitClaims: 1,
  },
  totalPoints: 225,
};

export const mockSessionsResponse: z.infer<typeof sessionsResponseSchema> = {
  items: [
    {
      id: '5d0c8a12-4e3f-4a2b-8c9d-1a2b3c4d5e01',
      current: true,
      authMethod: 'email_otp',
      device: 'Chrome · macOS',
      createdAt: '2026-10-18T06:00:00.000Z',
      lastSeenAt: '2026-10-18T06:25:00.000Z',
    },
    {
      id: '5d0c8a12-4e3f-4a2b-8c9d-1a2b3c4d5e09',
      current: false,
      authMethod: 'github',
      device: 'Safari · iPhone',
      createdAt: '2026-10-12T12:10:00.000Z',
      lastSeenAt: '2026-10-17T15:40:00.000Z',
    },
  ],
  nextCursor: null,
};

export const mockRevokeSessionsResponse: z.infer<typeof revokeSessionsResponseSchema> = {
  revoked: 1,
};

export const mockSetPasswordResponse: z.infer<typeof setPasswordResponseSchema> = {
  hasPassword: true,
  revokedSessions: 1,
};

export const mockGitClaimsResponse: z.infer<typeof gitClaimsResponseSchema> = {
  items: [
    {
      id: '8b6e1a54-3a1f-4d5f-9c9c-7a4a1d2c3b01',
      authorName: 'linzhixing-cwnu',
      emailMasked: 'lin***@stu.cwnu.edu.cn',
      evidence: 'verified_email',
      status: 'verified',
      commitCount: 6,
      createdAt: '2026-09-05T08:21:00.000Z',
    },
  ],
  nextCursor: null,
  candidates: [
    {
      gitAuthorId: '9c7f2b65-4b20-4e60-8d0d-8b5b2e3d4c02',
      authorName: 'Zhixing Lin',
      emailMasked: 'zx.***@outlook.com',
      commitCount: 3,
      evidence: 'admin_review',
    },
  ],
};

export const mockGitAuthorsResponse: z.infer<typeof gitAuthorsResponseSchema> = {
  items: [
    {
      gitAuthorId: '9c7f2b65-4b20-4e60-8d0d-8b5b2e3d4c01',
      authorName: 'linzhixing-cwnu',
      emailMasked: 'lin***@stu.cwnu.edu.cn',
      commitCount: 6,
      isClaimed: true,
    },
    {
      gitAuthorId: '9c7f2b65-4b20-4e60-8d0d-8b5b2e3d4c02',
      authorName: 'Zhixing Lin',
      emailMasked: 'zx.***@outlook.com',
      commitCount: 3,
      isClaimed: false,
    },
  ],
  nextCursor: null,
};

export const mockCreateGitClaimResponse: z.infer<typeof createGitClaimResponseSchema> = {
  id: '8b6e1a54-3a1f-4d5f-9c9c-7a4a1d2c3b02',
  authorName: 'Zhixing Lin',
  emailMasked: 'zx.***@outlook.com',
  evidence: 'admin_review',
  status: 'pending',
  commitCount: 3,
  createdAt: '2026-10-18T06:35:00.000Z',
  awardedPoints: 0,
};
