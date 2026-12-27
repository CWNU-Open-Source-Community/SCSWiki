<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from 'vue';
import { withSiteBase } from '../../api/base';

type SetupTabKey = 'claude' | 'codex' | 'json' | 'cli';

type SetupTabDef = {
  key: SetupTabKey;
  label: string;
};

const TABS: ReadonlyArray<SetupTabDef> = [
  { key: 'claude', label: 'Claude Code' },
  { key: 'codex', label: 'Codex' },
  { key: 'json', label: 'Cursor、Windsurf、Trae、Antigravity、Cherry Studio' },
  { key: 'cli', label: '命令行' },
];

const LOGIN_CMD = 'npx -y scswiki login';

const CLAUDE_SNIPPET = `${LOGIN_CMD}\nclaude mcp add --transport stdio scswiki -- npx -y scswiki mcp`;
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

const SKILL_INSTALL_CMD =
  'mkdir -p ~/.claude/skills/scswiki-contribute && curl -fsSL https://scswiki.com/skills/scswiki-contribute/SKILL.md -o ~/.claude/skills/scswiki-contribute/SKILL.md';

const uid = useId();
const activeTab = ref<SetupTabKey>('claude');
const useWindowsCmd = ref(false);
const tabRefs = ref<Array<HTMLButtonElement | null>>([]);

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

function selectTab(key: SetupTabKey, focusTab = false): void {
  activeTab.value = key;
  const idx = TABS.findIndex((item) => item.key === key);
  const btn = idx >= 0 ? tabRefs.value[idx] : null;
  if (btn) {
    if (focusTab) {
      btn.focus();
    }
    if (typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
}

function handleTabKeydown(event: KeyboardEvent, index: number): void {
  const total = TABS.length;
  let nextIndex = -1;
  if (event.key === 'ArrowRight') {
    nextIndex = (index + 1) % total;
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (index - 1 + total) % total;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = total - 1;
  }
  if (nextIndex >= 0) {
    event.preventDefault();
    selectTab(TABS[nextIndex]!.key, true);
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
    <!-- Single-row horizontally scrollable accessible tablist -->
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
            <span class="scs-mcp-code-block__caption">终端登录并添加 MCP 服务</span>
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

    <!-- Tab 3: Cursor, Windsurf, Trae, Antigravity, Cherry Studio -->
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

    <!-- Skill Footer Section -->
    <div class="scs-mcp-skill">
      <div class="scs-mcp-skill__head">
        <a
          :href="withSiteBase('/skills/scswiki-contribute/SKILL.md')"
          target="_blank"
          rel="noopener"
          class="scs-mcp-skill__link"
        >
          <span>给 AI 助手的投稿说明</span>
          <span aria-hidden="true">→</span>
        </a>
        <span class="scs-mcp-skill__hint">含查重、事实核验边界与标准投稿步骤</span>
      </div>

      <div class="scs-mcp-code-block scs-mcp-code-block--compact">
        <div class="scs-mcp-code-block__bar">
          <span class="scs-mcp-code-block__caption">安装 Claude Code 投稿技能（SKILL.md）</span>
          <button
            type="button"
            class="scs-mcp-copy-btn"
            @click="copySnippet('skill', SKILL_INSTALL_CMD, '技能安装命令')"
          >
            {{ copiedKey === 'skill' ? '已复制' : '复制' }}
          </button>
        </div>
        <pre
          class="scs-mcp-pre scs-mono"
          tabindex="0"
          role="region"
          aria-label="下载安装 SKILL.md 命令"
        ><code>{{ SKILL_INSTALL_CMD }}</code></pre>
      </div>
    </div>

    <span class="scs-visually-hidden" role="status">{{ liveAnnouncement }}</span>
  </div>
</template>

<style>
.scs-mcp-setup {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-setup [role='tabpanel'] {
  min-width: 0;
  max-width: 100%;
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
  padding: 4px 6.5px;
  border: 1px solid transparent;
  border-radius: var(--scs-radius-track-item);
  background: transparent;
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 11.5px;
  font-weight: 550;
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

.scs-mcp-code-block {
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-code-block__bar {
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
  cursor: pointer;
}

.scs-mcp-copy-btn:hover,
.scs-mcp-win-toggle:hover {
  border-color: var(--scs-brand);
  color: var(--scs-brand);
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
  font-size: 12.5px !important;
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

.scs-mcp-code-block--compact .scs-mcp-pre {
  overflow-x: visible;
}

.scs-mcp-code-block--compact .scs-mcp-pre code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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

.scs-mcp-skill {
  padding-top: 12px;
  border-top: 1px solid var(--scs-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.scs-mcp-skill__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.scs-mcp-skill__link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--scs-brand) !important;
  font-size: 13.5px;
  font-weight: 600;
  text-decoration: none !important;
}

.scs-mcp-skill__link:hover {
  color: var(--scs-brand-hover) !important;
  text-decoration: underline !important;
}

.scs-mcp-skill__hint {
  color: var(--scs-text-subtle);
  font-size: 12px;
}
</style>
