// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('vitepress', () => ({
  useData: () => ({
    site: { value: { base: '/' } },
    frontmatter: { value: {} },
    page: { value: { relativePath: 'index.md' } },
    isDark: { value: false },
    localeIndex: { value: 'root' },
    hash: { value: '' },
  }),
  useRouter: () => ({
    go: vi.fn(),
  }),
  withBase: (path: string) => path,
}));

vi.mock('../theme/api/base', () => ({
  apiBase: 'https://api.scswiki.local',
  apiEnabled: true,
  apiMock: false,
  apiAvailable: true,
  withSiteBase: (path: string) => path,
}));

import {
  ROUTES,
  supersedeSubmissionResponseSchema,
  submissionResponseSchema,
} from '@scswiki/shared';
import Fastify from 'fastify';
import { registerRoutes as registerBotRoutes } from '../../../assistant-api/src/bot/routes';
import type { Context } from '../../../assistant-api/src/context';
import { registerRoutes as registerAdminRoutes } from '../../../assistant-api/src/modules/admin/routes';
import { registerRoutes as registerAttachmentsRoutes } from '../../../assistant-api/src/modules/attachments/routes';
import { registerRoutes as registerAuthRoutes } from '../../../assistant-api/src/modules/auth/routes';
import { registerRoutes as registerCatalogRoutes } from '../../../assistant-api/src/modules/catalog/routes';
import { registerRoutes as registerModerationRoutes } from '../../../assistant-api/src/modules/moderation/routes';
import { registerRoutes as registerProfilesRoutes } from '../../../assistant-api/src/modules/profiles/routes';
import { registerRoutes as registerSubmissionsRoutes } from '../../../assistant-api/src/modules/submissions/routes';
import { registerRoutes as registerTokensRoutes } from '../../../assistant-api/src/modules/tokens/routes';
import {
  ApiError,
  createApiClient,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  isValidIdempotencyKey,
  parseRetryAfter,
  requiresIdempotencyHeader,
  type ApiClientSessionAdapter,
} from '../theme/api/client';
import { mockClient, mockRequiresIdempotencyKey, resetMockServerState } from '../theme/mock/server';
import {
  getApiSessionAdapter,
  resetSessionStateForTest,
  sanitizeReturnTo,
  SESSION_HINT_KEY,
  setAuthenticatedSession,
  useSession,
} from '../theme/app/composables/useSession';
import AsyncButton from '../theme/app/ui/AsyncButton.vue';
import QqBindingView from '../theme/app/views/QqBindingView.vue';
import AccountMenu from '../theme/components/AccountMenu.vue';
import {
  mockAnonymousSession,
  mockStudentSession,
  mockStudentUser,
} from '../theme/mock/fixtures/auth';
import { mockBindCodeResponse, mockQqBindingsResponse } from '../theme/mock/fixtures/profile';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

describe('api client, session state, AsyncButton countdown & AccountMenu', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSessionStateForTest();
    resetMockServerState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('sanitizeReturnTo', () => {
    it('preserves valid internal paths including query and hash', () => {
      expect(sanitizeReturnTo('/start/faq?x=1#top')).toBe('/start/faq?x=1#top');
      expect(sanitizeReturnTo('/contribute/material?course=computer-os')).toBe(
        '/contribute/material?course=computer-os',
      );
      expect(sanitizeReturnTo('/')).toBe('/');
      const exact500 = `/${'a'.repeat(499)}`;
      expect(sanitizeReturnTo(exact500)).toBe(exact500);
    });

    it('falls back to /account/ for protocol-relative, external, backslash, control/whitespace, empty, or >500 char inputs', () => {
      const unsafeInputs: Array<string | null | undefined> = [
        '//evil.com',
        '/\\evil.com',
        'https://evil.com',
        '/\t/evil.com',
        '/\n/evil.com',
        '/\r/evil.com',
        '/ /evil.com',
        '/\u0000/evil.com',
        '/\u007f/evil.com',
        'javascript:alert(1)',
        'account/identities',
        '',
        `/${'a'.repeat(500)}`,
        null,
        undefined,
      ];

      for (const candidate of unsafeInputs) {
        expect(sanitizeReturnTo(candidate), String(candidate)).toBe('/account/');
      }
    });
  });

  describe('createApiClient CSRF single retry', () => {
    it('refreshes CSRF token once on 403 csrf_failed and succeeds with the refreshed X-CSRF-Token', async () => {
      let currentToken = 'csrf-stale-token';
      const refresh = vi.fn(async () => {
        currentToken = 'csrf-fresh-token';
      });
      const sessionAdapter: ApiClientSessionAdapter = {
        getStatus: () => 'authenticated',
        getCsrfToken: () => currentToken,
        ensure: vi.fn(async () => {}),
        refresh,
        markAnonymous: vi.fn(),
      };

      const seenHeaders: Array<Record<string, string>> = [];
      const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenHeaders.push({ ...headers });
        if (seenHeaders.length === 1) {
          return jsonResponse(
            { error: { code: 'csrf_failed', message: 'CSRF token invalid' } },
            403,
          );
        }
        return jsonResponse({ ok: true }, 200);
      });

      const client = createApiClient({
        base: 'https://api.scswiki.local',
        enabled: true,
        mock: false,
        fetchImpl,
        session: sessionAdapter,
      });

      const result = await client.request('/api/v1/submissions', {
        method: 'POST',
        body: { creditMode: 'public', payload: { type: 'quick_fix' } },
        schema: z.object({ ok: z.literal(true) }),
      });

      expect(result).toEqual({ ok: true });
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(seenHeaders[0]?.['x-csrf-token']).toBe('csrf-stale-token');
      expect(seenHeaders[1]?.['x-csrf-token']).toBe('csrf-fresh-token');
      expect(seenHeaders[0]?.['idempotency-key']).toBeTruthy();
      expect(seenHeaders[1]?.['idempotency-key']).toBe(seenHeaders[0]?.['idempotency-key']);
    });

    it('throws ApiError (kind: csrf) immediately if the second attempt also returns 403 csrf_failed without looping', async () => {
      let currentToken = 'csrf-token-1';
      const refresh = vi.fn(async () => {
        currentToken = 'csrf-token-2';
      });
      const sessionAdapter: ApiClientSessionAdapter = {
        getStatus: () => 'authenticated',
        getCsrfToken: () => currentToken,
        ensure: vi.fn(async () => {}),
        refresh,
        markAnonymous: vi.fn(),
      };

      const fetchImpl = vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            error: {
              code: 'csrf_failed',
              message: 'CSRF token still invalid',
              requestId: 'req-csrf-2',
            },
          },
          403,
        ),
      );

      const client = createApiClient({
        base: 'https://api.scswiki.local',
        enabled: true,
        mock: false,
        fetchImpl,
        session: sessionAdapter,
      });

      let caught: unknown;
      try {
        await client.request('/api/v1/submissions', {
          method: 'POST',
          body: { test: true },
          schema: z.object({ ok: z.boolean() }),
        });
      } catch (err) {
        caught = err;
      }

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(caught).toBeInstanceOf(ApiError);
      expect(caught).toMatchObject({
        kind: 'csrf',
        status: 403,
        code: 'csrf_failed',
        requestId: 'req-csrf-2',
      });
    });
  });

  describe('401 unauthenticated expiration behavior', () => {
    it('calls markAnonymous(), clears scs:session-hint, throws unauthenticated, and triggers zero redirect', async () => {
      window.history.replaceState({}, '', '/contribute/material?course=computer-os');
      const initialHref = window.location.href;

      setAuthenticatedSession({
        csrfToken: mockStudentSession.csrfToken,
        user: mockStudentUser,
      });
      const session = useSession();
      expect(session.status.value).toBe('authenticated');
      expect(window.localStorage.getItem(SESSION_HINT_KEY)).toBe('1');

      const fetchImpl = vi.fn<typeof fetch>(async () =>
        jsonResponse({ error: { code: 'unauthenticated', message: 'Session expired' } }, 401),
      );

      const client = createApiClient({
        base: 'https://api.scswiki.local',
        enabled: true,
        mock: false,
        fetchImpl,
        session: getApiSessionAdapter(),
      });

      let caught: unknown;
      try {
        await client.request('/api/v1/submissions', {
          method: 'POST',
          body: { creditMode: 'public', payload: { type: 'quick_fix' } },
          schema: z.object({ id: z.string() }),
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiError);
      expect(caught).toMatchObject({
        kind: 'unauthenticated',
        status: 401,
        code: 'unauthenticated',
      });
      expect(session.status.value).toBe('anonymous');
      expect(session.user.value).toBeNull();
      expect(session.csrfToken.value).toBeNull();
      expect(window.localStorage.getItem(SESSION_HINT_KEY)).toBeNull();
      expect(window.location.href).toBe(initialHref);
    });
  });

  describe('Retry-After parsing & AsyncButton countdown', () => {
    it('parses integer seconds and HTTP-date Retry-After headers into accurate retryAfterSeconds', async () => {
      const fixedNow = Date.UTC(2026, 9, 18, 12, 0, 0);
      const httpDateFuture = new Date(fixedNow + 27_000).toUTCString();
      const httpDatePast = new Date(fixedNow - 5_000).toUTCString();

      expect(parseRetryAfter('12', fixedNow)).toBe(12);
      expect(parseRetryAfter('  0 ', fixedNow)).toBe(0);
      expect(parseRetryAfter(httpDateFuture, fixedNow)).toBe(27);
      expect(parseRetryAfter(httpDatePast, fixedNow)).toBe(0);
      expect(parseRetryAfter('invalid-header', fixedNow)).toBeUndefined();
      expect(parseRetryAfter(null, fixedNow)).toBeUndefined();

      let callIndex = 0;
      const client = createApiClient({
        base: 'https://api.scswiki.local',
        enabled: true,
        mock: false,
        now: () => fixedNow,
        session: {
          getStatus: () => 'anonymous',
          getCsrfToken: () => null,
          ensure: async () => {},
          refresh: async () => {},
          markAnonymous: () => {},
        },
        fetchImpl: vi.fn<typeof fetch>(async () => {
          callIndex += 1;
          const retryHeader = callIndex === 1 ? '12' : httpDateFuture;
          return jsonResponse(
            { error: { code: 'rate_limited', message: 'Too many requests' } },
            429,
            { 'retry-after': retryHeader },
          );
        }),
      });

      await expect(
        client.request('/api/v1/auth/email/request', {
          method: 'POST',
          body: { purpose: 'login', email: 'linzhixing@stu.cwnu.edu.cn' },
          schema: z.unknown(),
        }),
      ).rejects.toMatchObject({
        kind: 'rate_limited',
        status: 429,
        retryAfterSeconds: 12,
      });

      await expect(
        client.request('/api/v1/auth/email/request', {
          method: 'POST',
          body: { purpose: 'login', email: 'linzhixing@stu.cwnu.edu.cn' },
          schema: z.unknown(),
        }),
      ).rejects.toMatchObject({
        kind: 'rate_limited',
        status: 429,
        retryAfterSeconds: 27,
      });
    });

    it('renders AsyncButton.vue cooldown countdown (3s -> 2s -> 1s -> normal) and lifts disabled', async () => {
      vi.useFakeTimers();

      const wrapper = mount(AsyncButton, {
        props: { cooldown: 3 },
        slots: { default: '提交后台审核' },
      });

      const button = wrapper.get('button');
      expect(button.text()).toBe('请 3 秒后再试');
      expect((button.element as HTMLButtonElement).disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      await nextTick();
      expect(button.text()).toBe('请 2 秒后再试');
      expect((button.element as HTMLButtonElement).disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      await nextTick();
      expect(button.text()).toBe('请 1 秒后再试');
      expect((button.element as HTMLButtonElement).disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      await nextTick();
      expect(button.text()).toBe('提交后台审核');
      expect((button.element as HTMLButtonElement).disabled).toBe(false);

      wrapper.unmount();
    });
  });

  describe('AccountMenu.vue zero redundant requests', () => {
    it('makes zero fetch calls when localStorage scs:session-hint is absent', async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(mockAnonymousSession, 200));
      vi.stubGlobal('fetch', fetchMock);

      expect(window.localStorage.getItem(SESSION_HINT_KEY)).toBeNull();

      const wrapper = mount(AccountMenu);
      await flushPromises();
      await nextTick();

      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(wrapper.find('.scs-account-login').text()).toBe('登录');

      wrapper.unmount();
    });

    it('triggers exactly one /api/v1/auth/session request when localStorage scs:session-hint is "1"', async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(mockStudentSession, 200));
      vi.stubGlobal('fetch', fetchMock);

      window.localStorage.setItem(SESSION_HINT_KEY, '1');

      const wrapper = mount(AccountMenu);
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      await flushPromises();
      await nextTick();

      const [requestedUrl] = fetchMock.mock.calls[0]!;
      expect(String(requestedUrl)).toBe('https://api.scswiki.local/api/v1/auth/session');
      expect(wrapper.text()).toContain('林知行');
      expect(wrapper.text()).toContain('185 贡献值');

      wrapper.unmount();
    });
  });

  describe('QqBindingView.vue /bind command display', () => {
    it('renders /bind <6位码> command returned by POST /api/v1/me/qq/bind-code', async () => {
      setAuthenticatedSession({
        csrfToken: mockStudentSession.csrfToken,
        user: mockStudentUser,
      });

      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('/api/v1/me/qq/bindings')) {
          return jsonResponse(mockQqBindingsResponse, 200);
        }
        if (url.endsWith('/api/v1/me/qq/bind-code')) {
          return jsonResponse(
            {
              ...mockBindCodeResponse,
              expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
            },
            201,
          );
        }
        return jsonResponse(mockStudentSession, 200);
      });
      vi.stubGlobal('fetch', fetchMock);

      const wrapper = mount(QqBindingView);
      await flushPromises();
      await nextTick();

      const generateBtn = wrapper
        .findAll('button')
        .find((btn) => btn.text().includes('获取 6 位绑定码'));
      expect(generateBtn).toBeDefined();
      await generateBtn!.trigger('click');
      await flushPromises();
      await nextTick();

      expect(wrapper.find('.scs-qq-code-card__cmd').text()).toBe('/bind 7KX2QM');
      expect(wrapper.find('.scs-qq-steps').text()).toContain('/bind 7KX2QM');

      wrapper.unmount();
    });
  });

  describe('Idempotency-Key parity, client auto-injection, and mock server validation', () => {
    it('keeps requiresIdempotencyHeader and mockRequiresIdempotencyKey in 1-to-1 sync with every assistant-api route handler', async () => {
      type RecordedRoute = {
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        url: string;
        usesHeaderIdempotency: boolean;
      };
      const isCheckedMethod = (m: string): m is RecordedRoute['method'] =>
        m === 'GET' || m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE';
      const recorded: RecordedRoute[] = [];
      const app = Fastify({ logger: false });
      app.addHook('onRoute', (opts) => {
        const methods = Array.isArray(opts.method) ? opts.method : [opts.method];
        const source = typeof opts.handler === 'function' ? opts.handler.toString() : '';
        const usesHeaderIdempotency = /\b(?:idempotent|prepared)\s*\(/.test(source);
        for (const m of methods) {
          if (isCheckedMethod(m)) {
            recorded.push({
              method: m,
              url: opts.url,
              usesHeaderIdempotency,
            });
          }
        }
      });

      for (const register of [
        registerAuthRoutes,
        registerTokensRoutes,
        registerCatalogRoutes,
        registerProfilesRoutes,
        registerSubmissionsRoutes,
        registerAttachmentsRoutes,
        registerModerationRoutes,
        registerAdminRoutes,
        registerBotRoutes,
      ]) {
        await register(app, {} as Context);
      }
      await app.close();

      const sampleId = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
      const backendIdempotentEndpoints = recorded
        .filter((r) => r.usesHeaderIdempotency)
        .map((r) => `${r.method} ${r.url}`)
        .sort();

      expect(backendIdempotentEndpoints).toEqual(
        [
          `POST ${ROUTES.authMerge}`,
          `POST ${ROUTES.submissions}`,
          `POST ${ROUTES.submissionSubmit(':id')}`,
          `POST ${ROUTES.attachments}`,
          `POST ${ROUTES.adminLedgerAdjustments}`,
          `POST ${ROUTES.adminLedgerReversal(':id')}`,
          `POST ${ROUTES.adminSubmissionApprove(':id')}`,
          `POST ${ROUTES.adminSubmissionReject(':id')}`,
          `POST ${ROUTES.adminSubmissionRequestChanges(':id')}`,
          `POST ${ROUTES.adminSubmissionSupersede(':id')}`,
          `POST ${ROUTES.adminSubmissionTakedown(':id')}`,
        ].sort(),
      );

      for (const route of recorded) {
        const concretePath = route.url.replace(/:([a-zA-Z]+)/g, sampleId);
        expect(
          requiresIdempotencyHeader(route.method, concretePath),
          `client requiresIdempotencyHeader mismatch on ${route.method} ${route.url}`,
        ).toBe(route.usesHeaderIdempotency);
        expect(
          mockRequiresIdempotencyKey(route.method, concretePath),
          `mockRequiresIdempotencyKey mismatch on ${route.method} ${route.url}`,
        ).toBe(route.usesHeaderIdempotency);
      }
    });

    it('validates Idempotency-Key length bounds (8..128) and auto-attaches valid keys across all idempotent POST calls including supersede', async () => {
      expect(IDEMPOTENCY_KEY_MIN_LENGTH).toBe(8);
      expect(IDEMPOTENCY_KEY_MAX_LENGTH).toBe(128);
      expect(isValidIdempotencyKey(undefined)).toBe(false);
      expect(isValidIdempotencyKey('')).toBe(false);
      expect(isValidIdempotencyKey('1234567')).toBe(false);
      expect(isValidIdempotencyKey('12345678')).toBe(true);
      expect(isValidIdempotencyKey('k'.repeat(128))).toBe(true);
      expect(isValidIdempotencyKey('k'.repeat(129))).toBe(false);

      const subId = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
      const seenRequests: Array<{ path: string; idempotencyKey: string | undefined }> = [];
      const client = createApiClient({
        base: 'https://api.scswiki.local',
        enabled: true,
        mock: false,
        session: {
          getStatus: () => 'authenticated',
          getCsrfToken: () => 'csrf-review-token',
          ensure: async () => {},
          refresh: async () => {},
          markAnonymous: () => {},
        },
        fetchImpl: vi.fn<typeof fetch>(async (input, init) => {
          const url = new URL(String(input));
          const headers = (init?.headers ?? {}) as Record<string, string>;
          seenRequests.push({
            path: url.pathname,
            idempotencyKey: headers['idempotency-key'],
          });
          return jsonResponse({ ok: true });
        }),
      });

      const idempotentPaths = [
        ROUTES.authMerge,
        ROUTES.submissions,
        ROUTES.submissionSubmit(subId),
        ROUTES.attachments,
        ROUTES.adminLedgerAdjustments,
        ROUTES.adminLedgerReversal(subId),
        ROUTES.adminSubmissionApprove(subId),
        ROUTES.adminSubmissionReject(subId),
        ROUTES.adminSubmissionRequestChanges(subId),
        ROUTES.adminSubmissionSupersede(subId),
        ROUTES.adminSubmissionTakedown(subId),
      ];

      for (const path of idempotentPaths) {
        await client.request(path, {
          method: 'POST',
          body: {},
          schema: z.object({ ok: z.literal(true) }),
        });
      }

      const nonIdempotentPaths = [
        ROUTES.adminSubmissionClaim(subId),
        ROUTES.adminSubmissionRelease(subId),
        ROUTES.adminSubmissionComments(subId),
        ROUTES.adminSubmissionAiPrereview(subId),
      ];

      for (const path of nonIdempotentPaths) {
        await client.request(path, {
          method: 'POST',
          body: {},
          schema: z.object({ ok: z.literal(true) }),
        });
      }

      expect(seenRequests.slice(0, idempotentPaths.length)).toHaveLength(idempotentPaths.length);
      for (const req of seenRequests.slice(0, idempotentPaths.length)) {
        expect(isValidIdempotencyKey(req.idempotencyKey), req.path).toBe(true);
      }
      for (const req of seenRequests.slice(idempotentPaths.length)) {
        expect(req.idempotencyKey, req.path).toBeUndefined();
      }
    });

    it('enforces Idempotency-Key validation, replay, and reuse conflict in mock/server.ts and forwards auto-generated keys in mock mode', async () => {
      window.localStorage.setItem('scs:mock-role', 'reviewer');
      const returnedTicketId = '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e07';

      // 1. Direct mockClient calls without a valid 8..128 Idempotency-Key fail identically to assistant-api
      for (const invalidKey of [undefined, '', '1234567', 'x'.repeat(129)]) {
        await expect(
          mockClient.request(ROUTES.adminSubmissionSupersede(returnedTicketId), {
            method: 'POST',
            body: { internalNote: '新单已替代' },
            idempotencyKey: invalidKey,
            schema: supersedeSubmissionResponseSchema,
          }),
        ).rejects.toMatchObject({
          kind: 'validation',
          status: 400,
          code: 'validation_failed',
          message: expect.stringMatching(/^请提供有效的幂等键。（错误编号 .+）$/),
        });
      }

      // 2. createApiClient({ mock: true }) preserves explicitly invalid caller keys (does not mask bugs)
      const mockedApiClient = createApiClient({
        mock: true,
        getMockClient: async () => mockClient,
      });
      await expect(
        mockedApiClient.request(ROUTES.adminSubmissionSupersede(returnedTicketId), {
          method: 'POST',
          body: { internalNote: '新单已替代' },
          idempotencyKey: 'short',
          schema: supersedeSubmissionResponseSchema,
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: 'validation_failed',
      });

      // 3. createApiClient({ mock: true }) auto-generates and forwards a valid Idempotency-Key for supersede
      const closed = await mockedApiClient.request(
        ROUTES.adminSubmissionSupersede(returnedTicketId),
        {
          method: 'POST',
          body: { internalNote: '新单已替代，关闭旧单' },
          schema: supersedeSubmissionResponseSchema,
        },
      );
      expect(closed.submission.status).toBe('withdrawn');

      // 4. Same key + same payload replays cleanly; same key + different payload throws 409 idempotency_key_reused
      window.localStorage.setItem('scs:mock-role', 'student');
      const sharedKey = 'idem-replay-check-key-0001';
      const firstCreated = await mockClient.request(ROUTES.submissions, {
        method: 'POST',
        body: { creditMode: 'public', payload: { type: 'quick_fix', comment: '初版纠错' } },
        idempotencyKey: sharedKey,
        schema: submissionResponseSchema,
      });
      const replayed = await mockClient.request(ROUTES.submissions, {
        method: 'POST',
        body: { creditMode: 'public', payload: { type: 'quick_fix', comment: '初版纠错' } },
        idempotencyKey: sharedKey,
        schema: submissionResponseSchema,
      });
      expect(replayed.id).toBe(firstCreated.id);

      await expect(
        mockClient.request(ROUTES.submissions, {
          method: 'POST',
          body: { creditMode: 'public', payload: { type: 'quick_fix', comment: '篡改后参数' } },
          idempotencyKey: sharedKey,
          schema: submissionResponseSchema,
        }),
      ).rejects.toMatchObject({
        kind: 'conflict',
        status: 409,
        code: 'idempotency_key_reused',
      });
    });
  });
});
