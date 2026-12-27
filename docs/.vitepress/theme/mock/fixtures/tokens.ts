import type { z } from 'zod';
import {
  deviceTokenDays,
  maxActiveTokens,
  type AccessToken,
  type createTokenResponseSchema,
  type deviceInspectResponseSchema,
  type tokensResponseSchema,
} from '@scswiki/shared/contracts/tokens';

export type MockDeviceInspectRecord = z.infer<typeof deviceInspectResponseSchema>;

export const MOCK_DEVICE_CODE_VALID = 'KKKKKKKK';
export const MOCK_DEVICE_CODE_INVALID = 'EEEEEEEE';
export const MOCK_DEVICE_CODE_CROSS_NET = 'NNNNNNNN';
export const MOCK_DEVICE_CODE_READ_ONLY = 'RRRRRRRR';

export const mockDeviceInspectValid: MockDeviceInspectRecord = {
  client: {
    name: 'scswiki',
    version: '0.1.0',
    os: 'macos',
  },
  requestedScopes: ['contribute:read', 'contribute:write'],
  sameNetwork: true,
  createdAt: '2026-10-18T06:24:00.000Z',
  expiresAt: '2026-10-18T06:34:00.000Z',
  tokenExpiresInDays: deviceTokenDays,
};

export const mockDeviceInspectCrossNetwork: MockDeviceInspectRecord = {
  client: {
    name: 'scswiki',
    version: '0.1.0',
    os: 'linux',
  },
  requestedScopes: ['contribute:read', 'contribute:write'],
  sameNetwork: false,
  createdAt: '2026-10-18T06:25:00.000Z',
  expiresAt: '2026-10-18T06:35:00.000Z',
  tokenExpiresInDays: deviceTokenDays,
};

export const mockDeviceInspectReadOnly: MockDeviceInspectRecord = {
  client: {
    name: 'scswiki',
    version: '0.1.0',
    os: 'windows',
  },
  requestedScopes: ['contribute:read'],
  sameNetwork: true,
  createdAt: '2026-10-18T06:26:00.000Z',
  expiresAt: '2026-10-18T06:36:00.000Z',
  tokenExpiresInDays: deviceTokenDays,
};

export const mockDeviceRequestsByCode: Record<string, MockDeviceInspectRecord> = {
  [MOCK_DEVICE_CODE_VALID]: mockDeviceInspectValid,
  [MOCK_DEVICE_CODE_CROSS_NET]: mockDeviceInspectCrossNetwork,
  [MOCK_DEVICE_CODE_READ_ONLY]: mockDeviceInspectReadOnly,
};

export const mockAccessTokensList: AccessToken[] = [
  {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b01',
    name: 'scswiki · macOS',
    kind: 'device',
    tokenPrefix: 'scs_pat_7k2m',
    scopes: ['contribute:read', 'contribute:write'],
    clientInfo: {
      name: 'scswiki',
      version: '0.1.0',
      os: 'macos',
    },
    status: 'active',
    lastUsedAt: '2026-10-18T06:18:00.000Z',
    expiresAt: '2027-01-16T06:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-10-18T06:00:00.000Z',
  },
  {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b02',
    name: '实验室远程服务器',
    kind: 'manual',
    tokenPrefix: 'scs_pat_9f8a',
    scopes: ['contribute:read', 'contribute:write'],
    clientInfo: null,
    status: 'active',
    lastUsedAt: '2026-10-18T04:10:00.000Z',
    expiresAt: '2027-01-15T04:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-10-17T04:00:00.000Z',
  },
  {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b03',
    name: 'scswiki · Windows',
    kind: 'device',
    tokenPrefix: 'scs_pat_3x9p',
    scopes: ['contribute:read'],
    clientInfo: {
      name: 'scswiki',
      version: '0.1.0',
      os: 'windows',
    },
    status: 'active',
    lastUsedAt: null,
    expiresAt: '2027-01-12T08:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-10-14T08:00:00.000Z',
  },
  {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b04',
    name: '旧笔记本 · macOS',
    kind: 'device',
    tokenPrefix: 'scs_pat_4w8q',
    scopes: ['contribute:read', 'contribute:write'],
    clientInfo: {
      name: 'scswiki',
      version: '0.1.0',
      os: 'macos',
    },
    status: 'revoked',
    lastUsedAt: '2026-09-10T11:20:00.000Z',
    expiresAt: '2026-12-09T11:20:00.000Z',
    revokedAt: '2026-09-25T15:00:00.000Z',
    createdAt: '2026-09-10T11:00:00.000Z',
  },
  {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b05',
    name: '暑期校验脚本',
    kind: 'manual',
    tokenPrefix: 'scs_pat_2m5v',
    scopes: ['contribute:read'],
    clientInfo: null,
    status: 'expired',
    lastUsedAt: '2026-08-02T09:00:00.000Z',
    expiresAt: '2026-08-09T09:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-08-02T08:30:00.000Z',
  },
];

export const mockTokensResponse: z.infer<typeof tokensResponseSchema> = {
  items: mockAccessTokensList,
  nextCursor: null,
  activeCount: 3,
  activeLimit: maxActiveTokens,
};

export const mockSamplePlaintextToken = 'scs_pat_Ab3x9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0';

export const mockCreateTokenResponse: z.infer<typeof createTokenResponseSchema> = {
  token: mockSamplePlaintextToken,
  accessToken: {
    id: '8a1c3001-5d0e-4f86-9a51-2f7f6f0d2b99',
    name: '新建测试令牌',
    kind: 'manual',
    tokenPrefix: 'scs_pat_Ab3x',
    scopes: ['contribute:read', 'contribute:write'],
    clientInfo: null,
    status: 'active',
    lastUsedAt: null,
    expiresAt: '2027-01-16T06:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-10-18T06:30:00.000Z',
  },
};
