<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import {
  authorizeDeviceCode,
  clearPendingDeviceCode,
  consumeUrlDeviceCode,
  denyDeviceCode,
  formatClientSummary,
  formatUserCode,
  hasWriteScope,
  inspectDeviceCode,
  normalizeUserCode,
  readPendingDeviceCode,
  savePendingDeviceCode,
  type DeviceInspectResult,
  type ScopeSet,
} from '../../api/tokens';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import FieldRow from '../ui/FieldRow.vue';
import StateBlock from '../ui/StateBlock.vue';

type DeviceViewState =
  | 'no-code'
  | 'loading'
  | 'decision'
  | 'approved'
  | 'denied'
  | 'invalid'
  | 'limit'
  | 'error';

const PROHIBITED_CAPABILITIES = [
  '审核或发布内容',
  '管理员操作',
  '修改密码、登录方式、QQ 绑定或个人资料',
  '注销账号',
  '创建其他令牌',
] as const;

const session = useSession();
const uid = useId();
const codeInputId = `scs-device-input-${uid}`;
const confirmCodeId = `scs-device-confirm-${uid}`;
const grantWriteId = `scs-device-write-${uid}`;

const manualCodeInputEl = ref<HTMLInputElement | null>(null);
const denyButtonEl = ref<HTMLButtonElement | null>(null);

const activeCode = ref('');
const malformedInitialCode = ref(false);
const manualCodeInput = ref('');
const manualCodeError = ref('');

const viewState = ref<DeviceViewState>('no-code');
const inspected = ref<DeviceInspectResult | null>(null);
const codeConfirmed = ref(false);
const grantWrite = ref(true);

const decidingAction = ref<'authorize' | 'deny' | null>(null);
const decisionError = ref('');
const invalidMessage = ref('设备代码无效、已过期或已处理，请在终端重新运行 scswiki login。');
const limitMessage = ref('有效令牌已达 10 个上限，请先撤销不再使用的令牌。');
const loadErrorMessage = ref('');
const switchingAccount = ref(false);

let inspectSeq = 0;

const user = computed(() => session.user.value);
const isReviewOnly = computed(() => session.isReviewOnly.value);
const deciding = computed(() => decidingAction.value !== null);

const formattedActiveCode = computed(() =>
  activeCode.value ? formatUserCode(activeCode.value) : '',
);

const writeRequested = computed(() => hasWriteScope(inspected.value?.requestedScopes));

const signedOutReturnTo = computed(() => {
  if (activeCode.value) {
    return `/account/device?code=${encodeURIComponent(formatUserCode(activeCode.value))}`;
  }
  return '/account/device';
});

const avatarInitial = computed(() => {
  const name = user.value?.displayName?.trim() ?? '';
  if (!name) return '学';
  const [first] = [...name];
  return (first ?? '学').toUpperCase();
});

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

function captureInitialCodeFromBrowser(): void {
  if (typeof window === 'undefined') return;
  const { hadParam, rawCode } = consumeUrlDeviceCode(window);
  if (hadParam) {
    const trimmed = rawCode.trim();
    if (!trimmed) {
      const stored = readPendingDeviceCode();
      activeCode.value = stored ?? '';
      malformedInitialCode.value = false;
      return;
    }
    const saved = savePendingDeviceCode(trimmed);
    if (saved) {
      activeCode.value = saved;
      malformedInitialCode.value = false;
    } else {
      clearPendingDeviceCode();
      activeCode.value = '';
      malformedInitialCode.value = true;
    }
    return;
  }

  const stored = readPendingDeviceCode();
  if (stored) {
    activeCode.value = stored;
  }
}

async function runInspect(code8: string): Promise<void> {
  const seq = ++inspectSeq;
  activeCode.value = code8;
  viewState.value = 'loading';
  decisionError.value = '';
  loadErrorMessage.value = '';
  codeConfirmed.value = false;

  try {
    const res = await inspectDeviceCode(code8);
    if (seq !== inspectSeq) return;
    inspected.value = res;
    grantWrite.value = hasWriteScope(res.requestedScopes);
    viewState.value = 'decision';
    await nextTick();
    denyButtonEl.value?.focus();
  } catch (err) {
    if (seq !== inspectSeq) return;
    inspected.value = null;
    if (err instanceof ApiError) {
      if (err.code === 'user_code_invalid' || err.status === 404) {
        clearPendingDeviceCode();
        invalidMessage.value = err.message;
        viewState.value = 'invalid';
        return;
      }
      if (err.code === 'token_limit') {
        limitMessage.value = err.message;
        viewState.value = 'limit';
        return;
      }
      loadErrorMessage.value = err.message;
    } else {
      loadErrorMessage.value = '核实设备代码失败，请稍后重试。';
    }
    viewState.value = 'error';
  }
}

async function syncAuthenticatedState(): Promise<void> {
  if (session.status.value !== 'authenticated' || !session.user.value) {
    return;
  }
  if (malformedInitialCode.value) {
    malformedInitialCode.value = false;
    clearPendingDeviceCode();
    viewState.value = 'invalid';
    return;
  }
  if (activeCode.value) {
    await runInspect(activeCode.value);
  } else {
    viewState.value = 'no-code';
  }
}

async function initDeviceAuthView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated' && session.user.value) {
    await syncAuthenticatedState();
  }
}

async function handleManualCodeSubmit(): Promise<void> {
  manualCodeError.value = '';
  const raw = manualCodeInput.value.trim();
  if (!raw) {
    manualCodeError.value = '请输入终端显示的 8 位代码。';
    return;
  }
  const normalized = normalizeUserCode(raw);
  if (!normalized) {
    manualCodeError.value = '代码格式不正确，请输入 8 位有效字符（例如 WDJB-MJHT）。';
    return;
  }
  savePendingDeviceCode(normalized);
  manualCodeInput.value = formatUserCode(normalized);
  await runInspect(normalized);
}

function resetToManualEntry(): void {
  inspectSeq += 1;
  clearPendingDeviceCode();
  activeCode.value = '';
  malformedInitialCode.value = false;
  inspected.value = null;
  codeConfirmed.value = false;
  manualCodeInput.value = '';
  manualCodeError.value = '';
  decisionError.value = '';
  viewState.value = 'no-code';
  void nextTick(() => {
    manualCodeInputEl.value?.focus();
  });
}

async function handleAuthorize(): Promise<void> {
  if (!activeCode.value || !inspected.value || !codeConfirmed.value || deciding.value) {
    return;
  }
  decidingAction.value = 'authorize';
  decisionError.value = '';

  const scopes: ScopeSet =
    writeRequested.value && grantWrite.value
      ? ['contribute:read', 'contribute:write']
      : ['contribute:read'];

  try {
    await session.withStepUp(() =>
      authorizeDeviceCode({
        userCode: activeCode.value,
        scopes,
      }),
    );
    clearPendingDeviceCode();
    viewState.value = 'approved';
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'user_code_invalid' || err.status === 404) {
        clearPendingDeviceCode();
        invalidMessage.value = err.message;
        viewState.value = 'invalid';
        return;
      }
      if (err.code === 'token_limit') {
        // Not a decision: the code must still be there after revoking a token on /account/.
        limitMessage.value = err.message;
        viewState.value = 'limit';
        return;
      }
      decisionError.value = err.message;
    } else {
      decisionError.value = '授权请求未能完成，请稍后重试。';
    }
  } finally {
    decidingAction.value = null;
  }
}

async function handleDeny(): Promise<void> {
  if (!activeCode.value || deciding.value) return;
  decidingAction.value = 'deny';
  decisionError.value = '';

  try {
    await denyDeviceCode(activeCode.value);
    clearPendingDeviceCode();
    viewState.value = 'denied';
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'user_code_invalid' || err.status === 404)) {
      clearPendingDeviceCode();
      invalidMessage.value = err.message;
      viewState.value = 'invalid';
      return;
    }
    decisionError.value = err instanceof ApiError ? err.message : '拒绝请求失败，请稍后重试。';
  } finally {
    decidingAction.value = null;
  }
}

async function handleSwitchAccount(): Promise<void> {
  if (switchingAccount.value || deciding.value) return;
  switchingAccount.value = true;
  try {
    if (activeCode.value) {
      savePendingDeviceCode(activeCode.value);
    }
    await session.logout();
  } finally {
    switchingAccount.value = false;
  }
}

watch(
  () => session.status.value,
  (nextStatus, prevStatus) => {
    if (
      nextStatus === 'authenticated' &&
      prevStatus !== 'authenticated' &&
      viewState.value !== 'approved' &&
      viewState.value !== 'denied'
    ) {
      void syncAuthenticatedState();
    }
  },
);

onMounted(() => {
  captureInitialCodeFromBrowser();
  void initDeviceAuthView();
});
</script>

<template>
  <div class="scs-app-page scs-device-view" data-scs-own-header>
    <div class="scs-device-shell">
      <StateBlock v-if="!apiAvailable" state="disabled" />

      <StateBlock
        v-else-if="session.status.value === 'unknown' || session.status.value === 'loading'"
        state="loading"
      />

      <StateBlock
        v-else-if="session.status.value === 'unavailable'"
        state="error"
        title="暂时无法连接授权服务"
        text="无法连接账号与设备认证服务，请检查网络后重试。"
        @retry="initDeviceAuthView"
      />

      <StateBlock
        v-else-if="session.status.value !== 'authenticated' || !user"
        state="login"
        :return-to="signedOutReturnTo"
        title="请先登录 SCSWiki 账号"
        text="登录后即可核对终端显示的 8 位代码并决定是否授权该设备投稿。"
      />

      <!-- Authenticated States -->
      <StateBlock v-else-if="viewState === 'loading'" state="loading" title="正在核实设备代码…" />

      <StateBlock
        v-else-if="viewState === 'error'"
        state="error"
        title="暂时无法核实该设备代码"
        :text="loadErrorMessage || '请稍后重试，或重新输入终端显示的 8 位代码。'"
        @retry="activeCode ? runInspect(activeCode) : resetToManualEntry()"
      />

      <!-- 1. No code: Manual 8-char input -->
      <section
        v-else-if="viewState === 'no-code'"
        class="scs-card scs-device-card"
        aria-labelledby="scs-device-nocode-heading"
      >
        <div class="scs-device-emblem" aria-hidden="true">
          <span class="scs-device-emblem__tile">
            <img :src="withSiteBase('/logo.svg')" alt="" width="24" height="24" />
          </span>
          <span class="scs-device-emblem__connector" />
          <span class="scs-device-emblem__tile scs-device-emblem__tile--terminal">
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              stroke-width="2.1"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="5 8 10 12 5 16" />
              <line x1="12" y1="16" x2="19" y2="16" />
            </svg>
          </span>
        </div>

        <div class="scs-device-card__intro">
          <h2 id="scs-device-nocode-heading" class="scs-device-card__title">授权命令行工具</h2>
          <p class="scs-device-card__sub">
            先在终端运行 <code class="scs-mono">npx -y scswiki login</code>，再输入终端显示的 8
            位代码。
          </p>
        </div>

        <form class="scs-device-manual-form" novalidate @submit.prevent="handleManualCodeSubmit">
          <FieldRow
            :id="codeInputId"
            label="输入终端显示的 8 位代码"
            required
            help="格式为 XXXX-XXXX，不区分大小写。"
            :error="manualCodeError || undefined"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                ref="manualCodeInputEl"
                v-model="manualCodeInput"
                name="userCode"
                type="text"
                maxlength="12"
                autocorrect="off"
                autocapitalize="characters"
                spellcheck="false"
                autocomplete="off"
                placeholder="XXXX-XXXX"
                class="scs-input scs-mono scs-device-manual-input"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : undefined"
                @input="manualCodeError = ''"
              />
            </template>
          </FieldRow>

          <button type="submit" class="scs-btn scs-btn--primary scs-device-full-btn">继续</button>
        </form>
      </section>

      <!-- 2. Decision Card (Strict §4.1 Order & device-auth-desktop-v01.jpg Visual Fidelity) -->
      <section
        v-else-if="viewState === 'decision' && inspected"
        class="scs-card scs-device-card"
        aria-labelledby="scs-device-decision-heading"
      >
        <div class="scs-device-emblem" aria-hidden="true">
          <span class="scs-device-emblem__tile">
            <img :src="withSiteBase('/logo.svg')" alt="" width="24" height="24" />
          </span>
          <span class="scs-device-emblem__connector" />
          <span class="scs-device-emblem__tile scs-device-emblem__tile--terminal">
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              stroke-width="2.1"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="5 8 10 12 5 16" />
              <line x1="12" y1="16" x2="19" y2="16" />
            </svg>
          </span>
        </div>

        <!-- Step 1: Heading & Signed-in Account + Switch Account -->
        <div class="scs-device-card__intro">
          <h2 id="scs-device-decision-heading" class="scs-device-card__title">
            允许这台设备使用你的账号投稿？
          </h2>

          <div class="scs-device-account-bar">
            <span class="scs-device-account-bar__who">
              <span class="scs-avatar scs-device-account-bar__avatar" aria-hidden="true">
                <img v-if="user.avatarUrl" :src="user.avatarUrl" alt="" />
                <span v-else>{{ avatarInitial }}</span>
              </span>
              <strong>{{ user.displayName }}</strong>
              <span class="scs-mono scs-device-account-bar__handle">@{{ user.handle }}</span>
            </span>
            <button
              type="button"
              class="scs-device-switch-btn"
              :disabled="switchingAccount || deciding"
              @click="handleSwitchAccount"
            >
              不是你？切换账号
            </button>
          </div>
        </div>

        <!-- Step 2: Large Monospace User Code + Required Code-Match Checkbox -->
        <div class="scs-device-code-box">
          <span class="scs-device-code-box__eyebrow">终端设备验证码</span>
          <strong class="scs-device-code-box__code scs-mono">{{ formattedActiveCode }}</strong>

          <label :for="confirmCodeId" class="scs-device-code-confirm">
            <input
              :id="confirmCodeId"
              v-model="codeConfirmed"
              type="checkbox"
              :disabled="deciding"
            />
            <span>终端里显示的是同一个代码</span>
          </label>
        </div>

        <!-- Step 3: Self-Reported Client Metadata & Conditional Cross-Network Warning -->
        <div class="scs-device-meta">
          <div class="scs-device-meta__row">
            <span class="scs-device-meta__client scs-mono">{{
              formatClientSummary(inspected.client)
            }}</span>
            <span aria-hidden="true">·</span>
            <time class="scs-tabular" :datetime="inspected.createdAt">
              {{ formatDateTime(inspected.createdAt) }}
            </time>
          </div>
          <p class="scs-device-meta__note">以上信息由客户端自行报告</p>
        </div>

        <div v-if="isReviewOnly" class="scs-device-net-warn" role="status">
          <span class="scs-device-net-warn__icon" aria-hidden="true">!</span>
          <span>
            当前全局超级管理员账号专用于审核治理（专职审核 · 不参与贡献），不支持授权 CLI / MCP
            投稿令牌，请点击上方「切换账号」使用个人共建账号授权。
          </span>
        </div>

        <div v-if="!inspected.sameNetwork" class="scs-device-net-warn" role="alert">
          <span class="scs-device-net-warn__icon" aria-hidden="true">!</span>
          <span>这个请求来自另一个网络。如果不是你刚刚在终端发起的，请拒绝。</span>
        </div>

        <!-- Step 4: Permissions Box (Allowed vs Physically Impossible) -->
        <div class="scs-device-perms">
          <div class="scs-device-perms__group scs-device-perms__group--allow">
            <div class="scs-device-perms__label">
              <span
                class="scs-device-perms__badge scs-device-perms__badge--allow"
                aria-hidden="true"
                >✓</span
              >
              <strong>允许执行</strong>
            </div>

            <div class="scs-device-perms__items">
              <div class="scs-device-perms__always">
                <span class="scs-device-perms__check-mark" aria-hidden="true">✓</span>
                <span>读取我的投稿、附件状态和贡献值</span>
              </div>

              <label
                :for="grantWriteId"
                class="scs-device-perms__write"
                :class="{ 'is-disabled': !writeRequested }"
              >
                <input
                  :id="grantWriteId"
                  v-model="grantWrite"
                  type="checkbox"
                  :disabled="!writeRequested || deciding"
                />
                <span>
                  新建、修改、提交和撤回我的投稿，上传资料文件
                  <em v-if="!writeRequested" class="scs-device-perms__unrequested"
                    >（客户端仅申请只读）</em
                  >
                </span>
              </label>
            </div>
          </div>

          <div class="scs-device-perms__group scs-device-perms__group--deny">
            <div class="scs-device-perms__label">
              <span class="scs-device-perms__badge scs-device-perms__badge--deny" aria-hidden="true"
                >⊘</span
              >
              <strong>令牌物理隔离，无法用于以下操作</strong>
            </div>

            <ul class="scs-device-perms__deny-list" role="list">
              <li v-for="item in PROHIBITED_CAPABILITIES" :key="item">{{ item }}</li>
            </ul>
          </div>
        </div>

        <!-- Step 5: Token Lifetime -->
        <p class="scs-device-validity scs-tabular">
          授权有效期 {{ inspected.tokenExpiresInDays }} 天。
        </p>

        <p v-if="decisionError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ decisionError }}</span>
        </p>

        <!-- Step 6: Action Buttons (Deny receives focus first; Approve disabled until codeConfirmed) -->
        <div class="scs-device-actions">
          <button
            ref="denyButtonEl"
            type="button"
            class="scs-btn scs-btn--secondary scs-device-actions__btn"
            :disabled="deciding"
            @click="handleDeny"
          >
            {{ decidingAction === 'deny' ? '正在拒绝…' : '拒绝' }}
          </button>

          <AsyncButton
            type="button"
            kind="primary"
            class="scs-device-actions__btn"
            :pending="decidingAction === 'authorize'"
            :disabled="!codeConfirmed || deciding || isReviewOnly"
            @click="handleAuthorize"
          >
            允许
          </AsyncButton>
        </div>
      </section>

      <!-- 3. Approved -->
      <section
        v-else-if="viewState === 'approved'"
        class="scs-card scs-device-card scs-device-result"
        role="status"
        aria-labelledby="scs-device-approved-heading"
      >
        <span class="scs-device-result__icon scs-device-result__icon--ok" aria-hidden="true"
          >✓</span
        >
        <h2 id="scs-device-approved-heading" class="scs-device-card__title">
          已授权。请回到终端继续。
        </h2>
        <p class="scs-device-card__sub">可以随时在“我的账号”中撤销。</p>
        <div class="scs-device-result__actions">
          <a :href="withSiteBase('/account/#tokens')" class="scs-btn scs-btn--secondary">
            查看我的账号令牌
          </a>
        </div>
      </section>

      <!-- 4. Denied -->
      <section
        v-else-if="viewState === 'denied'"
        class="scs-card scs-device-card scs-device-result"
        role="status"
        aria-labelledby="scs-device-denied-heading"
      >
        <span class="scs-device-result__icon scs-device-result__icon--muted" aria-hidden="true"
          >×</span
        >
        <h2 id="scs-device-denied-heading" class="scs-device-card__title">
          已拒绝。终端不会获得任何权限。
        </h2>
        <div class="scs-device-result__actions">
          <button type="button" class="scs-btn scs-btn--secondary" @click="resetToManualEntry">
            输入其他代码
          </button>
          <a :href="withSiteBase('/account/')" class="scs-btn scs-btn--secondary"> 返回我的账号 </a>
        </div>
      </section>

      <!-- 5. user_code_invalid -->
      <section
        v-else-if="viewState === 'invalid'"
        class="scs-card scs-device-card scs-device-result"
        role="alert"
        aria-labelledby="scs-device-invalid-heading"
      >
        <span class="scs-device-result__icon scs-device-result__icon--err" aria-hidden="true"
          >!</span
        >
        <h2 id="scs-device-invalid-heading" class="scs-device-card__title">设备代码无效或已过期</h2>
        <p class="scs-device-card__sub">{{ invalidMessage }}</p>
        <div class="scs-device-result__actions">
          <button type="button" class="scs-btn scs-btn--primary" @click="resetToManualEntry">
            输入其他代码
          </button>
        </div>
      </section>

      <!-- 6. token_limit -->
      <section
        v-else-if="viewState === 'limit'"
        class="scs-card scs-device-card scs-device-result"
        role="alert"
        aria-labelledby="scs-device-limit-heading"
      >
        <span class="scs-device-result__icon scs-device-result__icon--warn" aria-hidden="true"
          >!</span
        >
        <h2 id="scs-device-limit-heading" class="scs-device-card__title">有效令牌数量已达上限</h2>
        <p class="scs-device-card__sub">{{ limitMessage }}</p>
        <div class="scs-device-result__actions">
          <a :href="withSiteBase('/account/#tokens')" class="scs-btn scs-btn--primary">
            前往管理令牌
          </a>
        </div>
      </section>
    </div>
  </div>
</template>

<style>
.scs-device-view {
  display: flex;
  justify-content: center;
  margin-block: 16px 40px;
}

.scs-device-shell {
  width: 100%;
  max-width: 536px;
  min-width: 0;
}

.scs-device-card {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.scs-device-emblem {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.scs-device-emblem__tile {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  border: 1px solid var(--scs-line);
  background: var(--scs-bg-page);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  flex: none;
}

.scs-device-emblem__tile--terminal {
  background: #18181b;
  border-color: #27272a;
  color: #ffffff;
}

:root.dark .scs-device-emblem__tile img,
.dark .scs-device-emblem__tile img {
  filter: brightness(0) invert(0.93);
}

:root.dark .scs-device-emblem__tile--terminal,
.dark .scs-device-emblem__tile--terminal {
  background: #242838;
  border-color: var(--scs-line-strong);
  color: var(--scs-text-primary);
}

.scs-device-emblem__connector {
  width: 24px;
  border-top: 1.5px dashed var(--scs-line-strong);
}

.scs-device-card__intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
}

.scs-device-card__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
}

.scs-device-card__sub {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-device-account-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  font-size: 13px;
  color: var(--scs-text-secondary);
}

.scs-device-account-bar__who {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--scs-text-primary);
}

.scs-device-account-bar__avatar {
  width: 22px;
  height: 22px;
  font-size: 11px;
}

.scs-device-account-bar__handle {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-device-switch-btn {
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--scs-brand);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 550;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.scs-device-switch-btn:hover:not(:disabled) {
  color: var(--scs-brand-hover);
}

.scs-device-switch-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.scs-device-code-box {
  padding: 18px 16px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.scs-device-code-box__eyebrow {
  color: var(--scs-info-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
}

.scs-device-code-box__code {
  color: var(--scs-brand);
  font-size: clamp(24px, 6vw, 32px);
  font-weight: 700;
  line-height: 1.18;
  letter-spacing: 0.12em;
  user-select: all;
}

.scs-device-code-confirm {
  margin-top: 4px;
  padding-top: 10px;
  width: 100%;
  border-top: 1px solid color-mix(in srgb, var(--scs-brand-border) 75%, transparent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 560;
  line-height: 1.45;
  cursor: pointer;
}

.scs-device-code-confirm input[type='checkbox'] {
  width: 17px;
  height: 17px;
  flex: none;
  cursor: pointer;
}

.scs-device-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  text-align: center;
}

.scs-device-meta__row {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.45;
}

.scs-device-meta__client {
  color: var(--scs-text-primary);
  font-weight: 560;
}

.scs-device-meta__note {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12px !important;
  line-height: 1.4 !important;
}

.scs-device-net-warn {
  padding: 11px 13px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text);
  display: flex;
  align-items: flex-start;
  gap: 9px;
  font-size: 13px;
  font-weight: 530;
  line-height: 1.5;
}

.scs-device-net-warn__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 9999px;
  border: 1px solid currentColor;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

.scs-device-perms {
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  overflow: hidden;
}

.scs-device-perms__group {
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.scs-device-perms__group + .scs-device-perms__group {
  border-top: 1px solid var(--scs-line);
}

.scs-device-perms__group--allow {
  background: color-mix(in srgb, var(--scs-success-bg) 42%, var(--scs-bg-page));
}

.scs-device-perms__label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  color: var(--scs-text-primary);
}

.scs-device-perms__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  flex: none;
}

.scs-device-perms__badge--allow {
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-device-perms__badge--deny {
  background: var(--scs-danger-bg);
  border: 1px solid var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-device-perms__items {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--scs-text-primary);
}

.scs-device-perms__always {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.scs-device-perms__check-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  flex: none;
  color: var(--scs-success-text);
  font-weight: 700;
}

.scs-device-perms__write {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}

.scs-device-perms__write.is-disabled {
  color: var(--scs-text-subtle);
  cursor: default;
}

.scs-device-perms__write input[type='checkbox'] {
  margin-top: 2px;
  width: 17px;
  height: 17px;
  flex: none;
  cursor: inherit;
}

.scs-device-perms__unrequested {
  font-style: normal;
  color: var(--scs-text-subtle);
  font-size: 12px;
}

.scs-device-perms__deny-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-device-perms__deny-list li {
  margin: 0 !important;
  padding: 2px 8px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-page);
  color: var(--scs-text-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.scs-device-validity {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12.5px !important;
  line-height: 1.4 !important;
  text-align: center;
}

.scs-device-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.scs-device-actions__btn,
.scs-device-full-btn {
  width: 100%;
}

.scs-device-manual-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-device-manual-input {
  text-align: center;
  font-size: 18px;
  font-weight: 650;
  letter-spacing: 0.12em;
}

.scs-device-result {
  align-items: center;
  text-align: center;
  padding-block: 32px;
}

.scs-device-result__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 9999px;
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
}

.scs-device-result__icon--ok {
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-device-result__icon--muted {
  background: var(--scs-bg-soft);
  border: 1px solid var(--scs-line);
  color: var(--scs-text-secondary);
}

.scs-device-result__icon--err {
  background: var(--scs-danger-bg);
  border: 1px solid var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-device-result__icon--warn {
  background: var(--scs-warning-bg);
  border: 1px solid var(--scs-warning-border);
  color: var(--scs-warning-text);
}

.scs-device-result__actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}

@media (max-width: 480px) {
  .scs-device-card {
    padding: 20px 16px;
  }

  .scs-device-actions {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
