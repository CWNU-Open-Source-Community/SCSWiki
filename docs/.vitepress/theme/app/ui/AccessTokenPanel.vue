<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { createTokenRequestSchema, maxActiveTokens } from '@scswiki/shared/contracts/tokens';
import { withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import {
  createMyToken,
  hasWriteScope,
  listMyTokens,
  revokeMyToken,
  type AccessToken,
  type ScopeSet,
  type TokenLifetimeChoice,
} from '../../api/tokens';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import ConfirmDialog from './ConfirmDialog.vue';
import FieldRow from './FieldRow.vue';
import McpSetupPanel from './McpSetupPanel.vue';

type ExpirySelectValue = '7' | '30' | '90' | '365' | 'never';

const EXPIRY_OPTIONS: ReadonlyArray<{ value: ExpirySelectValue; label: string }> = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天（默认）' },
  { value: '365', label: '365 天' },
  { value: 'never', label: '不过期' },
];

const session = useSession();
const isReviewOnly = computed(() => session.isReviewOnly.value);
const uid = useId();
const tokenNameId = `scs-tok-name-${uid}`;
const tokenScopeId = `scs-tok-scope-${uid}`;
const tokenExpiryId = `scs-tok-exp-${uid}`;
const revealInputId = `scs-tok-reveal-${uid}`;

const tokens = ref<AccessToken[]>([]);
const activeCount = ref(0);
const activeLimit = ref<number>(maxActiveTokens);
const loading = ref(false);
const loadError = ref('');
const featureUnavailable = ref(false);

// Create form state
const createOpen = ref(false);
const tokenName = ref('');
const tokenNameError = ref('');
const selectedScope = ref<'write' | 'read'>('write');
const selectedExpiry = ref<ExpirySelectValue>('90');
const creating = ref(false);
const createError = ref('');

// Transient one-time plaintext reveal (NEVER persisted to storage, URL, or console)
const newPlaintextToken = ref('');
const tokenCopied = ref(false);
const copyStatus = ref('');
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

// Revoke confirm dialog state
const revokeTarget = ref<AccessToken | null>(null);
const revokeDialogOpen = ref(false);
const revoking = ref(false);
const actionNotice = ref('');
const actionError = ref('');

const activeTokens = computed(() => tokens.value.filter((item) => item.status === 'active'));
const inactiveTokens = computed(() => tokens.value.filter((item) => item.status !== 'active'));

function clearCopyTimer(): void {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
}

function wipePlaintextToken(): void {
  clearCopyTimer();
  newPlaintextToken.value = '';
  tokenCopied.value = false;
  copyStatus.value = '';
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function formatKindLabel(kind: AccessToken['kind']): string {
  return kind === 'device' ? '网页授权' : '手动创建';
}

function formatScopeLabel(scopes: readonly string[]): string {
  return hasWriteScope(scopes) ? '可投稿' : '只读';
}

function formatInactiveMeta(item: AccessToken): string {
  if (item.status === 'revoked' && item.revokedAt) {
    return `已于 ${formatDateTime(item.revokedAt)} 撤销`;
  }
  if (item.expiresAt) {
    return `已于 ${formatDateTime(item.expiresAt)} 过期`;
  }
  return item.status === 'revoked' ? '已撤销' : '已过期';
}

function resolveExpiryDays(choice: ExpirySelectValue): TokenLifetimeChoice {
  if (choice === 'never') return null;
  return Number(choice) as 7 | 30 | 90 | 365;
}

async function loadTokens(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    // Revoked tokens stay listed for 30 days and can push an active one off the first page.
    let res = await listMyTokens({ limit: 50 });
    const items = [...res.items];
    while (res.nextCursor) {
      res = await listMyTokens({ limit: 50, cursor: res.nextCursor });
      items.push(...res.items);
    }
    featureUnavailable.value = false;
    tokens.value = items;
    activeCount.value = res.activeCount;
    activeLimit.value = res.activeLimit;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      featureUnavailable.value = true;
      tokens.value = [];
      return;
    }
    loadError.value = err instanceof ApiError ? err.message : '载入访问令牌列表失败。';
  } finally {
    loading.value = false;
  }
}

function toggleCreateForm(): void {
  if (createOpen.value) {
    createOpen.value = false;
    tokenNameError.value = '';
    createError.value = '';
    return;
  }
  actionNotice.value = '';
  actionError.value = '';
  tokenName.value = '';
  tokenNameError.value = '';
  selectedScope.value = 'write';
  selectedExpiry.value = '90';
  createError.value = '';
  createOpen.value = true;
}

async function handleCreateToken(): Promise<void> {
  if (creating.value) return;
  tokenNameError.value = '';
  createError.value = '';
  actionNotice.value = '';
  actionError.value = '';

  const scopes: ScopeSet =
    selectedScope.value === 'write' ? ['contribute:read', 'contribute:write'] : ['contribute:read'];
  const expiresInDays = resolveExpiryDays(selectedExpiry.value);

  const parsed = createTokenRequestSchema.safeParse({
    name: tokenName.value,
    scopes,
    expiresInDays,
  });

  if (!parsed.success) {
    const trimmed = tokenName.value.trim();
    if (!trimmed) {
      tokenNameError.value = '请填写 1–60 字的令牌名称。';
    } else {
      tokenNameError.value = '令牌名称需为 1–60 字，且不能包含尖括号或控制字符。';
    }
    return;
  }

  creating.value = true;
  try {
    const res = await session.withStepUp(() =>
      createMyToken({
        name: parsed.data.name,
        scopes: parsed.data.scopes,
        expiresInDays: parsed.data.expiresInDays,
      }),
    );
    wipePlaintextToken();
    newPlaintextToken.value = res.token;
    tokens.value = [res.accessToken, ...tokens.value.filter((t) => t.id !== res.accessToken.id)];
    activeCount.value = tokens.value.filter((t) => t.status === 'active').length;
    createOpen.value = false;
    tokenName.value = '';
  } catch (err) {
    createError.value = err instanceof ApiError ? err.message : '创建令牌失败，请稍后重试。';
  } finally {
    creating.value = false;
  }
}

async function copyRevealedToken(): Promise<void> {
  const secret = newPlaintextToken.value;
  if (!secret) return;
  clearCopyTimer();

  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(secret);
      copied = true;
    } else if (typeof document !== 'undefined') {
      const prev = document.activeElement as HTMLElement | null;
      const el = document.getElementById(revealInputId) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.select();
        copied = document.execCommand('copy');
        prev?.focus?.({ preventScroll: true });
      }
    }
  } catch {
    copied = false;
  }

  tokenCopied.value = copied;
  copyStatus.value = copied ? '已复制新令牌到剪贴板。' : '自动复制受限，请选中上方令牌手动复制。';
  copyResetTimer = setTimeout(() => {
    tokenCopied.value = false;
    copyStatus.value = '';
  }, 2_500);
}

function promptRevoke(item: AccessToken): void {
  revokeTarget.value = item;
  revokeDialogOpen.value = true;
}

async function handleConfirmRevoke(): Promise<void> {
  const target = revokeTarget.value;
  if (!target || revoking.value) return;
  revoking.value = true;
  actionNotice.value = '';
  actionError.value = '';

  try {
    await revokeMyToken(target.id);
    const stamp = new Date().toISOString();
    tokens.value = tokens.value.map((item) =>
      item.id === target.id
        ? {
            ...item,
            status: 'revoked',
            revokedAt: stamp,
          }
        : item,
    );
    activeCount.value = tokens.value.filter((t) => t.status === 'active').length;
    revokeDialogOpen.value = false;
    revokeTarget.value = null;
    actionNotice.value = `已撤销令牌「${target.name}」。`;
  } catch (err) {
    revokeDialogOpen.value = false;
    actionError.value = err instanceof ApiError ? err.message : '撤销令牌失败，请稍后重试。';
  } finally {
    revoking.value = false;
  }
}

onMounted(() => {
  void loadTokens();
});

onBeforeUnmount(() => {
  wipePlaintextToken();
});

defineExpose({
  reload: () => {
    wipePlaintextToken();
    return loadTokens();
  },
});
</script>

<template>
  <section class="scs-tokens-split" aria-labelledby="scs-acc-tokens-heading">
    <!-- Left Card: Scoped Personal Access Tokens Management -->
    <div class="scs-card scs-account-section scs-tokens-card">
      <div class="scs-account-section__head scs-account-section__head--split">
        <div>
          <div class="scs-account-section__title-bar">
            <h2 id="scs-acc-tokens-heading" class="scs-account-section__title">命令行与 AI 工具</h2>
            <span v-if="isReviewOnly" class="scs-tag scs-tag--indigo"> 专职审核 · 不参与贡献 </span>
            <span
              v-else-if="!featureUnavailable"
              class="scs-tag scs-tag--brand scs-tabular"
              data-testid="active-token-quota"
            >
              有效令牌 {{ activeCount }} / {{ activeLimit }}
            </span>
          </div>
          <p class="scs-account-section__sub">
            让命令行或 AI 助手用你的账号投稿。令牌不能审核内容，也不能修改账号。
          </p>
        </div>

        <button
          v-if="!featureUnavailable && !isReviewOnly"
          :key="createOpen ? 'close-create' : 'open-create'"
          type="button"
          class="scs-btn"
          :class="createOpen ? 'scs-btn--secondary' : 'scs-btn--primary'"
          :aria-expanded="createOpen ? 'true' : 'false'"
          @click="toggleCreateForm"
        >
          {{ createOpen ? '收起表单' : '创建令牌' }}
        </button>
      </div>

      <!-- Review-Only Global Super Admin Notice -->
      <div v-if="isReviewOnly" class="scs-tokens-review-only" role="status">
        <p class="scs-tokens-review-only__title">专职审核 · 不参与贡献</p>
        <p class="scs-tokens-review-only__desc">
          当前全局超级管理员账号专用于内容与认领审核治理，不支持签发投稿类 CLI / MCP
          访问令牌。如需使用命令行或 AI 助手投稿，请切换至个人共建账号。
        </p>
        <a :href="withSiteBase('/review/')" class="scs-btn scs-btn--secondary">
          前往内容审核台 →
        </a>
      </div>

      <!-- F3 Pre-Deploy 404 Graceful Notice -->
      <div v-else-if="featureUnavailable" class="scs-tokens-rollout" role="status">
        该功能正在上线，请稍后再来。
      </div>

      <template v-else>
        <!-- One-time Plaintext Token Reveal -->
        <div
          v-if="newPlaintextToken"
          class="scs-token-reveal"
          role="region"
          aria-label="新生成的访问令牌"
        >
          <div class="scs-token-reveal__head">
            <strong class="scs-token-reveal__title"> 新令牌已生成（关闭后无法再次查看） </strong>
            <button type="button" class="scs-token-reveal__close" @click="wipePlaintextToken">
              关闭
            </button>
          </div>

          <div class="scs-token-reveal__row">
            <label :for="revealInputId" class="scs-visually-hidden">一次性访问令牌明文</label>
            <input
              :id="revealInputId"
              type="text"
              readonly
              class="scs-input scs-mono scs-token-reveal__input"
              :value="newPlaintextToken"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <button type="button" class="scs-btn scs-btn--secondary" @click="copyRevealedToken">
              {{ tokenCopied ? '已复制' : '复制' }}
            </button>
          </div>

          <p v-if="copyStatus" role="status" class="scs-token-reveal__status">
            {{ copyStatus }}
          </p>
        </div>

        <!-- Manual Token Creation Form -->
        <form
          v-if="createOpen"
          class="scs-token-create-form"
          novalidate
          @submit.prevent="handleCreateToken"
        >
          <p class="scs-token-create-hint">
            日常在本机使用更推荐直接在终端运行
            <code class="scs-mono">npx -y scswiki login</code>
            完成网页授权；手动创建令牌适用于无浏览器的远程服务器环境。
          </p>

          <FieldRow
            :id="tokenNameId"
            label="令牌名称"
            required
            help="1–60 字，用于区分不同电脑或使用场景。"
            :error="tokenNameError || undefined"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="tokenName"
                name="tokenName"
                type="text"
                maxlength="60"
                autocomplete="off"
                placeholder="例如：实验室服务器 CLI"
                class="scs-input"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : undefined"
                @input="
                  tokenNameError = '';
                  createError = '';
                "
              />
            </template>
          </FieldRow>

          <div class="scs-token-create-grid">
            <FieldRow :id="tokenScopeId" label="权限">
              <template #default="{ id }">
                <select :id="id" v-model="selectedScope" name="tokenScope" class="scs-select">
                  <option value="write">可投稿（读取、上传与提交草稿）</option>
                  <option value="read">只读（仅读取我的投稿与贡献值）</option>
                </select>
              </template>
            </FieldRow>

            <FieldRow :id="tokenExpiryId" label="有效期">
              <template #default="{ id }">
                <select :id="id" v-model="selectedExpiry" name="tokenExpiry" class="scs-select">
                  <option v-for="opt in EXPIRY_OPTIONS" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
              </template>
            </FieldRow>
          </div>

          <p v-if="selectedExpiry === 'never'" class="scs-token-expiry-warn" role="status">
            泄露后会一直有效，建议设置有效期
          </p>

          <p v-if="createError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ createError }}</span>
          </p>

          <div class="scs-token-create-actions">
            <button
              type="button"
              class="scs-btn scs-btn--secondary"
              :disabled="creating"
              @click="toggleCreateForm"
            >
              取消
            </button>
            <AsyncButton type="submit" kind="primary" :pending="creating"> 生成令牌 </AsyncButton>
          </div>
        </form>

        <p v-if="actionNotice" role="status" class="scs-account-ok-msg">
          {{ actionNotice }}
        </p>
        <p v-if="actionError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ actionError }}</span>
        </p>

        <!-- Active Token List -->
        <div v-if="loading && tokens.length === 0" class="scs-skeleton-lines">
          <div class="scs-skeleton-bar" />
          <div class="scs-skeleton-bar scs-skeleton-bar--short" />
        </div>

        <div v-else-if="loadError && tokens.length === 0" class="scs-tokens-error" role="alert">
          <span>{{ loadError }}</span>
          <button type="button" class="scs-btn scs-btn--secondary" @click="loadTokens">重试</button>
        </div>

        <p v-else-if="activeTokens.length === 0" class="scs-field-row__help">
          当前没有有效令牌。在终端运行
          <code class="scs-mono">npx -y scswiki login</code> 或点击右上角「创建令牌」即可开始使用。
        </p>

        <ul v-else class="scs-token-list" role="list">
          <li v-for="item in activeTokens" :key="item.id" class="scs-token-row">
            <div class="scs-session-item__main">
              <div class="scs-session-item__title">
                <strong>{{ item.name }}</strong>
                <span class="scs-tag" :class="item.kind === 'device' ? 'scs-tag--brand' : ''">
                  {{ formatKindLabel(item.kind) }}
                </span>
                <span class="scs-tag" :class="hasWriteScope(item.scopes) ? 'scs-tag--indigo' : ''">
                  {{ formatScopeLabel(item.scopes) }}
                </span>
              </div>

              <p class="scs-session-item__meta scs-tabular">
                <code class="scs-mono scs-token-prefix">{{ item.tokenPrefix }}…</code>
                <span>·</span>
                <span>{{
                  item.lastUsedAt ? `最近使用 ${formatDateTime(item.lastUsedAt)}` : '尚未使用'
                }}</span>
                <span>·</span>
                <span>{{
                  item.expiresAt ? `有效期至 ${formatDateTime(item.expiresAt)}` : '不过期'
                }}</span>
              </p>
            </div>

            <button
              type="button"
              class="scs-btn scs-btn--danger scs-token-row__revoke"
              :aria-label="`撤销 ${item.name}`"
              @click="promptRevoke(item)"
            >
              撤销
            </button>
          </li>
        </ul>

        <!-- Expired & Revoked Tokens in a Closed <details> -->
        <details v-if="inactiveTokens.length > 0" class="scs-token-inactive">
          <summary class="scs-token-inactive__summary scs-tabular">
            已过期或已撤销的令牌 ({{ inactiveTokens.length }})
          </summary>

          <ul class="scs-token-list scs-token-inactive__list" role="list">
            <li
              v-for="item in inactiveTokens"
              :key="item.id"
              class="scs-token-row scs-token-row--inactive"
            >
              <div class="scs-session-item__main">
                <div class="scs-session-item__title">
                  <strong>{{ item.name }}</strong>
                  <span class="scs-tag">{{ formatKindLabel(item.kind) }}</span>
                  <span class="scs-tag">{{ formatScopeLabel(item.scopes) }}</span>
                  <span
                    class="scs-tag"
                    :class="item.status === 'revoked' ? 'scs-tag--danger' : 'scs-tag--warning'"
                  >
                    {{ item.status === 'revoked' ? '已撤销' : '已过期' }}
                  </span>
                </div>

                <p class="scs-session-item__meta scs-tabular">
                  <code class="scs-mono scs-token-prefix">{{ item.tokenPrefix }}…</code>
                  <span>·</span>
                  <span>{{ formatInactiveMeta(item) }}</span>
                </p>
              </div>
            </li>
          </ul>
        </details>
      </template>
    </div>

    <!-- Right Card: Token-Free Quick Setup for MCP Hosts & CLI -->
    <div class="scs-card scs-account-section scs-mcp-card">
      <div class="scs-account-section__head">
        <h2 class="scs-account-section__title">AI 客户端与终端接入</h2>
        <p class="scs-account-section__sub">
          直接复制安装提示词发给 AI 自动配置，或在终端运行下方命令手动接入。
        </p>
      </div>

      <McpSetupPanel />
    </div>

    <ConfirmDialog
      v-model:open="revokeDialogOpen"
      title="确认撤销访问令牌"
      :description="
        revokeTarget
          ? `撤销后，使用「${revokeTarget.name}」（${revokeTarget.tokenPrefix}…）的命令行或 AI 工具将立即无法访问你的投稿。`
          : undefined
      "
      confirm-text="确认撤销"
      kind="danger"
      :pending="revoking"
      @confirm="handleConfirmRevoke"
    />
  </section>
</template>

<style>
.scs-tokens-split {
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
  min-width: 0;
  max-width: 100%;
}

.scs-tokens-card,
.scs-mcp-card {
  margin: 0 !important;
  height: 100%;
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
  box-sizing: border-box;
}

.scs-tokens-card > .scs-account-section__head--split > div:first-child {
  flex: 1 1 240px;
  min-width: 0;
}

.scs-tokens-card > .scs-account-section__head--split > .scs-btn {
  flex: none;
}

.scs-tokens-rollout {
  padding: 16px;
  border: 1px dashed var(--scs-line-strong);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  color: var(--scs-text-secondary);
  font-size: 13.5px;
  line-height: 1.6;
}

.scs-tokens-review-only {
  padding: 16px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.scs-tokens-review-only__title {
  margin: 0 !important;
  color: var(--scs-info-text) !important;
  font-size: 14px !important;
  font-weight: 650 !important;
}

.scs-tokens-review-only__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-token-reveal {
  padding: 14px 16px;
  border: 1px solid var(--scs-success-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-success-bg);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-token-reveal__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-token-reveal__title {
  color: var(--scs-success-text);
  font-size: 13.5px;
  font-weight: 640;
}

.scs-token-reveal__close {
  padding: 2px 8px;
  border: 1px solid var(--scs-success-border);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-page);
  color: var(--scs-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}

.scs-token-reveal__close:hover {
  color: var(--scs-text-primary);
  border-color: var(--scs-line-strong);
}

.scs-token-reveal__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
}

.scs-token-reveal__input {
  font-size: 13px;
}

.scs-token-reveal__status {
  margin: 0 !important;
  color: var(--scs-success-text) !important;
  font-size: 12.5px !important;
  font-weight: 550;
}

.scs-token-create-form {
  padding: 16px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

.scs-token-create-form :is(.scs-input, .scs-select) {
  min-width: 0;
  max-width: 100%;
}

.scs-token-create-hint {
  margin: 0 !important;
  padding: 10px 12px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-brand-soft);
  color: var(--scs-info-text) !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}

.scs-token-create-hint code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--scs-bg-page);
  font-size: 12px;
}

.scs-token-create-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.scs-token-create-form .scs-field-row {
  margin-block-end: 0;
}

.scs-token-expiry-warn {
  margin: 0 !important;
  padding: 8px 12px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text) !important;
  font-size: 12.5px !important;
  font-weight: 550;
  line-height: 1.45 !important;
}

.scs-token-create-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
}

.scs-tokens-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 13.5px;
}

.scs-token-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.scs-token-row {
  margin: 0 !important;
  padding: 13px 0;
  border-bottom: 1px solid var(--scs-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  min-width: 0;
}

.scs-token-row:first-child {
  padding-top: 2px;
}

.scs-token-row:last-child {
  padding-bottom: 2px;
  border-bottom: 0;
}

.scs-token-row > .scs-session-item__main {
  flex: 1 1 240px;
  min-width: 0;
}

.scs-token-row .scs-session-item__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-token-row__revoke {
  flex: none;
  min-height: 34px;
  padding: 5px 13px;
}

.scs-token-prefix {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-size: 12px;
}

.scs-token-row--inactive {
  opacity: 0.85;
}

.scs-token-inactive {
  border-top: 1px solid var(--scs-line);
  padding-top: 12px;
}

.scs-token-inactive__summary {
  cursor: pointer;
  color: var(--scs-text-secondary);
  font-size: 13px;
  font-weight: 560;
  line-height: 1.5;
  user-select: none;
}

.scs-token-inactive__summary:hover {
  color: var(--scs-text-primary);
}

.scs-token-inactive__list {
  margin-top: 10px !important;
}

@media (max-width: 959.98px) {
  .scs-tokens-split {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-tokens-card,
  .scs-mcp-card {
    height: auto;
  }
}

@media (max-width: 640px) {
  .scs-token-create-grid,
  .scs-token-reveal__row {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-token-create-form {
    padding: 12px;
  }
}
</style>
