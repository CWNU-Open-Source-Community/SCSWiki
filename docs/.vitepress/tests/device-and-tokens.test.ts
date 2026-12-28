// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../theme/api/base', () => ({
  apiBase: 'https://api.scswiki.local',
  apiEnabled: true,
  apiMock: false,
  apiAvailable: true,
  withSiteBase: (path: string) => path,
}));

import {
  channelBadge,
  clearPendingDeviceCode,
  consumeUrlDeviceCode,
  DEVICE_CODE_STORAGE_KEY,
  DEVICE_CODE_TTL_MS,
  formatClientSummary,
  formatUserCode,
  normalizeUserCode,
  readPendingDeviceCode,
  savePendingDeviceCode,
} from '../theme/api/tokens';
import {
  resetSessionStateForTest,
  setAuthenticatedSession,
} from '../theme/app/composables/useSession';
import AccessTokenPanel from '../theme/app/ui/AccessTokenPanel.vue';
import McpSetupPanel from '../theme/app/ui/McpSetupPanel.vue';
import DeviceAuthView from '../theme/app/views/DeviceAuthView.vue';
import { mockStudentSession, mockStudentUser } from '../theme/mock/fixtures/auth';
import {
  MOCK_DEVICE_CODE_VALID,
  mockCreateTokenResponse,
  mockDeviceInspectValid,
  mockSamplePlaintextToken,
  mockTokensResponse,
} from '../theme/mock/fixtures/tokens';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('device code sessionStorage security, channelBadge, McpSetupPanel & AccessTokenPanel memory hygiene', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSessionStateForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('normalizes user codes, strips ?code= via history.replaceState, and enforces 10-minute sessionStorage TTL', () => {
    expect(normalizeUserCode('wdjb-mjht')).toBe('WDJBMJHT');
    expect(normalizeUserCode(' k7qm 3xwp ')).toBe('K7QM3XWP');
    expect(normalizeUserCode('0000-1111')).toBeNull();
    expect(normalizeUserCode('ABCD-EFG')).toBeNull();
    expect(formatUserCode('wdjb mjht')).toBe('WDJB-MJHT');

    expect(
      formatClientSummary({
        name: 'scswiki',
        version: '0.1.0',
        os: 'macos',
      }),
    ).toBe('scswiki 0.1.0 · macOS');

    window.history.replaceState({}, '', '/account/device?code=KKKK-KKKK&from=cli#top');
    const consumed = consumeUrlDeviceCode(window);
    expect(consumed).toEqual({ hadParam: true, rawCode: 'KKKK-KKKK' });
    expect(window.location.search).toBe('?from=cli');
    expect(window.location.hash).toBe('#top');

    const t0 = 1_700_000_000_000;
    expect(savePendingDeviceCode('kkkk-kkkk', t0)).toBe('KKKKKKKK');
    expect(readPendingDeviceCode(t0 + DEVICE_CODE_TTL_MS - 1)).toBe('KKKKKKKK');

    // Past 10 minutes: must return null and purge sessionStorage
    expect(readPendingDeviceCode(t0 + DEVICE_CODE_TTL_MS + 1)).toBeNull();
    expect(window.sessionStorage.getItem(DEVICE_CODE_STORAGE_KEY)).toBeNull();

    savePendingDeviceCode('NNNN-NNNN', t0);
    clearPendingDeviceCode();
    expect(readPendingDeviceCode(t0)).toBeNull();
  });

  it('maps channelBadge strictly for cli and mcp while returning null for web and undefined', () => {
    expect(channelBadge('cli')).toEqual({
      label: '[CLI]',
      hint: '通过命令行工具提交或修改',
    });
    expect(channelBadge('mcp')).toEqual({
      label: '[MCP]',
      hint: '经 AI 助手提交或修改，请重点核对事实与来源',
    });
    expect(channelBadge('web')).toBeNull();
    expect(channelBadge(undefined)).toBeNull();
    expect(channelBadge(null)).toBeNull();
  });

  it('renders McpSetupPanel v03 two-step structure: 4 setup tabs (-s user, login-first, zero token leak, SKILL.md link + one-click AI install prompt button) and 5 copyable prompt scenarios', async () => {
    const clipboardSpy = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    const wrapper = mount(McpSetupPanel);
    expect(wrapper.text()).toContain('1. 安装与登录（只需一次）');
    expect(wrapper.text()).toContain('2. 提示词示例（直接复制发给 AI）');

    // Section 1: 4 client setup tabs
    const setupTabs = wrapper.findAll('.scs-mcp-tablist [role="tab"]');
    expect(setupTabs).toHaveLength(4);

    // Claude Code tab must include -s user global scope
    expect(wrapper.text()).toContain(
      'claude mcp add -s user --transport stdio scswiki -- npx -y scswiki mcp',
    );

    for (const tab of setupTabs) {
      await tab.trigger('click');
      await nextTick();
      const visibleText = wrapper.text();
      expect(visibleText).toContain('npx -y scswiki login');
      expect(visibleText).not.toContain('scs_pat_');
    }

    // Check Windows cmd /c toggle & Cherry Studio helper note in JSON tab
    await setupTabs[2]!.trigger('click');
    await nextTick();
    expect(wrapper.text()).toContain('Cherry Studio');
    const winToggle = wrapper.get('.scs-mcp-win-toggle');
    await winToggle.trigger('click');
    await nextTick();
    expect(wrapper.text()).toContain('"command": "cmd"');
    expect(wrapper.text()).toContain('"/c"');

    // Compact single-row SKILL.md link + Klein-blue secondary emphasis AI install prompt button
    const skillLink = wrapper.get('.scs-mcp-skill__link');
    expect(skillLink.text()).toContain('给 AI 助手的安装与投稿说明（SKILL.md）');
    expect(skillLink.attributes('href')).toBe('/skills/scswiki-contribute/SKILL.md');

    const skillCopyBtn = wrapper.get('.scs-mcp-skill__btn');
    expect(skillCopyBtn.classes()).toContain('scs-mcp-copy-btn--brand');
    expect(skillCopyBtn.text()).toBe('复制 AI 安装提示词');
    await skillCopyBtn.trigger('click');
    await flushPromises();
    expect(skillCopyBtn.text()).toBe('已复制安装提示词');
    expect(wrapper.get('[role="status"]').attributes('aria-live')).toBe('polite');
    expect(wrapper.get('[role="status"]').text()).toContain('已复制安装提示词');
    expect(clipboardSpy).toHaveBeenLastCalledWith(
      '请参照 https://scswiki.com/skills/scswiki-contribute/SKILL.md 文件将 SCSWiki MCP 服务和投稿技能安装到本电脑，并引导我完成登录授权。',
    );

    // Section 2: 5 scenario prompt pills/tabs + keyboard arrow navigation + copy button + guide link
    const promptTabs = wrapper.findAll('.scs-mcp-prompt-tablist [role="tab"]');
    expect(promptTabs.map((t) => t.text())).toEqual([
      '传课程资料',
      '页面纠错',
      '写办事指南',
      '添竞赛活动',
      '按意见重交',
    ]);

    const expectedSnippets = [
      '~/Desktop/操作系统期末考点.pdf',
      '搜索「新生作息生活」页面并读取最新原文',
      '计算机学院缓考申请流程',
      'https://compiler.educg.net/',
      'changes_requested',
    ];

    for (let i = 0; i < promptTabs.length; i += 1) {
      await promptTabs[i]!.trigger('click');
      await nextTick();
      const visiblePromptCard = wrapper
        .findAll('.scs-mcp-prompt-card')
        .find((card) => !(card.element.parentElement as HTMLElement | null)?.hidden);
      expect(visiblePromptCard).toBeDefined();
      expect(visiblePromptCard!.text()).toContain(expectedSnippets[i]!);
      expect(visiblePromptCard!.text()).not.toContain('scs_pat_');

      const promptCopyBtn = visiblePromptCard!.get('.scs-mcp-copy-btn--brand');
      expect(promptCopyBtn.text()).toBe('复制提示词');
      await promptCopyBtn.trigger('click');
      await flushPromises();
      expect(promptCopyBtn.text()).toBe('已复制');
      expect(clipboardSpy).toHaveBeenLastCalledWith(expect.stringContaining(expectedSnippets[i]!));
    }

    // Keyboard ArrowRight wraps from last (index 4) back to first (index 0)
    await promptTabs[4]!.trigger('keydown', { key: 'ArrowRight' });
    await nextTick();
    expect(promptTabs[0]!.attributes('aria-selected')).toBe('true');

    expect(wrapper.text()).toContain('AI 会先查重校验并展示预览，经你确认无隐私后才正式送审');
    const guideLink = wrapper.get('.scs-mcp-prompt-foot__link');
    expect(guideLink.text()).toContain('查看完整图文教程');
    expect(guideLink.attributes('href')).toBe('/about/contribute#使用-ai-助手或命令行快速投稿');

    wrapper.unmount();
  });

  it('shows calm rollout notice on GET /me/tokens 404 (F3) instead of an error', async () => {
    setAuthenticatedSession({
      csrfToken: mockStudentSession.csrfToken,
      user: mockStudentUser,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ error: { code: 'not_found', message: 'Not Found' } }, 404),
      ),
    );

    const wrapper = mount(AccessTokenPanel);
    await flushPromises();
    await nextTick();

    expect(wrapper.text()).toContain('该功能正在上线，请稍后再来。');
    expect(wrapper.text()).toContain(
      '直接复制安装提示词发给 AI 自动配置，或在终端运行下方命令手动接入。',
    );
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('lists every page of tokens, so an old active token can still be revoked', async () => {
    setAuthenticatedSession({ csrfToken: mockStudentSession.csrfToken, user: mockStudentUser });
    const [active] = mockTokensResponse.items.filter((item) => item.status === 'active');
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).searchParams.get('cursor') === 'next'
        ? jsonResponse({ ...mockTokensResponse, items: [{ ...active, name: '第二页令牌' }] })
        : jsonResponse({ ...mockTokensResponse, items: [], nextCursor: 'next' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(AccessTokenPanel);
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[aria-label="撤销 第二页令牌"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('keeps the device code after token_limit, which is not a decision', async () => {
    setAuthenticatedSession({ csrfToken: mockStudentSession.csrfToken, user: mockStudentUser });
    savePendingDeviceCode(MOCK_DEVICE_CODE_VALID);
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith('/inspect')
          ? jsonResponse(mockDeviceInspectValid)
          : jsonResponse({ error: { code: 'token_limit', message: '令牌已达上限。' } }, 409),
      ),
    );

    const wrapper = mount(DeviceAuthView);
    await flushPromises();
    await wrapper.get('.scs-device-code-confirm input').setValue(true);
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '允许')!
      .trigger('click');
    await flushPromises();
    expect(wrapper.find('[aria-labelledby="scs-device-limit-heading"]').exists()).toBe(true);
    expect(readPendingDeviceCode()).toBe(MOCK_DEVICE_CODE_VALID);
    wrapper.unmount();
  });

  it('holds newly created plaintext token strictly in transient memory and wipes it on close or unmount', async () => {
    setAuthenticatedSession({
      csrfToken: mockStudentSession.csrfToken,
      user: mockStudentUser,
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/me/tokens') && (!init?.method || init.method === 'GET')) {
        return jsonResponse(mockTokensResponse, 200);
      }
      if (url.endsWith('/api/v1/me/tokens') && init?.method === 'POST') {
        return jsonResponse(mockCreateTokenResponse, 201);
      }
      return jsonResponse(mockStudentSession, 200);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(AccessTokenPanel);
    await flushPromises();
    await nextTick();

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '创建令牌')!
      .trigger('click');
    await nextTick();

    await wrapper.get('input[name="tokenName"]').setValue('新建测试令牌');
    await wrapper.get('form.scs-token-create-form').trigger('submit');
    await flushPromises();
    await nextTick();

    const revealInput = wrapper.get('.scs-token-reveal__input');
    expect((revealInput.element as HTMLInputElement).value).toBe(mockSamplePlaintextToken);
    expect(wrapper.text()).toContain('关闭后无法再次查看');

    // Verify plaintext never touches localStorage, sessionStorage, or URL
    expect(JSON.stringify(window.localStorage)).not.toContain('scs_pat_');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('scs_pat_');
    expect(window.location.href).not.toContain('scs_pat_');

    // Closing immediately wipes the plaintext from DOM
    await wrapper.get('.scs-token-reveal__close').trigger('click');
    await nextTick();
    expect(wrapper.find('.scs-token-reveal').exists()).toBe(false);
    expect(wrapper.html()).not.toContain(mockSamplePlaintextToken);

    // Re-create once more and verify unmount wipes component state too
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '创建令牌')!
      .trigger('click');
    await nextTick();
    await wrapper.get('input[name="tokenName"]').setValue('卸载清理测试');
    await wrapper.get('form.scs-token-create-form').trigger('submit');
    await flushPromises();
    await nextTick();
    expect(wrapper.find('.scs-token-reveal').exists()).toBe(true);

    wrapper.unmount();
    expect(JSON.stringify(window.localStorage)).not.toContain('scs_pat_');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('scs_pat_');
  });
});
