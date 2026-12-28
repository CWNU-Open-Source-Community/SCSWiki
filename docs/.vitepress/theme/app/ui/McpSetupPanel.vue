<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from 'vue';
import { withSiteBase } from '../../api/base';

type SetupTabKey = 'claude' | 'codex' | 'json' | 'cli';
type PromptTabKey = 'material' | 'fix' | 'faq' | 'event' | 'revise';

type SetupTabDef = {
  key: SetupTabKey;
  label: string;
};

type PromptScenarioDef = {
  key: PromptTabKey;
  label: string;
  caption: string;
  prompt: string;
};

const TABS: ReadonlyArray<SetupTabDef> = [
  { key: 'claude', label: 'Claude Code' },
  { key: 'codex', label: 'Codex' },
  { key: 'json', label: 'Cursor、Windsurf、Trae、Antigravity' },
  { key: 'cli', label: '命令行' },
];

const PROMPT_SCENARIOS: ReadonlyArray<PromptScenarioDef> = [
  {
    key: 'material',
    label: '传课程资料',
    caption: '示例提示词 · 上传本地 PDF/ZIP（括号处按实际替换）',
    prompt:
      '帮我用 scswiki 向「计算机操作系统」投一份复习资料，文件是 ~/Desktop/操作系统期末考点.pdf（2026-Fall，本人原创整理）。先建草稿并把标题简介和扫描状态发我确认，确认后再提交审核。',
  },
  {
    key: 'fix',
    label: '页面纠错',
    caption: '示例提示词 · 纠错或更新现有词条（自动读源文防冲突）',
    prompt:
      '帮我在 SCSWiki 搜索「新生作息生活」页面并读取最新原文，按学校公开通知（https://...）修正其中的过时信息；先把改前改后的对比发我确认，确认后再提交审核。',
  },
  {
    key: 'faq',
    label: '写办事指南',
    caption: '示例提示词 · 补充经验指南或新生问答 FAQ（不确定处标待核验）',
    prompt:
      '先帮我在 SCSWiki 查重有没有「计算机学院缓考申请流程」；如果没有，按我 2026 秋季学期的亲身办理经验整理一篇指南草稿（记不准的具体天数请标“待核验”），先发我过目。',
  },
  {
    key: 'event',
    label: '添竞赛活动',
    caption: '示例提示词 · 新增学科竞赛或开源活动（附官方链接）',
    prompt:
      '先在 SCSWiki 搜一下有没有「编译系统设计赛（毕昇杯）」；如果没有，参考大赛官网 https://compiler.educg.net/ 拟一份竞赛词条草稿并完成格式校验，先把摘要发我确认。',
  },
  {
    key: 'revise',
    label: '按意见重交',
    caption: '示例提示词 · 查看审核进度并按审核员意见修改重交',
    prompt:
      '帮我用 scswiki 查看我最近的投稿状态；如果有被审核员退回要求修改（changes_requested）的稿件，读出审核意见并按意见帮我改好草稿发我确认。',
  },
];

const LOGIN_CMD = 'npx -y scswiki login';

const CLAUDE_SNIPPET = `${LOGIN_CMD}\nclaude mcp add -s user --transport stdio scswiki -- npx -y scswiki mcp`;
const CODEX_SNIPPET = `${LOGIN_CMD}\ncodex mcp add scswiki -- npx -y scswiki mcp`;
const CLI_SNIPPET = `${LOGIN_CMD}\nnpx -y scswiki search 操作系统\nnpx -y scswiki submit --help`;

const JSON_UNIX = `{
  "mcpServers": {
    "scswiki": {
      "command": "npx",
      "args": ["-y", "scswiki", "mcp"]
    }
  }
}`;

const JSON_WINDOWS = `{
  "mcpServers": {
    "scswiki": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "scswiki", "mcp"]
    }
  }
}`;

const AI_INSTALL_PROMPT =
  '请参照 https://scswiki.com/skills/scswiki-contribute/SKILL.md 文件将 SCSWiki MCP 服务和投稿技能安装到本电脑，并引导我完成登录授权。';

const GUIDE_AI_ANCHOR = '/about/contribute#使用-ai-助手或命令行快速投稿';

const uid = useId();
const activeTab = ref<SetupTabKey>('claude');
const activePrompt = ref<PromptTabKey>('material');
const useWindowsCmd = ref(false);
const tabRefs = ref<Array<HTMLButtonElement | null>>([]);
const promptTabRefs = ref<Array<HTMLButtonElement | null>>([]);

const copiedKey = ref<string | null>(null);
const liveAnnouncement = ref('');
let lastAnnounced = '';
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const activeJsonConfig = computed(() => (useWindowsCmd.value ? JSON_WINDOWS : JSON_UNIX));

function tabId(key: SetupTabKey): string {
  return `scs-mcp-tab-${uid}-${key}`;
}

function panelId(key: SetupTabKey): string {
  return `scs-mcp-panel-${uid}-${key}`;
}

function promptTabId(key: PromptTabKey): string {
  return `scs-mcp-ptab-${uid}-${key}`;
}

function promptPanelId(key: PromptTabKey): string {
  return `scs-mcp-ppanel-${uid}-${key}`;
}

function scrollButtonIntoNearestView(btn: HTMLButtonElement | null, focusBtn: boolean): void {
  if (!btn) return;
  if (focusBtn) {
    btn.focus();
  }
  if (typeof btn.scrollIntoView === 'function') {
    btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function selectTab(key: SetupTabKey, focusTab = false): void {
  activeTab.value = key;
  const idx = TABS.findIndex((item) => item.key === key);
  scrollButtonIntoNearestView(idx >= 0 ? (tabRefs.value[idx] ?? null) : null, focusTab);
}

function selectPrompt(key: PromptTabKey, focusTab = false): void {
  activePrompt.value = key;
  const idx = PROMPT_SCENARIOS.findIndex((item) => item.key === key);
  scrollButtonIntoNearestView(idx >= 0 ? (promptTabRefs.value[idx] ?? null) : null, focusTab);
}

function resolveNextTabIndex(key: string, index: number, total: number): number {
  if (key === 'ArrowRight') return (index + 1) % total;
  if (key === 'ArrowLeft') return (index - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return -1;
}

function handleTabKeydown(event: KeyboardEvent, index: number): void {
  const nextIndex = resolveNextTabIndex(event.key, index, TABS.length);
  if (nextIndex >= 0) {
    event.preventDefault();
    selectTab(TABS[nextIndex]!.key, true);
  }
}

function handlePromptTabKeydown(event: KeyboardEvent, index: number): void {
  const nextIndex = resolveNextTabIndex(event.key, index, PROMPT_SCENARIOS.length);
  if (nextIndex >= 0) {
    event.preventDefault();
    selectPrompt(PROMPT_SCENARIOS[nextIndex]!.key, true);
  }
}

function clearCopyTimer(): void {
  if (copyTimer) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
}

function legacyCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const prev = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.top = '0';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(field);
    prev?.focus?.({ preventScroll: true });
  }
}

async function copySnippet(key: string, text: string, label: string): Promise<void> {
  clearCopyTimer();
  let ok = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    } else {
      ok = legacyCopyText(text);
    }
  } catch {
    ok = legacyCopyText(text);
  }

  copiedKey.value = ok ? key : null;
  let msg = ok ? `已复制${label}` : `复制${label}失败，请手动选中复制`;
  if (msg === lastAnnounced) {
    msg += '\u00A0';
  }
  lastAnnounced = msg;
  liveAnnouncement.value = msg;

  copyTimer = setTimeout(() => {
    copiedKey.value = null;
    liveAnnouncement.value = '';
  }, 2_200);
}

onBeforeUnmount(() => {
  clearCopyTimer();
});
</script>

<template>
  <div class="scs-mcp-setup">
    <!-- Section 1: One-time Install & Login -->
    <div class="scs-mcp-step">
      <h3 class="scs-mcp-step__title">1. 安装与登录（只需一次）</h3>

      <div class="scs-mcp-tablist" role="tablist" aria-label="AI 工具与命令行配置方式">
        <button
          v-for="(tab, idx) in TABS"
          :id="tabId(tab.key)"
          :key="tab.key"
          :ref="
            (el) => {
              tabRefs[idx] = el as HTMLButtonElement | null;
            }
          "
          type="button"
          role="tab"
          class="scs-mcp-tab"
          :aria-selected="activeTab === tab.key ? 'true' : 'false'"
          :tabindex="activeTab === tab.key ? 0 : -1"
          @click="selectTab(tab.key)"
          @keydown="handleTabKeydown($event, idx)"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- Tab 1: Claude Code -->
      <div
        :id="panelId('claude')"
        role="tabpanel"
        :aria-labelledby="tabId('claude')"
        :hidden="activeTab !== 'claude' ? true : undefined"
      >
        <div class="scs-mcp-panel">
          <div class="scs-mcp-code-block">
            <div class="scs-mcp-code-block__bar">
              <span class="scs-mcp-code-block__caption">终端登录并添加全局 MCP 服务</span>
              <button
                type="button"
                class="scs-mcp-copy-btn"
                @click="copySnippet('claude', CLAUDE_SNIPPET, ' Claude Code 配置命令')"
              >
                {{ copiedKey === 'claude' ? '已复制' : '复制' }}
              </button>
            </div>
            <pre
              class="scs-mcp-pre scs-mono"
              tabindex="0"
              role="region"
              aria-label="Claude Code 配置命令"
            ><code>{{ CLAUDE_SNIPPET }}</code></pre>
          </div>
        </div>
      </div>

      <!-- Tab 2: Codex -->
      <div
        :id="panelId('codex')"
        role="tabpanel"
        :aria-labelledby="tabId('codex')"
        :hidden="activeTab !== 'codex' ? true : undefined"
      >
        <div class="scs-mcp-panel">
          <div class="scs-mcp-code-block">
            <div class="scs-mcp-code-block__bar">
              <span class="scs-mcp-code-block__caption">终端登录并添加 Codex MCP 服务</span>
              <button
                type="button"
                class="scs-mcp-copy-btn"
                @click="copySnippet('codex', CODEX_SNIPPET, ' Codex 配置命令')"
              >
                {{ copiedKey === 'codex' ? '已复制' : '复制' }}
              </button>
            </div>
            <pre
              class="scs-mcp-pre scs-mono"
              tabindex="0"
              role="region"
              aria-label="Codex 配置命令"
            ><code>{{ CODEX_SNIPPET }}</code></pre>
          </div>
        </div>
      </div>

      <!-- Tab 3: Cursor, Windsurf, Trae, Antigravity (and Cherry Studio) -->
      <div
        :id="panelId('json')"
        role="tabpanel"
        :aria-labelledby="tabId('json')"
        :hidden="activeTab !== 'json' ? true : undefined"
      >
        <div class="scs-mcp-panel">
          <div class="scs-mcp-code-block">
            <div class="scs-mcp-code-block__bar">
              <span class="scs-mcp-code-block__caption">1. 先在终端完成网页授权登录</span>
              <button
                type="button"
                class="scs-mcp-copy-btn"
                @click="copySnippet('json-login', LOGIN_CMD, '登录命令')"
              >
                {{ copiedKey === 'json-login' ? '已复制' : '复制登录命令' }}
              </button>
            </div>
            <pre
              class="scs-mcp-pre scs-mono"
              tabindex="0"
              role="region"
              aria-label="终端登录命令"
            ><code>{{ LOGIN_CMD }}</code></pre>
          </div>

          <div class="scs-mcp-code-block">
            <div class="scs-mcp-code-block__bar">
              <span class="scs-mcp-code-block__caption">2. 写入 MCP 配置 JSON（不含令牌）</span>
              <div class="scs-mcp-code-block__actions">
                <button
                  type="button"
                  class="scs-mcp-win-toggle"
                  :aria-pressed="useWindowsCmd ? 'true' : 'false'"
                  @click="useWindowsCmd = !useWindowsCmd"
                >
                  {{ useWindowsCmd ? '已切至 Windows cmd /c' : 'Windows cmd /c 格式' }}
                </button>
                <button
                  type="button"
                  class="scs-mcp-copy-btn"
                  @click="copySnippet('json-cfg', activeJsonConfig, ' MCP JSON 配置')"
                >
                  {{ copiedKey === 'json-cfg' ? '已复制' : '复制 JSON' }}
                </button>
              </div>
            </div>
            <pre
              class="scs-mcp-pre scs-mono"
              tabindex="0"
              role="region"
              aria-label="MCP 服务器 JSON 配置"
            ><code>{{ activeJsonConfig }}</code></pre>
          </div>

          <p class="scs-mcp-note">
            配置文件路径：Cursor 为 <code class="scs-mono">~/.cursor/mcp.json</code>，Windsurf 为
            <code class="scs-mono">~/.codeium/windsurf/mcp_config.json</code
            >；Trae、Antigravity、Cherry Studio 请在客户端设置的 MCP 页面粘贴上述 JSON。Windows
            若无法直接启动 <code class="scs-mono">npx</code>，可使用
            <code class="scs-mono"
              >"command": "cmd", "args": ["/c", "npx", "-y", "scswiki", "mcp"]</code
            >。
          </p>
        </div>
      </div>

      <!-- Tab 4: CLI -->
      <div
        :id="panelId('cli')"
        role="tabpanel"
        :aria-labelledby="tabId('cli')"
        :hidden="activeTab !== 'cli' ? true : undefined"
      >
        <div class="scs-mcp-panel">
          <div class="scs-mcp-code-block">
            <div class="scs-mcp-code-block__bar">
              <span class="scs-mcp-code-block__caption">命令行登录、检索与投稿帮助</span>
              <button
                type="button"
                class="scs-mcp-copy-btn"
                @click="copySnippet('cli', CLI_SNIPPET, '命令行示例')"
              >
                {{ copiedKey === 'cli' ? '已复制' : '复制' }}
              </button>
            </div>
            <pre
              class="scs-mcp-pre scs-mono"
              tabindex="0"
              role="region"
              aria-label="命令行使用示例"
            ><code>{{ CLI_SNIPPET }}</code></pre>
          </div>
        </div>
      </div>

      <!-- Compact Single-Row Skill & AI Auto-Install Prompt Bar -->
      <div class="scs-mcp-skill-bar">
        <a
          :href="withSiteBase('/skills/scswiki-contribute/SKILL.md')"
          target="_blank"
          rel="noopener"
          class="scs-mcp-skill__link"
        >
          <span>给 AI 助手的安装与投稿说明（SKILL.md）</span>
          <span aria-hidden="true">→</span>
        </a>

        <button
          type="button"
          class="scs-mcp-copy-btn scs-mcp-copy-btn--brand scs-mcp-skill__btn"
          @click="copySnippet('skill', AI_INSTALL_PROMPT, '安装提示词')"
        >
          {{ copiedKey === 'skill' ? '已复制安装提示词' : '复制 AI 安装提示词' }}
        </button>
      </div>
    </div>

    <!-- Section 2: Copy-Ready Prompt Examples -->
    <div class="scs-mcp-step scs-mcp-step--prompts">
      <h3 class="scs-mcp-step__title">2. 提示词示例（直接复制发给 AI）</h3>

      <div class="scs-mcp-prompt-tablist" role="tablist" aria-label="高频投稿场景提示词示例">
        <button
          v-for="(item, idx) in PROMPT_SCENARIOS"
          :id="promptTabId(item.key)"
          :key="item.key"
          :ref="
            (el) => {
              promptTabRefs[idx] = el as HTMLButtonElement | null;
            }
          "
          type="button"
          role="tab"
          class="scs-mcp-prompt-tab"
          :aria-selected="activePrompt === item.key ? 'true' : 'false'"
          :tabindex="activePrompt === item.key ? 0 : -1"
          @click="selectPrompt(item.key)"
          @keydown="handlePromptTabKeydown($event, idx)"
        >
          {{ item.label }}
        </button>
      </div>

      <div
        v-for="item in PROMPT_SCENARIOS"
        :id="promptPanelId(item.key)"
        :key="item.key"
        role="tabpanel"
        :aria-labelledby="promptTabId(item.key)"
        :hidden="activePrompt !== item.key ? true : undefined"
      >
        <div class="scs-mcp-prompt-card">
          <div class="scs-mcp-prompt-card__bar">
            <span class="scs-mcp-code-block__caption">{{ item.caption }}</span>
            <button
              type="button"
              class="scs-mcp-copy-btn scs-mcp-copy-btn--brand"
              @click="copySnippet(`prompt-${item.key}`, item.prompt, `「${item.label}」提示词`)"
            >
              {{ copiedKey === `prompt-${item.key}` ? '已复制' : '复制提示词' }}
            </button>
          </div>
          <p class="scs-mcp-prompt-card__text">{{ item.prompt }}</p>
        </div>
      </div>

      <div class="scs-mcp-prompt-foot">
        <span class="scs-mcp-prompt-foot__hint">
          AI 会先查重校验并展示预览，经你确认无隐私后才正式送审
        </span>
        <a :href="withSiteBase(GUIDE_AI_ANCHOR)" class="scs-mcp-prompt-foot__link">
          <span>查看完整图文教程</span>
          <span aria-hidden="true">→</span>
        </a>
      </div>
    </div>

    <span class="scs-visually-hidden" role="status" aria-live="polite">{{ liveAnnouncement }}</span>
  </div>
</template>

<style>
.scs-mcp-setup {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-setup [role='tabpanel'] {
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-step {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-step--prompts {
  padding-top: 16px;
  border-top: 1px solid var(--scs-line);
}

.scs-mcp-step__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-family: var(--scs-font-sans);
  font-size: 14.5px !important;
  font-weight: 640 !important;
  line-height: 1.4 !important;
}

.scs-mcp-tablist {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-track);
  background: var(--scs-bg-soft);
  overflow-x: auto;
  scrollbar-width: thin;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-tab {
  position: relative;
  flex: none;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: var(--scs-radius-track-item);
  background: transparent;
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 12.5px;
  font-weight: 560;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    border-color 140ms ease;
}

.scs-mcp-tab:hover {
  color: var(--scs-text-primary);
}

.scs-mcp-tab[aria-selected='true'] {
  background: var(--scs-bg-page);
  border-color: var(--scs-line);
  color: var(--scs-brand);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.scs-mcp-tab[aria-selected='true']::after {
  content: '';
  position: absolute;
  inset: auto 8px 2px;
  border-block-end: 2px solid var(--scs-brand);
  border-radius: 1px;
}

.scs-mcp-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-code-block,
.scs-mcp-prompt-card {
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-code-block__bar,
.scs-mcp-prompt-card__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--scs-line);
  background: var(--scs-bg-soft);
}

.scs-mcp-code-block__caption {
  color: var(--scs-text-secondary);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.4;
}

.scs-mcp-code-block__actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-mcp-copy-btn,
.scs-mcp-win-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  min-width: 44px;
  padding: 2px 9px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-family: var(--scs-font-sans);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    color 140ms ease;
}

.scs-mcp-copy-btn:hover,
.scs-mcp-win-toggle:hover {
  border-color: var(--scs-brand);
  color: var(--scs-brand);
}

.scs-mcp-copy-btn--brand {
  border-color: var(--scs-brand);
  color: var(--scs-brand);
  font-weight: 600;
}

.scs-mcp-copy-btn--brand:hover {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-hover);
  color: var(--scs-brand-hover);
}

.scs-mcp-win-toggle[aria-pressed='true'] {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-info-text);
}

.scs-mcp-pre {
  margin: 0 !important;
  padding: 10px 12px !important;
  background: transparent !important;
  color: var(--scs-text-primary) !important;
  font-size: 11.5px !important;
  line-height: 1.55 !important;
  overflow-x: auto;
  max-width: 100%;
}

.scs-mcp-pre code {
  background: transparent !important;
  padding: 0 !important;
  border: 0 !important;
  color: inherit !important;
  font-family: inherit !important;
  font-size: inherit !important;
  white-space: pre;
}

.scs-mcp-note {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}

.scs-mcp-note code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--scs-bg-soft);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}

.scs-mcp-skill-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding-top: 2px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-skill__link,
.scs-mcp-prompt-foot__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  color: var(--scs-brand) !important;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  text-decoration: none !important;
}

.scs-mcp-skill__link > span:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}

.scs-mcp-skill__link:hover,
.scs-mcp-prompt-foot__link:hover {
  color: var(--scs-brand-hover) !important;
  text-decoration: underline !important;
}

.scs-mcp-skill__btn {
  min-height: 28px;
  padding: 3px 11px;
  font-size: 12.5px;
}

.scs-mcp-prompt-tablist {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: thin;
  padding-block: 1px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-prompt-tab {
  flex: none;
  min-height: 28px;
  padding: 4px 11px;
  border: 1px solid transparent;
  border-radius: var(--scs-radius-round);
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 12.5px;
  font-weight: 560;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    border-color 140ms ease;
}

.scs-mcp-prompt-tab:hover {
  color: var(--scs-text-primary);
  border-color: var(--scs-line);
}

.scs-mcp-prompt-tab[aria-selected='true'] {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-brand);
}

@media (forced-colors: active) {
  .scs-mcp-prompt-tab[aria-selected='true'] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}

.scs-mcp-prompt-card__text {
  margin: 0 !important;
  padding: 11px 13px !important;
  color: var(--scs-text-primary) !important;
  font-family: var(--scs-font-sans);
  font-size: 13.5px !important;
  line-height: 1.65 !important;
  overflow-wrap: break-word;
  word-break: normal;
}

.scs-mcp-prompt-foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-top: 2px;
}

.scs-mcp-prompt-foot__hint {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
  line-height: 1.5;
}

.scs-mcp-prompt-foot__link {
  font-size: 12.5px;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .scs-mcp-tab,
  .scs-mcp-prompt-tab,
  .scs-mcp-copy-btn,
  .scs-mcp-win-toggle {
    transition: none;
  }
}
</style>
