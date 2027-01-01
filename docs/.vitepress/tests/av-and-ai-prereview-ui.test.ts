// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSubmissionDetail } from '@scswiki/shared/contracts/admin';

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

import { describeAttachmentAvScan, type AdminAttachmentItem } from '../theme/api/attachment-scan';
import {
  resetSessionStateForTest,
  setAuthenticatedSession,
} from '../theme/app/composables/useSession';
import AiPrereviewCard from '../theme/app/ui/AiPrereviewCard.vue';
import AttachmentList from '../theme/app/ui/AttachmentList.vue';
import ReviewItemView from '../theme/app/views/ReviewItemView.vue';
import { mockAdminQueueResponse, mockAdminSubmissionDetailOs } from '../theme/mock/fixtures/admin';
import { mockReviewerSession } from '../theme/mock/fixtures/auth';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Review console Layer 2 VirusTotal badges/rescan & Layer 3 AI Prereview Card UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/review/');
    resetSessionStateForTest();
    setAuthenticatedSession(mockReviewerSession);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('clearly distinguishes VirusTotal, ClamAV, suspicious, rate-limited/timeout degraded, and unconfigured scan badges', () => {
    const baseAtt: AdminAttachmentItem = {
      id: '77ab4c1e-3d0a-4bb0-8d2f-1c1f8f0b9e10',
      status: 'quarantined',
      fileName: 'os-notes.pdf',
      sizeBytes: 1_048_576,
      rejectCode: null,
      url: null,
      scan: null,
    };

    expect(
      describeAttachmentAvScan({
        ...baseAtt,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'clean',
          entries: null,
          inflatedBytes: null,
          engine: 'virustotal',
          totalEngines: 72,
          malicious: 0,
        },
      }),
    ).toMatchObject({
      compactLabel: 'VirusTotal · 0/72 报毒',
      fullLabel: 'VirusTotal · 0/72 报毒',
      engineLabel: 'VirusTotal API v3',
      tagClass: 'scs-tag--success',
      canRescan: false,
    });

    expect(
      describeAttachmentAvScan({
        ...baseAtt,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'clean',
          entries: null,
          inflatedBytes: null,
          engine: 'clamav',
        },
      }),
    ).toMatchObject({
      compactLabel: 'ClamAV · 0 报毒',
      fullLabel: 'ClamAV · 安全扫描通过',
      engineLabel: 'ClamAV',
      tagClass: 'scs-tag--success',
    });

    expect(
      describeAttachmentAvScan({
        ...baseAtt,
        scan: {
          detectedMime: 'application/zip',
          sha256Verified: true,
          av: 'suspicious',
          entries: 10,
          inflatedBytes: 20480,
          engine: 'virustotal',
          suspicious: 2,
          totalEngines: 71,
        },
      }),
    ).toMatchObject({
      fullLabel: 'VirusTotal · 发现 2 项可疑',
      tagClass: 'scs-tag--warning',
      canRescan: true,
    });

    expect(
      describeAttachmentAvScan({
        ...baseAtt,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'rate_limited',
          entries: null,
          inflatedBytes: null,
          engine: 'virustotal',
        },
      }),
    ).toMatchObject({
      compactLabel: 'VirusTotal · 扫描受限',
      fullLabel: 'VirusTotal · 配额受限降级',
      tagClass: 'scs-tag--warning',
      canRescan: true,
    });

    expect(
      describeAttachmentAvScan({
        ...baseAtt,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'not_configured',
          entries: null,
          inflatedBytes: null,
          engine: 'none',
        },
      }),
    ).toMatchObject({
      fullLabel: '未配置病毒引擎',
      tagClass: 'scs-tag--warning',
      canRescan: true,
    });
  });

  it('triggers POST /admin/attachments/:id/rescan when maintainer clicks 重试扫描 on a degraded attachment', async () => {
    const degradedAtt: AdminAttachmentItem = {
      id: '77ab4c1e-3d0a-4bb0-8d2f-1c1f8f0b9e10',
      status: 'quarantined',
      fileName: 'network-lab.zip',
      sizeBytes: 2_097_152,
      rejectCode: null,
      url: null,
      scan: {
        detectedMime: 'application/zip',
        sha256Verified: true,
        av: 'scan_timeout',
        entries: 9,
        inflatedBytes: 4_194_304,
        engine: 'virustotal',
        error: 'VirusTotal 云端分析等待超时，可点击重试扫描直接命中报告。',
        reportUrl:
          'https://www.virustotal.com/gui/file/9f2c8e1a4b3d5c6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6',
      },
    };

    const rescanCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (
          url.endsWith(`/api/v1/admin/attachments/${degradedAtt.id}/rescan`) &&
          init?.method === 'POST'
        ) {
          rescanCalls.push(url);
          return jsonResponse(
            {
              attachment: {
                ...degradedAtt,
                status: 'uploaded',
                scan: null,
              },
            },
            202,
          );
        }
        return jsonResponse({});
      }),
    );

    const wrapper = mount(AttachmentList, {
      props: { attachments: [degradedAtt] },
    });

    expect(wrapper.text()).toContain('VirusTotal · 扫描超时降级');
    expect(wrapper.text()).toContain('引擎: VirusTotal API v3');
    expect(wrapper.text()).toContain('VirusTotal 报告');
    expect(wrapper.text()).toContain('VirusTotal 云端分析等待超时');

    await wrapper.get('.scs-admin-attachments__rescan-btn').trigger('click');
    await flushPromises();
    await nextTick();

    expect(rescanCalls).toHaveLength(1);
    expect(wrapper.emitted('rescanned')?.[0]?.[0]).toMatchObject({
      id: degradedAtt.id,
      status: 'uploaded',
      scan: null,
    });
    wrapper.unmount();
  });

  it('renders unobtrusive disabled state when AI prereview is off, and renders grouped findings, disclaimer & manual rerun in ReviewItemView', async () => {
    // 1. Disabled state
    const disabledCard = mount(AiPrereviewCard, {
      props: {
        submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01',
        revisionNo: 1,
        aiPrereview: {
          enabled: false,
          status: 'disabled',
          revisionNo: 1,
          model: null,
          report: null,
          staticChecks: null,
          error: null,
          generatedAt: null,
          updatedAt: null,
        },
      },
    });
    expect(disabledCard.text()).toContain('AI 智能预审清单');
    expect(disabledCard.text()).toContain('未开启');
    expect(disabledCard.find('.scs-ai-prereview__rerun-btn').exists()).toBe(false);
    disabledCard.unmount();

    // 2. Full ReviewItemView integration with high/medium findings + rerun button
    let currentDetail: AdminSubmissionDetail = {
      ...structuredClone(mockAdminSubmissionDetailOs),
      warnings: [
        {
          code: 'av_suspicious',
          path: 'attachments.0',
          message: 'VirusTotal 发现可疑特征（0/72 报毒 · 1 项可疑），请重点人工复核附件内容',
        },
      ],
      aiPrereview: {
        enabled: true,
        status: 'completed',
        revisionNo: 2,
        model: 'gemini-3.5-flash-lite',
        generatedAt: '2026-12-28T06:30:00.000Z',
        updatedAt: '2026-12-28T06:30:00.000Z',
        error: null,
        report: {
          riskLevel: 'high',
          summary:
            '检测到压缩包内存在 1 处相对路径死链，且附录包含疑似未脱敏个人邮箱，请重点人工复核。',
          findings: [
            {
              severity: 'high',
              category: 'privacy',
              location: 'notes.zip:appendix.html',
              detail: '附录页脚出现非保留域名个人邮箱 li***@stu.cwnu.edu.cn',
              suggestion: '退回请投稿同学移除私人邮箱或替换为 .example 占位符',
            },
            {
              severity: 'medium',
              category: 'broken_link',
              location: 'notes.zip:index.html',
              detail: '链接 chapter3.html 在压缩包内不存在',
              suggestion: '核对压缩包打包目录完整性',
            },
          ],
        },
        staticChecks: {
          archiveEntries: 8,
          htmlPages: 3,
          markdownFiles: 1,
          declaredPageCounts: [4],
          pageCountMismatch: '正文声明页面数为 4，但 ZIP 压缩包内实际包含 3 个 HTML 页面。',
          brokenRelativeLinks: [{ sourceFile: 'notes.zip:index.html', target: 'chapter3.html' }],
          externalDomains: [{ domain: 'cwnu.edu.cn', count: 2 }],
          nonReservedEmails: [
            {
              location: 'notes.zip:appendix.html',
              maskedEmail: 'li***@stu.cwnu.edu.cn',
              domain: 'stu.cwnu.edu.cn',
            },
          ],
          sensitivePatterns: [],
          imageCount: 2,
          exifImageCount: 1,
          gpsImageCount: 0,
          exifImages: [{ location: 'notes.zip:img/board.jpg', hasGps: false, tags: ['Make'] }],
          sampledImages: 2,
          promptInjectionSuspected: false,
        },
      },
    };

    let rerunTriggered = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/admin/queue') {
          return jsonResponse(mockAdminQueueResponse);
        }
        if (
          url.pathname === `/api/v1/admin/submissions/${currentDetail.submission.id}` &&
          (!init?.method || init.method === 'GET')
        ) {
          return jsonResponse(currentDetail);
        }
        if (
          url.pathname ===
            `/api/v1/admin/submissions/${currentDetail.submission.id}/ai-prereview` &&
          init?.method === 'POST'
        ) {
          rerunTriggered += 1;
          const nextState: NonNullable<AdminSubmissionDetail['aiPrereview']> = {
            ...currentDetail.aiPrereview!,
            status: 'pending',
            report: null,
          };
          currentDetail = { ...currentDetail, aiPrereview: nextState };
          return jsonResponse({ aiPrereview: nextState }, 202);
        }
        return jsonResponse({ ok: true });
      }),
    );

    const view = mount(ReviewItemView, { props: { mode: 'queue' } });
    await flushPromises();
    await nextTick();

    expect(view.text()).toContain('安全警示 · 病毒引擎发现可疑特征');
    expect(view.text()).toContain('VirusTotal · 0/72 报毒');
    expect(view.text()).toContain('AI 智能预审清单');
    expect(view.text()).toContain('高风险 · 请严密人工复核');
    expect(view.text()).toContain('gemini-3.5-flash-lite');
    expect(view.text()).toContain('高危核查项（1）');
    expect(view.text()).toContain('中风险核查项（1）');
    expect(view.text()).toContain('附录页脚出现非保留域名个人邮箱');
    expect(view.text()).toContain('AI 辅助预审仅供参考，最终请由维护者人工核验');

    // Trigger manual rerun
    await view.get('.scs-ai-prereview__rerun-btn').trigger('click');
    await flushPromises();
    await nextTick();

    expect(rerunTriggered).toBe(1);
    expect(view.text()).toContain('已提交异步 AI 重新预审任务');
    expect(view.text()).toContain('正在异步预审分析…');

    view.unmount();
  });
});
