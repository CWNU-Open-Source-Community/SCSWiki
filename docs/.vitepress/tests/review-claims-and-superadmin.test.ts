// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vitepress', () => ({
  useData: () => ({
    site: { value: { base: '/' } },
    frontmatter: { value: {} },
    page: { value: { relativePath: 'review/index.md' } },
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
  buildClaimSemesterRows,
  compareSemestersNewestFirst,
  formatClaimCode,
  resolveClaimEstimatedPoints,
} from '../theme/api/admin-claims';
import { ERROR_CODE_MESSAGES, formatErrorCode } from '../theme/api/client';
import {
  isReviewOnlyUser,
  resetSessionStateForTest,
  setAuthenticatedSession,
  useSession,
} from '../theme/app/composables/useSession';
import AccessTokenPanel from '../theme/app/ui/AccessTokenPanel.vue';
import ClaimsReviewPanel from '../theme/app/ui/ClaimsReviewPanel.vue';
import FormShell from '../theme/app/ui/FormShell.vue';
import AccountView from '../theme/app/views/AccountView.vue';
import HubView from '../theme/app/views/HubView.vue';
import IdentitiesView from '../theme/app/views/IdentitiesView.vue';
import ReviewItemView from '../theme/app/views/ReviewItemView.vue';
import {
  mockAdminGitClaims,
  mockAdminQueueResponse,
  mockAdminSubmissionDetailOs,
} from '../theme/mock/fixtures/admin';
import {
  mockAdminIdentitiesList,
  mockAdminSession,
  mockAdminUser,
  mockReviewerSession,
  mockReviewerUser,
  mockSessionsResponse,
  mockStudentUser,
} from '../theme/mock/fixtures/auth';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('review-only super admin, /review/ 认领审核 tab & error code contracts', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/review/');
    resetSessionStateForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('maps review_only_account, self_award_forbidden, and already_claimed to exact Chinese UI messages', () => {
    expect(ERROR_CODE_MESSAGES.review_only_account).toBe(
      '当前全局超级管理员账号专用于审核治理，不参与投稿或贡献认领。',
    );
    expect(ERROR_CODE_MESSAGES.self_award_forbidden).toBe(
      '不能审核本人提交的申请，请使用专职全局超管账号操作。',
    );
    expect(ERROR_CODE_MESSAGES.already_claimed).toBe('该历史提交作者已被其他账号认领通过。');

    expect(formatErrorCode('review_only_account', { kind: 'forbidden' })).toBe(
      '当前全局超级管理员账号专用于审核治理，不参与投稿或贡献认领。',
    );
    expect(formatErrorCode('self_award_forbidden', { kind: 'forbidden' })).toBe(
      '不能审核本人提交的申请，请使用专职全局超管账号操作。',
    );
    expect(formatErrorCode('already_claimed', { kind: 'conflict' })).toBe(
      '该历史提交作者已被其他账号认领通过。',
    );
  });

  it('detects isReviewOnly accurately from SessionUser flag or scswiki-admin handle', () => {
    expect(isReviewOnlyUser(null)).toBe(false);
    expect(isReviewOnlyUser(mockStudentUser)).toBe(false);
    expect(isReviewOnlyUser(mockReviewerUser)).toBe(false);
    expect(isReviewOnlyUser(mockAdminUser)).toBe(true);
    expect(isReviewOnlyUser({ ...mockReviewerUser, handle: 'SCSWiki-Admin' })).toBe(true);
    expect(isReviewOnlyUser({ ...mockReviewerUser, isReviewOnly: true })).toBe(true);

    setAuthenticatedSession(mockAdminSession);
    expect(useSession().isReviewOnly.value).toBe(true);
  });

  it('sorts semesters newest-first and formats honour points across normal, 50/sem cap, and 200-user cap cases', () => {
    expect(formatClaimCode('ddfca041-9b30-4e21-8f55-112233445501')).toBe('#CLAIM-DDFCA0');

    const sems = ['2025-Spring', '2026-Fall', '2025-Fall', '2026-Spring'];
    expect([...sems].sort(compareSemestersNewestFirst)).toEqual([
      '2026-Fall',
      '2026-Spring',
      '2025-Fall',
      '2025-Spring',
    ]);

    const gaomingClaim = mockAdminGitClaims[0]!;
    expect(resolveClaimEstimatedPoints(gaomingClaim)).toBe(25);
    expect(buildClaimSemesterRows(gaomingClaim)).toEqual([
      {
        semester: '2026-Fall',
        commits: 5,
        points: 25,
        pointsText: '+25 贡献值（按 5 分/次折算，单学期上限 50 分）',
        isPositive: true,
      },
    ]);

    // Partial 200-point cap remaining (e.g. user already earned 190 legacy pts, 5 commits = 25 -> capped at 10)
    const partialCapRows = buildClaimSemesterRows({
      ...gaomingClaim,
      estimatedPoints: 10,
    });
    expect(partialCapRows[0]?.points).toBe(10);
    expect(partialCapRows[0]?.pointsText).toBe('+10 贡献值（触发账号累计 200 分上限）');

    // Full 200-point cap reached (0 remaining)
    const zeroCapRows = buildClaimSemesterRows({
      ...gaomingClaim,
      estimatedPoints: 0,
    });
    expect(zeroCapRows[0]?.points).toBe(0);
    expect(zeroCapRows[0]?.isPositive).toBe(false);
    expect(zeroCapRows[0]?.pointsText).toBe('+0 贡献值（已达历史贡献累计 200 分上限）');
  });

  it('does NOT render 认领审核 tab and makes zero /admin/git-claims calls when logged in as reviewer', async () => {
    window.history.replaceState({}, '', '/review/?tab=claims#claims');
    setAuthenticatedSession(mockReviewerSession);

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/queue')) {
        return jsonResponse(mockAdminQueueResponse);
      }
      if (url.includes('/api/v1/admin/submissions/')) {
        return jsonResponse(mockAdminSubmissionDetailOs);
      }
      return jsonResponse({ error: { code: 'forbidden', message: 'Forbidden' } }, 403);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(ReviewItemView, { props: { mode: 'queue' } });
    await flushPromises();
    await nextTick();

    expect(wrapper.find('.scs-admin-env-badge').text()).toBe('维护者工作区');
    expect(wrapper.text()).not.toContain('认领审核');
    expect(wrapper.text()).not.toContain('专职审核 · 不参与贡献');

    const gitClaimsCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/v1/admin/git-claims'),
    );
    expect(gitClaimsCalls).toHaveLength(0);

    wrapper.unmount();
  });

  it('renders 认领审核 tab for scswiki-admin, supports ArrowRight keyboard switching, approves with expectedPoints, rejects with note, and blocks self-review', async () => {
    setAuthenticatedSession(mockAdminSession);

    let claimsDb = structuredClone(mockAdminGitClaims);
    const decisionPayloads: Array<{ id: string; body: unknown }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/admin/queue') {
        return jsonResponse(mockAdminQueueResponse);
      }
      if (url.pathname.startsWith('/api/v1/admin/submissions/')) {
        return jsonResponse(mockAdminSubmissionDetailOs);
      }
      if (url.pathname === '/api/v1/admin/git-claims' && (!init?.method || init.method === 'GET')) {
        const st = url.searchParams.get('status');
        const items = st ? claimsDb.filter((c) => c.status === st) : claimsDb;
        return jsonResponse({ items, nextCursor: null });
      }
      const decisionMatch = /^\/api\/v1\/admin\/git-claims\/([^/]+)\/decision$/.exec(url.pathname);
      if (decisionMatch && init?.method === 'POST') {
        const id = decisionMatch[1]!;
        const body = JSON.parse(String(init.body ?? '{}')) as {
          decision: 'verified' | 'rejected';
          note?: string;
          expectedPoints?: number;
        };
        decisionPayloads.push({ id, body });
        const target = claimsDb.find((c) => c.id === id)!;
        const awarded = body.decision === 'verified' ? target.estimatedPoints : 0;
        claimsDb = claimsDb.map((c) =>
          c.id === id
            ? {
                ...c,
                status: body.decision,
                awardedPoints: awarded,
                estimatedPoints: 0,
                decisionNote: body.note ?? null,
                decidedAt: '2026-12-27T09:00:00.000Z',
              }
            : c,
        );
        const updated = claimsDb.find((c) => c.id === id)!;
        return jsonResponse({
          claim: {
            id: updated.id,
            authorName: updated.authorName,
            emailMasked: updated.emailMasked,
            evidence: updated.evidence,
            status: updated.status,
            commitCount: updated.commitCount,
            createdAt: updated.createdAt,
          },
          awardedPoints: awarded,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(ReviewItemView, { props: { mode: 'queue' } });
    await flushPromises();
    await nextTick();

    expect(wrapper.find('.scs-admin-env-badge').text()).toBe('全局超管工作区');
    expect(wrapper.find('.scs-admin-user').text()).toContain('SCSWiki 审核总管');
    expect(wrapper.find('.scs-admin-user').text()).toContain('专职审核 · 不参与贡献');

    const topTabs = wrapper.findAll('.scs-admin-view-switch [role="tab"]');
    expect(topTabs).toHaveLength(3);
    expect(topTabs[2]!.text()).toContain('认领审核');
    expect(topTabs[2]!.text()).toContain('2');

    // Switch via keyboard ArrowRight: tickets (0) -> sync (1) -> claims (2)
    await topTabs[0]!.trigger('keydown', { key: 'ArrowRight' });
    await nextTick();
    await topTabs[1]!.trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    await nextTick();

    expect(topTabs[2]!.attributes('aria-selected')).toBe('true');
    expect(wrapper.text()).toContain('#CLAIM-DDFCA0');
    expect(wrapper.text()).toContain('认领历史 Git 提交身份：Gaoming');
    expect(wrapper.text()).toContain('核验通过（补发 +25 贡献值）');

    // 1. Approve first pending claim (Gaoming +25)
    await wrapper.get('.scs-claims-btn--verify').trigger('click');
    await flushPromises();
    await nextTick();

    expect(decisionPayloads[0]).toEqual({
      id: 'ddfca041-9b30-4e21-8f55-112233445501',
      body: {
        decision: 'verified',
        expectedPoints: 25,
      },
    });
    expect(wrapper.text()).toContain('已核验通过「Gaoming」的历史提交身份认领（补发 +25 贡献值）');

    // Second claim (gaoming +10) is now selected
    expect(wrapper.text()).toContain('认领历史 Git 提交身份：gaoming');
    expect(wrapper.text()).toContain('核验通过（补发 +10 贡献值）');

    // 2. Reject second pending claim with note
    await wrapper.get('input[name="decisionNote"]').setValue('请补充原仓库提交邮箱核验依据');
    await wrapper.get('.scs-claims-btn--reject').trigger('click');
    await flushPromises();
    await nextTick();

    expect(decisionPayloads[1]).toEqual({
      id: 'b81e4202-6c41-4a92-9d12-112233445502',
      body: {
        decision: 'rejected',
        note: '请补充原仓库提交邮箱核验依据',
      },
    });

    wrapper.unmount();

    // 3. Self-claim guard check when claimant === logged-in admin
    setAuthenticatedSession({
      ...mockAdminSession,
      user: {
        ...mockAdminUser,
        id: '7e4b9c12-3a55-4d88-9c01-998877665544',
        handle: 'pppwolf',
        displayName: '高明',
        isReviewOnly: false,
      },
    });
    claimsDb = structuredClone(mockAdminGitClaims);
    const selfWrapper = mount(ClaimsReviewPanel);
    await flushPromises();
    await nextTick();

    expect(selfWrapper.text()).toContain('不能审核本人提交的认领申请，请使用专职全局超管账号审核');
    expect((selfWrapper.get('.scs-claims-btn--verify').element as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((selfWrapper.get('.scs-claims-btn--reject').element as HTMLButtonElement).disabled).toBe(
      true,
    );
    selfWrapper.unmount();
  });

  it('renders review-only notice and locks contribution/profile/token/claim controls on /contribute/ and /account/', async () => {
    setAuthenticatedSession(mockAdminSession);

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('/api/v1/auth/identities')) {
          return jsonResponse({ items: mockAdminIdentitiesList, nextCursor: null });
        }
        if (url.endsWith('/api/v1/auth/sessions')) {
          return jsonResponse(mockSessionsResponse);
        }
        if (url.includes('/api/v1/me/tokens')) {
          return jsonResponse({ items: [], nextCursor: null, activeCount: 0, activeLimit: 10 });
        }
        if (url.endsWith('/api/v1/auth/git-claims')) {
          return jsonResponse({ items: [], nextCursor: null, candidates: [] });
        }
        if (url.endsWith('/api/v1/auth/providers')) {
          return jsonResponse({
            items: [
              { id: 'email', label: '邮箱', available: true },
              { id: 'github', label: 'GitHub', available: true },
              { id: 'google', label: 'Google', available: true },
            ],
          });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    // 1. /contribute/ HubView
    const hub = mount(HubView);
    await flushPromises();
    expect(hub.text()).toContain(
      '当前为专职全局超级管理员账号（仅用于内容与认领审核，不参与投稿或积分排行）',
    );
    expect(hub.find('a[href="/review/"]').text()).toContain('前往内容审核台');
    expect(hub.find('#cli-mcp').exists()).toBe(false);
    const cardButtons = hub.findAll('.scs-hub-card__cta');
    expect(cardButtons).toHaveLength(5);
    for (const btn of cardButtons) {
      expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    }
    hub.unmount();

    // 2. FormShell direct route protection
    const formShell = mount(FormShell, {
      props: {
        type: 'course_material',
        title: '补充课程资料',
        saveState: 'idle',
        busy: false,
        errors: {},
        restored: false,
      },
      slots: {
        default: '<input id="secret-draft-input" />',
      },
    });
    expect(formShell.text()).toContain('当前为专职全局超级管理员账号');
    expect(formShell.find('#secret-draft-input').exists()).toBe(false);
    formShell.unmount();

    // 3. /account/ AccountView + AccessTokenPanel
    const account = mount(AccountView);
    await flushPromises();
    await nextTick();
    expect(account.text()).toContain('专职审核 · 不参与贡献');
    expect((account.get('input[name="handle"]').element as HTMLInputElement).disabled).toBe(true);
    expect(
      (account.get('input[name="isProfilePublic"]').element as HTMLInputElement).disabled,
    ).toBe(true);
    expect((account.get('input[name="isProfilePublic"]').element as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      (account.get('input[name="isOnLeaderboard"]').element as HTMLInputElement).disabled,
    ).toBe(true);
    expect((account.get('input[name="isOnLeaderboard"]').element as HTMLInputElement).checked).toBe(
      false,
    );
    expect(account.findAll('button').some((b) => b.text() === '创建令牌')).toBe(false);
    account.unmount();

    // 4. AccessTokenPanel standalone & IdentitiesView standalone
    const tokensPanel = mount(AccessTokenPanel);
    await flushPromises();
    expect(tokensPanel.text()).toContain('不支持签发投稿类 CLI / MCP 访问令牌');
    tokensPanel.unmount();

    const identities = mount(IdentitiesView);
    await flushPromises();
    expect(identities.text()).toContain('不支持为本账号认领历史');
    expect(identities.find('input[name="q"]').exists()).toBe(false);
    identities.unmount();
  });
});
