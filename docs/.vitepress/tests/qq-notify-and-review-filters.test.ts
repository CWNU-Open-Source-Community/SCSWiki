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
  resetSessionStateForTest,
  setAuthenticatedSession,
} from '../theme/app/composables/useSession';
import QqBindingView from '../theme/app/views/QqBindingView.vue';
import ReviewItemView from '../theme/app/views/ReviewItemView.vue';
import {
  mockAdminSubmissionDetailDmApproved,
  mockAdminSubmissionDetailFaqChanges,
  mockAdminSubmissionDetailOs,
  mockQueueItems,
} from '../theme/mock/fixtures/admin';
import { mockReviewerSession, mockStudentSession } from '../theme/mock/fixtures/auth';
import { mockOwnProfileResponse, mockQqBindingsResponse } from '../theme/mock/fixtures/profile';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('QQ group @reminder settings & review console multi-status queue filters', () => {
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

  it('renders accessible QQ @reminder switch + 3-tier privacy policy on /account/qq and rolls back cleanly on save error', async () => {
    window.history.replaceState({}, '', '/account/qq');
    setAuthenticatedSession(mockStudentSession);

    const patchPayloads: unknown[] = [];
    let failNextPatch = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        if (url.pathname === '/api/v1/me/qq/bindings' && (!init?.method || init.method === 'GET')) {
          return jsonResponse(mockQqBindingsResponse);
        }
        if (url.pathname === '/api/v1/me/profile' && init?.method === 'PATCH') {
          const parsed = JSON.parse(String(init.body ?? '{}'));
          patchPayloads.push(parsed);
          if (failNextPatch) {
            return jsonResponse(
              {
                error: {
                  code: 'internal_error',
                  message: '网络波动，保存失败',
                  requestId: 'req-fail-1',
                },
              },
              500,
            );
          }
          return jsonResponse({
            user: {
              ...mockOwnProfileResponse.user,
              qqGroupNotifyEnabled: Boolean(parsed.qqGroupNotifyEnabled),
            },
          });
        }
        if (url.pathname === '/api/v1/auth/session') {
          return jsonResponse({
            ...mockStudentSession,
            user: {
              ...mockStudentSession.user,
              qqGroupNotifyEnabled:
                patchPayloads.length > 0
                  ? Boolean(
                      (
                        patchPayloads[patchPayloads.length - 1] as {
                          qqGroupNotifyEnabled?: boolean;
                        }
                      ).qqGroupNotifyEnabled,
                    )
                  : true,
            },
          });
        }
        return jsonResponse({ error: { code: 'not_found', message: url.pathname } }, 404);
      }),
    );

    const wrapper = mount(QqBindingView, { attachTo: document.body });
    await flushPromises();
    await nextTick();

    // Accessible switch control + 3-tier policy copy
    const toggle = wrapper.get('input[name="qqGroupNotifyEnabled"]');
    expect(toggle.attributes('type')).toBe('checkbox');
    expect(toggle.attributes('switch')).toBeDefined();
    expect(toggle.attributes('aria-describedby')).toBeTruthy();
    expect((toggle.element as HTMLInputElement).checked).toBe(true);

    const policyText = wrapper.get('.scs-qq-policy-list').text();
    expect(policyText).toContain('审核通过');
    expect(policyText).toContain('退回修改');
    expect(policyText).toContain('绝不在群公屏公开任何具体退回修改原因');
    expect(policyText).toContain('直接驳回');
    expect(policyText).toContain('严禁发送到任何公开 QQ 群');

    // Toggle OFF -> PATCH /api/v1/me/profile { qqGroupNotifyEnabled: false }
    await toggle.setValue(false);
    await flushPromises();
    await nextTick();

    expect(patchPayloads).toEqual([{ qqGroupNotifyEnabled: false }]);
    expect((toggle.element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.text()).toContain('已关闭群内 @提醒');

    // Simulate failure when toggling back ON -> rolls back to false and renders role="alert"
    failNextPatch = true;
    await toggle.setValue(true);
    await flushPromises();
    await nextTick();

    expect((toggle.element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.find('[role="alert"]').text()).toContain('req-fail-1');
    wrapper.unmount();
  });

  it('switches review sidebar across 待审核 / 我认领 / 待修改 / 已处理, isolates top pendingTotal count, and supports internal notes on historical tickets', async () => {
    setAuthenticatedSession(mockReviewerSession);

    const pendingItems = mockQueueItems;
    const changesItems = [
      {
        id: mockAdminSubmissionDetailFaqChanges.submission.id,
        type: mockAdminSubmissionDetailFaqChanges.submission.type,
        title: mockAdminSubmissionDetailFaqChanges.submission.title,
        status: 'changes_requested' as const,
        author: {
          handle: mockAdminSubmissionDetailFaqChanges.author.handle,
          displayName: mockAdminSubmissionDetailFaqChanges.author.displayName,
        },
        submittedAt:
          mockAdminSubmissionDetailFaqChanges.submission.submittedAt ?? '2026-10-15T14:00:00.000Z',
        updatedAt: mockAdminSubmissionDetailFaqChanges.submission.updatedAt,
        currentRevisionNo: mockAdminSubmissionDetailFaqChanges.submission.currentRevisionNo,
        claim: null,
        canClaim: false,
        attachmentCount: 0,
      },
    ];
    const resolvedItems = [
      {
        id: mockAdminSubmissionDetailDmApproved.submission.id,
        type: mockAdminSubmissionDetailDmApproved.submission.type,
        title: mockAdminSubmissionDetailDmApproved.submission.title,
        status: 'approved' as const,
        author: {
          handle: mockAdminSubmissionDetailDmApproved.author.handle,
          displayName: mockAdminSubmissionDetailDmApproved.author.displayName,
        },
        submittedAt:
          mockAdminSubmissionDetailDmApproved.submission.submittedAt ?? '2026-10-11T16:20:00.000Z',
        updatedAt: mockAdminSubmissionDetailDmApproved.submission.updatedAt,
        decidedAt: mockAdminSubmissionDetailDmApproved.submission.decidedAt,
        awardedPoints: mockAdminSubmissionDetailDmApproved.submission.awardedPoints,
        currentRevisionNo: mockAdminSubmissionDetailDmApproved.submission.currentRevisionNo,
        claim: null,
        canClaim: false,
        attachmentCount: 1,
      },
    ];

    const counts = {
      available: pendingItems.filter((i) => !i.claim?.isMine).length,
      mine: pendingItems.filter((i) => Boolean(i.claim?.isMine)).length,
      pendingTotal: pendingItems.length,
      changesRequested: changesItems.length,
      resolved: resolvedItems.length,
    };

    const postedComments: Array<{ id: string; body: unknown }> = [];
    const seenQueueQueries: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        if (url.pathname === '/api/v1/admin/queue') {
          seenQueueQueries.push(url.search);
          const state = url.searchParams.get('state') ?? 'available';
          const status = url.searchParams.get('status') ?? '';
          let items = pendingItems.filter((i) => !i.claim?.isMine);
          if (state === 'mine') {
            items = pendingItems.filter((i) => Boolean(i.claim?.isMine));
          } else if (state === 'all') {
            items = pendingItems;
          } else if (state === 'changes_requested') {
            items = changesItems;
          } else if (state === 'resolved') {
            items = status ? resolvedItems.filter((i) => i.status === status) : resolvedItems;
          }
          return jsonResponse({ items, nextCursor: null, counts });
        }

        if (
          url.pathname === `/api/v1/admin/submissions/${mockAdminSubmissionDetailOs.submission.id}`
        ) {
          return jsonResponse(mockAdminSubmissionDetailOs);
        }
        if (
          url.pathname ===
          `/api/v1/admin/submissions/${mockAdminSubmissionDetailFaqChanges.submission.id}`
        ) {
          return jsonResponse(mockAdminSubmissionDetailFaqChanges);
        }
        if (
          url.pathname ===
          `/api/v1/admin/submissions/${mockAdminSubmissionDetailDmApproved.submission.id}`
        ) {
          return jsonResponse(mockAdminSubmissionDetailDmApproved);
        }
        if (url.pathname.endsWith('/comments') && init?.method === 'POST') {
          const id = url.pathname.split('/')[5] ?? '';
          const body = JSON.parse(String(init.body ?? '{}'));
          postedComments.push({ id, body });
          return jsonResponse(
            {
              review: {
                action: 'comment',
                revisionNo: body.revisionNo,
                reviewer: '周明远',
                noteToAuthor: null,
                internalNote: body.internalNote,
                createdAt: '2026-10-18T08:00:00.000Z',
              },
            },
            201,
          );
        }
        return jsonResponse({ error: { code: 'not_found', message: url.pathname } }, 404);
      }),
    );

    const wrapper = mount(ReviewItemView, {
      props: { mode: 'queue' },
      attachTo: document.body,
    });
    await flushPromises();
    await nextTick();

    // Top pending stat strictly reflects pendingTotal (6), NOT 6 + 1 + 1 = 8
    expect(wrapper.get('.scs-admin-toolbar__stat').text()).toContain('待审 6 条');

    const scopeButtons = wrapper.findAll('.scs-admin-scope-btn');
    expect(scopeButtons.map((b) => b.text().replace(/\s+/g, '').trim())).toEqual([
      '待审核5',
      '我认领1',
      '待修改1',
      '已处理1',
    ]);

    // Switch to 待修改 (changes_requested)
    await scopeButtons[2]!.trigger('click');
    await flushPromises();
    await nextTick();

    expect(seenQueueQueries).toContain('?state=changes_requested');
    // Top pending count stays strictly isolated at 6!
    expect(wrapper.get('.scs-admin-toolbar__stat').text()).toContain('待审 6 条');
    expect(wrapper.text()).toContain('C 语言程序设计上机环境遇到中文路径编译报错如何解决');
    expect(wrapper.text()).toContain('该工单已退回等待投稿人修改重交');
    expect(wrapper.find('.scs-decision-form__trigger-approve').exists()).toBe(false);
    expect(wrapper.find('.scs-decision-form__trigger-internal').exists()).toBe(true);

    // Multiline pre-wrap history note is rendered
    expect(wrapper.get('.scs-review-history').text()).toContain('externalConsole');

    // Reviewer can still append an internal note on a changes_requested ticket
    await wrapper.get('.scs-decision-form__trigger-internal').trigger('click');
    await nextTick();
    const internalTa = wrapper.get('textarea[name="internalNote"]');
    await internalTa.setValue('已私下提醒助教同步更新实验指导书');
    await wrapper.get('.scs-review-drawer__form').trigger('submit');
    await flushPromises();
    await nextTick();

    expect(postedComments).toEqual([
      {
        id: mockAdminSubmissionDetailFaqChanges.submission.id,
        body: {
          revisionNo: 1,
          internalNote: '已私下提醒助教同步更新实验指导书',
        },
      },
    ]);
    expect(wrapper.get('.scs-review-history').text()).toContain('已私下提醒助教同步更新实验指导书');

    // Switch to 已处理 (resolved) -> shows sub-filters & displays VirusTotal + AI prereview + persisted internalNote
    await scopeButtons[3]!.trigger('click');
    await flushPromises();
    await nextTick();

    expect(seenQueueQueries).toContain('?state=resolved');
    expect(wrapper.get('.scs-admin-toolbar__stat').text()).toContain('待审 6 条');
    const subFilterBtns = wrapper.findAll('.scs-admin-subfilter__btn');
    expect(subFilterBtns.map((b) => b.text().trim())).toEqual([
      '全部已审',
      '已通过',
      '未通过',
      '已撤回',
    ]);

    expect(wrapper.text()).toContain('离散数学图论与树章节课后习题详解');
    expect(wrapper.text()).toContain('0/72 报毒');
    expect(wrapper.get('.scs-review-history').text()).toContain(
      '已核对离散数学教材第 7-8 章习题题号无误',
    );

    // Sub-filter click queries status=rejected
    await subFilterBtns[2]!.trigger('click');
    await flushPromises();
    await nextTick();
    expect(seenQueueQueries).toContain('?state=resolved&status=rejected');
    expect(wrapper.text()).toContain('当前筛选条件下暂无匹配工单');

    wrapper.unmount();
  });
});
