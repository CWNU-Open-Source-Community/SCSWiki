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
  approveRequestSchema,
  reviewCommentRequestSchema,
  reviewNoteRequestSchema,
} from '@scswiki/shared/contracts/admin';
import {
  resetSessionStateForTest,
  setAuthenticatedSession,
} from '../theme/app/composables/useSession';
import DecisionForm from '../theme/app/ui/DecisionForm.vue';
import FormShell from '../theme/app/ui/FormShell.vue';
import FormTypeTabs from '../theme/app/ui/FormTypeTabs.vue';
import SyncPanel from '../theme/app/ui/SyncPanel.vue';
import ContributionView from '../theme/app/views/ContributionView.vue';
import ContributionsView from '../theme/app/views/ContributionsView.vue';
import HubView from '../theme/app/views/HubView.vue';
import ReviewItemView from '../theme/app/views/ReviewItemView.vue';
import {
  mockAdminQueueResponse,
  mockAdminSubmissionDetailConflict,
  mockAdminSubmissionDetailOs,
  mockAdminSubmissionDetailQuickFix,
  mockAdminSubmissionDetailRevision,
} from '../theme/mock/fixtures/admin';
import { mockReviewerSession, mockStudentSession } from '../theme/mock/fixtures/auth';
import {
  mockContributionsResponse,
  mockNotificationsResponse,
} from '../theme/mock/fixtures/profile';
import { mockSubmissionsDetailList } from '../theme/mock/fixtures/submissions';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('review console slim action bar, non-blocking drawer & multiline feedback preservation', () => {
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

  it('preserves multiline newlines in shared admin review Zod schemas', () => {
    const multilineNote =
      '1. 版权核对：请补充授权依据。\n2. 隐私核对：请移除联系方式。\n\n感谢配合！';
    expect(
      reviewNoteRequestSchema.parse({ revisionNo: 1, noteToAuthor: `  ${multilineNote}  ` })
        .noteToAuthor,
    ).toBe(multilineNote);
    expect(
      approveRequestSchema.parse({
        revisionNo: 1,
        points: 40,
        pointReason: 'course_material',
        noteToAuthor: multilineNote,
      }).noteToAuthor,
    ).toBe(multilineNote);
    expect(
      reviewCommentRequestSchema.parse({ revisionNo: 1, internalNote: multilineNote }).internalNote,
    ).toBe(multilineNote);
  });

  it('keeps bottom action bar slim and splits fields cleanly across approve, requestChanges, reject, and internalNote drawers', async () => {
    setAuthenticatedSession(mockReviewerSession);
    const wrapper = mount(DecisionForm, {
      props: {
        submission: mockAdminSubmissionDetailOs,
        pending: false,
      },
      attachTo: document.body,
    });
    await nextTick();

    // Closed state: sticky bar only shows clean trigger buttons, no inline form inputs/selects
    const bar = wrapper.get('.scs-admin-action-bar');
    expect(bar.find('input, select, textarea').exists()).toBe(false);
    expect(bar.find('.scs-decision-form__trigger-internal').text()).toBe('内部备注');
    expect(bar.find('.scs-decision-form__trigger-changes').text()).toBe('退回修改');
    expect(bar.find('.scs-decision-form__trigger-reject').text()).toBe('直接驳回');
    expect(bar.find('.scs-decision-form__trigger-approve').text()).toBe('审核通过');
    expect(wrapper.find('.scs-review-drawer__form').exists()).toBe(false);

    // 1. Approve drawer: shows publicNames + points + optional multiline textarea; hides quick reject chips & internalNote
    await bar.get('.scs-decision-form__trigger-approve').trigger('click');
    await nextTick();

    const drawer = wrapper.get('dialog.scs-review-drawer');
    expect(drawer.attributes('open')).toBeDefined();
    expect(drawer.find('input[name="publicName"]').exists()).toBe(true);
    expect(drawer.find('select[name="points"]').exists()).toBe(true);
    expect(drawer.find('textarea[name="noteToAuthor"]').exists()).toBe(true);
    expect(drawer.find('.scs-review-drawer__chip').exists()).toBe(false);
    expect(drawer.find('textarea[name="internalNote"]').exists()).toBe(false);
    expect(drawer.get('.scs-decision-form__approve-btn').text()).toContain(
      '确认审核通过（+40 分）',
    );

    // Esc safely closes drawer without submitting
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(wrapper.find('.scs-review-drawer__form').exists()).toBe(false);
    expect(wrapper.emitted('approve')).toBeUndefined();

    // 2. Request changes drawer: hides points & publicNames; shows spacious multiline textarea & quick reason chips
    await bar.get('.scs-decision-form__trigger-changes').trigger('click');
    await nextTick();

    expect(drawer.find('input[name="publicName"]').exists()).toBe(false);
    expect(drawer.find('select[name="points"]').exists()).toBe(false);
    const noteTextarea = drawer.get('textarea[name="noteToAuthor"]');
    expect(Number(noteTextarea.attributes('rows'))).toBeGreaterThanOrEqual(5);

    // Submitting empty note fails validation and keeps form open
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(drawer.find('.scs-review-drawer__alert').text()).toContain('至少 2 个字');
    expect(noteTextarea.attributes('aria-invalid')).toBe('true');
    expect(wrapper.emitted('requestChanges')).toBeUndefined();

    // Clicking quick reason chips appends lines separated by \n without overwriting
    const chips = drawer.findAll('.scs-review-drawer__chip');
    expect(chips.length).toBeGreaterThanOrEqual(4);
    await chips[0]!.trigger('click');
    await chips[1]!.trigger('click');
    await nextTick();

    const appendedValue = (noteTextarea.element as HTMLTextAreaElement).value;
    expect(appendedValue).toContain('版权与肖像权核对');
    expect(appendedValue).toContain('\n- 隐私边界核对');

    // Append custom 3rd line & verify plain Enter does not submit
    const fullMultiline = `${appendedValue}\n3. 请补充课件对应学期与目录说明`;
    await noteTextarea.setValue(fullMultiline);
    await noteTextarea.trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('requestChanges')).toBeUndefined();

    // IME composing Ctrl+Enter does not submit
    await noteTextarea.trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(wrapper.emitted('requestChanges')).toBeUndefined();

    // Switching to internalNote keeps public feedback isolated
    await bar.get('.scs-decision-form__trigger-internal').trigger('click');
    await nextTick();
    expect(drawer.find('textarea[name="noteToAuthor"]').exists()).toBe(false);
    const internalTextarea = drawer.get('textarea[name="internalNote"]');
    expect((internalTextarea.element as HTMLTextAreaElement).value).toBe('');

    const internalMultiline = '核验记录：\n1. 已检查 PDF 清晰度\n2. 待确认版权说明';
    await internalTextarea.setValue(internalMultiline);
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(wrapper.emitted('addComment')).toEqual([[internalMultiline]]);

    // Switching back to requestChanges preserves draft public note and excludes internalNote
    await bar.get('.scs-decision-form__trigger-changes').trigger('click');
    await nextTick();
    expect((drawer.get('textarea[name="noteToAuthor"]').element as HTMLTextAreaElement).value).toBe(
      fullMultiline,
    );

    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(wrapper.emitted('requestChanges')).toEqual([
      [
        {
          revisionNo: 1,
          noteToAuthor: fullMultiline,
        },
      ],
    ]);

    // 3. Reject drawer hides points & publicNames and supports switching to requestChanges
    await bar.get('.scs-decision-form__trigger-reject').trigger('click');
    await nextTick();
    expect(drawer.find('select[name="points"]').exists()).toBe(false);
    expect(drawer.find('input[name="publicName"]').exists()).toBe(false);
    const rejectMultiline = '1. 内容与现有资料完全重复\n2. 未附任何有效授权依据';
    await drawer.get('textarea[name="noteToAuthor"]').setValue(rejectMultiline);
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(wrapper.emitted('reject')).toEqual([
      [
        {
          revisionNo: 1,
          noteToAuthor: rejectMultiline,
        },
      ],
    ]);

    // 4. Approve submit preserves optional multiline note and sends publicNames + points
    await bar.get('.scs-decision-form__trigger-approve').trigger('click');
    await nextTick();
    expect((drawer.get('textarea[name="noteToAuthor"]').element as HTMLTextAreaElement).value).toBe(
      '',
    );
    const approveMultiline = '内容详实：\n- 章节结构清晰\n- 适合期末快速复习';
    await drawer.get('textarea[name="noteToAuthor"]').setValue(approveMultiline);
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(wrapper.emitted('approve')).toEqual([
      [
        {
          revisionNo: 1,
          points: 40,
          pointReason: 'course_material',
          noteToAuthor: approveMultiline,
          publicNames: {
            [mockAdminSubmissionDetailOs.submission.attachments[0]!.id]: 'computer-os-material-1',
          },
        },
      ],
    ]);

    wrapper.unmount();
  });

  it('places conflict resolvedBody and quick_fix controls strictly inside the approve drawer', async () => {
    setAuthenticatedSession(mockReviewerSession);

    // Conflict page_revision
    const conflictWrapper = mount(DecisionForm, {
      props: { submission: mockAdminSubmissionDetailConflict, pending: false },
    });
    expect(conflictWrapper.find('textarea[name="resolvedBody"]').exists()).toBe(false);

    await conflictWrapper.get('.scs-decision-form__trigger-changes').trigger('click');
    await nextTick();
    expect(conflictWrapper.find('textarea[name="resolvedBody"]').exists()).toBe(false);

    await conflictWrapper.get('.scs-decision-form__trigger-approve').trigger('click');
    await nextTick();
    expect(conflictWrapper.find('textarea[name="resolvedBody"]').exists()).toBe(true);
    conflictWrapper.unmount();

    // Quick fix
    const qfWrapper = mount(DecisionForm, {
      props: { submission: mockAdminSubmissionDetailQuickFix, pending: false },
    });
    expect(qfWrapper.find('input[type="checkbox"]').exists()).toBe(false);

    await qfWrapper.get('.scs-decision-form__trigger-reject').trigger('click');
    await nextTick();
    expect(qfWrapper.find('input[type="checkbox"]').exists()).toBe(false);

    await qfWrapper.get('.scs-decision-form__trigger-approve').trigger('click');
    await nextTick();
    expect(qfWrapper.find('input[type="checkbox"]').exists()).toBe(true);
    qfWrapper.unmount();
  });

  it('submits multiline internal comments and request-changes in ReviewItemView, keeps drawer open on error, and renders history safely', async () => {
    setAuthenticatedSession(mockReviewerSession);
    const postedBodies: Array<{ path: string; body: unknown }> = [];
    let failFirstRequestChanges = true;

    const historyNoteWithMarkup =
      '1. <b>不要执行HTML</b>：请检查标题格式\n2. 补充来源：<script>alert(1)</script>';
    const detailWithHistory = {
      ...structuredClone(mockAdminSubmissionDetailRevision),
      history: [
        {
          action: 'request_changes' as const,
          revisionNo: 1,
          reviewer: '周明远',
          noteToAuthor: historyNoteWithMarkup,
          createdAt: '2026-10-18T05:45:00.000Z',
        },
      ],
    };

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/admin/queue') {
        return jsonResponse({
          items: mockAdminQueueResponse.items.filter(
            (i) => i.id === mockAdminSubmissionDetailRevision.submission.id,
          ),
          nextCursor: null,
        });
      }
      if (url.pathname === `/api/v1/admin/submissions/${detailWithHistory.submission.id}`) {
        return jsonResponse(detailWithHistory);
      }
      if (url.pathname.endsWith('/claim') && init?.method === 'POST') {
        return jsonResponse({
          claim: {
            reviewer: '周明远',
            expiresAt: '2026-10-18T07:30:00.000Z',
            isMine: true,
          },
        });
      }
      if (url.pathname.endsWith('/comments') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          revisionNo: number;
          internalNote: string;
        };
        postedBodies.push({ path: url.pathname, body });
        return jsonResponse(
          {
            review: {
              action: 'comment',
              revisionNo: body.revisionNo,
              reviewer: '周明远',
              noteToAuthor: null,
              internalNote: body.internalNote,
              createdAt: '2026-10-18T06:10:00.000Z',
            },
          },
          201,
        );
      }
      if (url.pathname.endsWith('/request-changes') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        postedBodies.push({ path: url.pathname, body });
        if (failFirstRequestChanges) {
          failFirstRequestChanges = false;
          return jsonResponse(
            { error: { code: 'internal_error', message: '服务暂时繁忙，请重试' } },
            500,
          );
        }
        return jsonResponse({
          submission: {
            id: detailWithHistory.submission.id,
            status: 'changes_requested',
            awardedPoints: null,
            gitSyncStatus: 'not_required',
          },
        });
      }
      return jsonResponse({ items: [], nextCursor: null });
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(ReviewItemView, { props: { mode: 'queue' } });
    await flushPromises();
    await nextTick();

    // Existing history renders verbatim multiline text with zero HTML execution
    const historyBody = wrapper.get('.scs-review-history__note-body');
    expect(historyBody.text()).toBe(historyNoteWithMarkup);
    expect(historyBody.find('script').exists()).toBe(false);
    expect(historyBody.find('b').exists()).toBe(false);

    // 1. Add multiline internal note via drawer
    await wrapper.get('.scs-decision-form__trigger-internal').trigger('click');
    await nextTick();
    expect(wrapper.find('.scs-review-detail.is-drawer-open').exists()).toBe(true);

    const internalMulti = '内部核对：\n- 已比对教务处公告\n- 建议要求作者补全时间节点';
    await wrapper
      .get('dialog.scs-review-drawer textarea[name="internalNote"]')
      .setValue(internalMulti);
    await wrapper.get('.scs-review-drawer__form').trigger('submit');
    await flushPromises();
    await nextTick();

    expect(postedBodies[0]?.body).toEqual({ revisionNo: 1, internalNote: internalMulti });
    expect(wrapper.find('.scs-review-drawer__form').exists()).toBe(false);
    const allNoteBodies = wrapper.findAll('.scs-review-history__note-body');
    expect(allNoteBodies.at(-1)?.text()).toBe(internalMulti);

    // 2. Request changes with multiline note -> first attempt fails -> drawer stays open & keeps text
    await wrapper.get('.scs-decision-form__trigger-changes').trigger('click');
    await nextTick();
    const publicMulti =
      '请按以下两点补充修改：\n1. 补充 2026 年通知原文发布日期\n2. 核对笔试与面试占比';
    await wrapper
      .get('dialog.scs-review-drawer textarea[name="noteToAuthor"]')
      .setValue(publicMulti);
    await wrapper.get('.scs-review-drawer__form').trigger('submit');
    await flushPromises();
    await nextTick();

    // Drawer remains open with error and text preserved on server error
    expect(wrapper.find('.scs-review-drawer__form').exists()).toBe(true);
    expect(wrapper.find('.scs-review-drawer__alert').text()).toBeTruthy();
    expect(
      (
        wrapper.get('dialog.scs-review-drawer textarea[name="noteToAuthor"]')
          .element as HTMLTextAreaElement
      ).value,
    ).toBe(publicMulti);

    // Second attempt succeeds -> drawer closes
    await wrapper.get('.scs-review-drawer__form').trigger('submit');
    await flushPromises();
    await nextTick();

    expect(postedBodies.at(-1)?.body).toEqual({
      revisionNo: 1,
      noteToAuthor: publicMulti,
    });
    expect(wrapper.find('.scs-review-drawer__form').exists()).toBe(false);

    wrapper.unmount();
  });

  it('renders multiline noteToAuthor verbatim without XSS on contributor detail and notifications views', async () => {
    setAuthenticatedSession(mockStudentSession);
    const multilineFeedback =
      '请补充以下两项：\n1. 补全 <b>MinGW</b> 安装截图来源说明\n2. 移除个人群号 <script>x()</script>';

    const subWithMulti = {
      ...structuredClone(mockSubmissionsDetailList[6]!),
      status: 'changes_requested' as const,
      latestReview: {
        action: 'request_changes' as const,
        noteToAuthor: multilineFeedback,
        createdAt: '2026-10-18T08:00:00.000Z',
      },
    };
    const notifWithMulti = {
      ...structuredClone(mockNotificationsResponse),
      items: [
        {
          ...structuredClone(mockNotificationsResponse.items[1]!),
          payload: {
            submissionId: subWithMulti.id,
            title: subWithMulti.title,
            noteToAuthor: multilineFeedback,
          },
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === `/api/v1/submissions/${subWithMulti.id}`) {
          return jsonResponse(subWithMulti);
        }
        if (url.pathname === '/api/v1/me/contributions') {
          return jsonResponse(mockContributionsResponse);
        }
        if (url.pathname === '/api/v1/me/notifications') {
          return jsonResponse(notifWithMulti);
        }
        if (url.pathname === '/api/v1/submissions') {
          return jsonResponse({ items: [], nextCursor: null });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    // 1. Contribution detail page (/account/contribution?id=...)
    window.history.replaceState({}, '', `/account/contribution?id=${subWithMulti.id}`);
    const detailWrapper = mount(ContributionView);
    await flushPromises();
    await nextTick();

    const noteEl = detailWrapper.get('.scs-review-note__body');
    expect(noteEl.text()).toBe(multilineFeedback);
    expect(noteEl.find('script').exists()).toBe(false);
    expect(noteEl.find('b').exists()).toBe(false);
    detailWrapper.unmount();

    // 2. Contributions & notifications inbox (/account/contributions)
    window.history.replaceState({}, '', '/account/contributions');
    const listWrapper = mount(ContributionsView);
    await flushPromises();
    await nextTick();

    const notifBody = listWrapper.get('.scs-notif-item__body');
    expect(notifBody.text()).toBe(multilineFeedback);
    expect(notifBody.find('script').exists()).toBe(false);
    listWrapper.unmount();
  });

  it('guides contributors to revise changes_requested tickets in-place across HubView, FormShell, FormTypeTabs, and ContributionsView', async () => {
    setAuthenticatedSession(mockStudentSession);
    const returnedSub = {
      ...structuredClone(mockSubmissionsDetailList[6]!),
      id: '1e755210-38d5-49d9-a5c5-e044b7194ddd',
      type: 'course_material' as const,
      title: '计算机网络期末复习思维导图',
      status: 'changes_requested' as const,
      currentRevisionNo: 1,
      latestReview: {
        action: 'request_changes' as const,
        noteToAuthor: '1. 请补充章节页码说明\n2. 请确认思维导图原图清晰度',
        createdAt: '2026-12-30T10:00:00.000Z',
      },
    };
    const { payload: _omitted, ...returnedListItem } = returnedSub;

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/submissions') {
          return jsonResponse({ items: [returnedListItem], nextCursor: null });
        }
        if (url.pathname === '/api/v1/me/contributions') {
          return jsonResponse(mockContributionsResponse);
        }
        if (url.pathname === '/api/v1/me/notifications') {
          return jsonResponse({
            items: [
              {
                id: '550e8400-e29b-41d4-a716-446655440099',
                kind: 'submission.changes_requested',
                payload: {
                  submissionId: returnedSub.id,
                  type: 'course_material',
                  title: returnedSub.title,
                  noteToAuthor: returnedSub.latestReview.noteToAuthor,
                },
                readAt: null,
                createdAt: '2026-12-30T10:00:00.000Z',
              },
            ],
            nextCursor: null,
            unreadCount: 1,
          });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    // 1. HubView hoists prominent amber callout above cards with direct edit link
    window.history.replaceState({}, '', '/contribute/');
    const hubWrapper = mount(HubView);
    await flushPromises();
    await nextTick();
    const hubCallout = hubWrapper.get('.scs-hub-changes-callout');
    expect(hubCallout.text()).toContain('#SUB-194DDD');
    expect(hubCallout.get('a.scs-hub-changes-callout__cta').attributes('href')).toBe(
      `/contribute/material?draft=${returnedSub.id}`,
    );
    hubWrapper.unmount();

    // 2. ContributionsView notification card includes direct "按意见修改重交 →" primary link
    window.history.replaceState({}, '', '/account/contributions');
    const contribWrapper = mount(ContributionsView);
    await flushPromises();
    await nextTick();
    const primaryEditLink = contribWrapper.get('a.scs-notif-edit-cta');
    expect(primaryEditLink.text()).toContain('按意见修改重交');
    expect(primaryEditLink.attributes('href')).toBe(`/contribute/material?draft=${returnedSub.id}`);
    contribWrapper.unmount();

    // 3. FormShell without ?draft= warns about open changes_requested tickets with 1-click deep link
    window.history.replaceState({}, '', '/contribute/material');
    const blankShell = mount(FormShell, {
      props: {
        type: 'course_material',
        title: '补充课程资料',
        saveState: 'idle',
        busy: false,
        errors: {},
        restored: false,
        remoteDetail: null,
      },
    });
    await flushPromises();
    await nextTick();
    const openChangesBanner = blankShell.get('.scs-form-shell__open-changes');
    expect(openChangesBanner.text()).toContain('#SUB-194DDD');
    expect(openChangesBanner.get('a.scs-form-shell__open-changes-cta').attributes('href')).toBe(
      `/contribute/material?draft=${returnedSub.id}`,
    );
    blankShell.unmount();

    // 4. FormShell with active changes_requested ?draft= renders noteToAuthor checklist & "提交修改（更新原工单）"
    window.history.replaceState({}, '', `/contribute/material?draft=${returnedSub.id}`);
    const editShell = mount(FormShell, {
      props: {
        type: 'course_material',
        title: '补充课程资料',
        saveState: 'saved-remote',
        busy: false,
        errors: {},
        restored: false,
        remoteDetail: returnedSub,
      },
    });
    await nextTick();
    const revBanner = editShell.get('.scs-form-shell__revision-banner');
    expect(revBanner.text()).toContain('#SUB-194DDD');
    expect(revBanner.text()).toContain('第 v1 版 → 提交后升为第 v2 版');
    expect(revBanner.text()).toContain('请补充章节页码说明');
    expect(editShell.get('button[type="submit"]').text()).toBe('提交修改（更新原工单）');
    editShell.unmount();

    // 5. FormTypeTabs intercepts tab switch when editing an active changes_requested draft
    const tabsWrapper = mount(FormTypeTabs, {
      props: {
        current: 'course_material',
        activeDraft: returnedSub,
      },
      attachTo: document.body,
    });
    const eventTab = tabsWrapper.findAll('a.scs-form-tabs__item')[1]!;
    await eventTab.trigger('click');
    await nextTick();
    const guardDialog = tabsWrapper.get('dialog.scs-form-tabs__dialog');
    expect(guardDialog.attributes('open')).toBeDefined();
    expect(guardDialog.text()).toContain('#SUB-194DDD');
    tabsWrapper.unmount();
  });

  it('supports maintainer supersede drawer on changes_requested tickets, duplicate author alert, and SyncPanel runtime interval badges', async () => {
    setAuthenticatedSession(mockReviewerSession);
    const oldId = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
    const newId = '8fa0472e-38d5-49d9-a5c5-e044b7194eee';

    // 1. DecisionForm on a changes_requested submission exposes "标记已由新单替代并关闭" drawer & validates optional UUID
    const returnedAdminDetail = {
      ...structuredClone(mockAdminSubmissionDetailOs),
      submission: {
        ...structuredClone(mockAdminSubmissionDetailOs.submission),
        id: oldId,
        status: 'changes_requested' as const,
      },
    };
    const dfWrapper = mount(DecisionForm, {
      props: {
        submission: returnedAdminDetail,
        pending: false,
      },
      attachTo: document.body,
    });
    await nextTick();
    const supersedeBtn = dfWrapper.get('.scs-decision-form__trigger-supersede');
    expect(supersedeBtn.text()).toBe('标记已由新单替代并关闭');
    await supersedeBtn.trigger('click');
    await nextTick();

    const drawer = dfWrapper.get('dialog.scs-review-drawer');
    const idInput = drawer.get('input[name="supersededBySubmissionId"]');
    await idInput.setValue('not-a-uuid');
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(drawer.get('.scs-review-drawer__alert').text()).toContain('UUID');
    expect(dfWrapper.emitted('supersede')).toBeUndefined();

    await idInput.setValue(newId);
    await drawer
      .get('textarea[name="supersedeInternalNote"]')
      .setValue('已由新单过审替代，归档旧单');
    await drawer.get('.scs-review-drawer__form').trigger('submit');
    await nextTick();
    expect(dfWrapper.emitted('supersede')).toEqual([
      [
        {
          supersededBySubmissionId: newId,
          internalNote: '已由新单过审替代，归档旧单',
        },
      ],
    ]);
    dfWrapper.unmount();

    // 2. ReviewItemView renders authorOpenChangesRequested duplicate alert and SyncPanel renders gitSync interval badges
    const newSubmissionWithDupAlert = {
      ...structuredClone(mockAdminSubmissionDetailRevision),
      submission: {
        ...structuredClone(mockAdminSubmissionDetailRevision.submission),
        id: newId,
      },
      authorOpenChangesRequested: [
        {
          id: oldId,
          type: 'course_material' as const,
          title: '计算机网络期末复习思维导图',
          currentRevisionNo: 1,
          updatedAt: '2026-12-30T10:00:00.000Z',
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/admin/queue') {
          return jsonResponse({
            items: [
              {
                ...structuredClone(mockAdminQueueResponse.items[0]!),
                id: newId,
              },
            ],
            nextCursor: null,
          });
        }
        if (url.pathname === `/api/v1/admin/submissions/${newId}`) {
          return jsonResponse(newSubmissionWithDupAlert);
        }
        if (url.pathname === '/api/v1/admin/git-sync') {
          return jsonResponse({
            items: [],
            nextCursor: null,
            gitSync: {
              enabled: true,
              autoMerge: true,
              minIntervalSeconds: 60,
            },
          });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    const reviewWrapper = mount(ReviewItemView, { props: { mode: 'queue' } });
    await flushPromises();
    await nextTick();
    const dupNotice = reviewWrapper.get('.scs-review-open-changes-notice');
    expect(dupNotice.text()).toContain('#SUB-194DDD');
    expect(dupNotice.text()).toContain('计算机网络期末复习思维导图');
    reviewWrapper.unmount();

    const syncWrapper = mount(SyncPanel);
    await flushPromises();
    await nextTick();
    const badges = syncWrapper.get('.scs-sync-panel__runtime-badges');
    expect(badges.text()).toContain('自动同步已启用');
    expect(badges.text()).toContain('约 1 分钟（60s）');
    expect(badges.text()).toContain('PR 检查通过自动合入');
    syncWrapper.unmount();

    // 3. Author-facing ContributionView & ContributionsView display supersede closure note cleanly without stale resubmit banner
    setAuthenticatedSession({
      csrfToken: 'csrf-student-superseded',
      user: {
        id: 'u-stu-1',
        handle: 'linzhixing',
        displayName: '林知行',
        role: 'student',
        avatarUrl: null,
        totalPoints: 185,
        badges: [],
        gitAttribution: 'alias',
        hasPassword: false,
        qqGroupNotifyEnabled: true,
      },
    });

    const supersededAuthorNote =
      '该退回待修改工单已由你的新工单 #SUB-8FA047 替代并归档关闭（无需再次在原单重交，不扣减贡献值）。\n你新提交的工单已进入审核，本旧单已代为归档关闭。';

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === `/api/v1/submissions/${oldId}`) {
          return jsonResponse({
            ...structuredClone(newSubmissionWithDupAlert.submission),
            id: oldId,
            status: 'withdrawn',
            title: '计算机网络期末复习思维导图',
            latestReview: {
              action: 'comment',
              noteToAuthor: supersededAuthorNote,
              createdAt: '2027-01-02T07:00:00.000Z',
            },
          });
        }
        if (url.pathname === '/api/v1/submissions') {
          return jsonResponse({
            items: [
              {
                id: oldId,
                type: 'course_material',
                status: 'withdrawn',
                title: '计算机网络期末复习思维导图',
                creditMode: 'public',
                targetKey: 'computer-network',
                pagePath: '/materials/computer-network',
                currentRevisionNo: 1,
                lockVersion: 4,
                attachments: [],
                awardedPoints: null,
                gitSyncStatus: 'not_required',
                baseState: null,
                latestReview: {
                  action: 'comment',
                  noteToAuthor: supersededAuthorNote,
                  createdAt: '2027-01-02T07:00:00.000Z',
                },
                submittedAt: '2026-10-15T14:00:00.000Z',
                decidedAt: null,
                createdAt: '2026-10-15T13:30:00.000Z',
                updatedAt: '2027-01-02T07:00:00.000Z',
              },
            ],
            nextCursor: null,
          });
        }
        if (url.pathname === '/api/v1/me/contributions') {
          return jsonResponse({
            totalPoints: 185,
            bySemester: [{ semester: '2026-Fall', points: 185 }],
            items: [],
            nextCursor: null,
          });
        }
        if (url.pathname === '/api/v1/me/notifications') {
          return jsonResponse({
            unreadCount: 1,
            items: [
              {
                id: '99112233-4455-4666-8777-8899aabbccdd',
                kind: 'submission.changes_requested',
                payload: {
                  submissionId: oldId,
                  type: 'course_material',
                  revisionNo: 1,
                  title: '计算机网络期末复习思维导图',
                  resolution: 'superseded',
                  supersededBySubmissionId: newId,
                  replacementTicketCode: '#SUB-8FA047',
                  noteToAuthor: supersededAuthorNote,
                },
                readAt: null,
                createdAt: '2027-01-02T07:00:00.000Z',
              },
            ],
            nextCursor: null,
          });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    window.history.replaceState({}, '', `/account/contribution?id=${oldId}`);
    const detailWrapper = mount(ContributionView);
    await flushPromises();
    await nextTick();
    expect(detailWrapper.text()).toContain('已由新工单替代并关闭');
    expect(detailWrapper.text()).toContain('工单关闭说明（已由新单替代）');
    expect(detailWrapper.text()).toContain('你新提交的工单已进入审核，本旧单已代为归档关闭。');
    expect(detailWrapper.text()).not.toContain('请按意见补充后重新提交');
    detailWrapper.unmount();

    window.history.replaceState({}, '', '/account/contributions');
    const inboxWrapper = mount(ContributionsView);
    await flushPromises();
    await nextTick();
    expect(inboxWrapper.text()).toContain(
      '退回工单已由新单替代并关闭：《计算机网络期末复习思维导图》',
    );
    expect(inboxWrapper.text()).toContain('你新提交的工单已进入审核，本旧单已代为归档关闭。');
    expect(inboxWrapper.find('a.scs-notif-edit-cta').exists()).toBe(false);
    inboxWrapper.unmount();

    // 4. End-to-end ReviewItemView supersede submit on /review/?state=changes_requested (#SUB-194DDD) sends valid Idempotency-Key header
    setAuthenticatedSession(mockReviewerSession);
    window.history.replaceState({}, '', '/review/?state=changes_requested');
    let capturedSupersedeIdempotencyKey: string | undefined;
    let capturedSupersedeBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/admin/queue') {
          const isChangesRequested = url.searchParams.get('state') === 'changes_requested';
          return jsonResponse({
            items:
              isChangesRequested && !capturedSupersedeIdempotencyKey
                ? [
                    {
                      id: oldId,
                      type: 'course_material',
                      title: '计算机网络期末复习思维导图',
                      status: 'changes_requested',
                      author: { handle: 'linzhixing', displayName: '林知行' },
                      submittedAt: '2026-12-30T09:00:00.000Z',
                      updatedAt: '2026-12-30T10:00:00.000Z',
                      claim: null,
                      canClaim: false,
                      attachmentCount: 1,
                    },
                  ]
                : [],
            nextCursor: null,
            counts: {
              available: 0,
              mine: 0,
              pendingTotal: 0,
              changesRequested: capturedSupersedeIdempotencyKey ? 0 : 1,
              resolved: capturedSupersedeIdempotencyKey ? 1 : 0,
            },
          });
        }
        if (url.pathname === `/api/v1/admin/submissions/${oldId}`) {
          return jsonResponse(returnedAdminDetail);
        }
        if (url.pathname === `/api/v1/admin/submissions/${oldId}/supersede`) {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          const key = headers['idempotency-key'];
          if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
            return jsonResponse(
              {
                error: {
                  code: 'validation_failed',
                  message: '请提供有效的幂等键。',
                  requestId: '1626b1a3-8157-41a1-b818-7c96d8d46c5b',
                },
              },
              400,
            );
          }
          capturedSupersedeIdempotencyKey = key;
          capturedSupersedeBody = JSON.parse(String(init?.body ?? '{}'));
          return jsonResponse({
            submission: {
              id: oldId,
              status: 'withdrawn',
              awardedPoints: null,
              gitSyncStatus: 'not_required',
            },
          });
        }
        return jsonResponse({ items: [], nextCursor: null });
      }),
    );

    const supersedeFlowWrapper = mount(ReviewItemView, {
      props: { mode: 'queue' },
      attachTo: document.body,
    });
    await flushPromises();
    await nextTick();

    await supersedeFlowWrapper.get('.scs-decision-form__trigger-supersede').trigger('click');
    await nextTick();
    await supersedeFlowWrapper
      .get('dialog.scs-review-drawer input[name="supersededBySubmissionId"]')
      .setValue(newId);
    await supersedeFlowWrapper
      .get('dialog.scs-review-drawer textarea[name="supersedeInternalNote"]')
      .setValue('已由新工单替代过审，归档关闭旧退回单');
    await supersedeFlowWrapper.get('.scs-review-drawer__form').trigger('submit');
    await flushPromises();
    await nextTick();

    expect(capturedSupersedeIdempotencyKey).toBeDefined();
    expect(capturedSupersedeIdempotencyKey!.length).toBeGreaterThanOrEqual(8);
    expect(capturedSupersedeIdempotencyKey!.length).toBeLessThanOrEqual(128);
    expect(capturedSupersedeBody).toEqual({
      supersededBySubmissionId: newId,
      internalNote: '已由新工单替代过审，归档关闭旧退回单',
    });
    expect(supersedeFlowWrapper.text()).not.toContain('请提供有效的幂等键');
    supersedeFlowWrapper.unmount();
  });
});
