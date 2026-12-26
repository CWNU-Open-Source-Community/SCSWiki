<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { z } from 'zod';
import {
  linkConfirmResponseSchema,
  linkDeclineResponseSchema,
  mergeResponseSchema,
} from '@scswiki/shared/contracts/auth';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, formatErrorCode, useApi } from '../../api/client';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import StateBlock from '../ui/StateBlock.vue';

type MergeResult = z.infer<typeof mergeResponseSchema>;

const session = useSession();
const query = useQueryParams(['status', 'code', 'linked', 'returnTo'] as const);

const completingOk = ref(false);
const okError = ref('');
const linkConfirmPending = ref(false);
const linkDeclinePending = ref(false);
const mergePending = ref(false);
const actionError = ref('');
const actionSuccess = ref('');
const mergeResult = ref<MergeResult | null>(null);

let redirectTimer: ReturnType<typeof setTimeout> | null = null;

const statusParam = computed(() => query.values.value.status.trim());
const codeParam = computed(() => query.values.value.code.trim());
const isLinked = computed(() => query.values.value.linked.trim() === '1');
const safeReturnTo = computed(() => session.sanitizeReturnTo(query.values.value.returnTo));
const safeReturnHref = computed(() => withSiteBase(safeReturnTo.value));

const loginToConfirmHref = computed(() => {
  const callbackTarget = `/account/return?status=link_required&returnTo=${encodeURIComponent(safeReturnTo.value)}`;
  return session.loginHref(callbackTarget);
});

const mergeLoginReturnPath = computed(
  () => `/account/return?status=merge_available&returnTo=${encodeURIComponent(safeReturnTo.value)}`,
);

const errorSummary = computed<{ title: string; detail: string; tip: string }>(() => {
  const rawCode = codeParam.value;
  switch (rawCode) {
    case 'oauth_denied':
      return {
        title: '已取消第三方账号授权',
        detail: formatErrorCode('oauth_denied', { kind: 'validation' }),
        tip: '你可以重新选择第三方登录，或直接使用校园网直连的邮箱 6 位验证码免密登录。',
      };
    case 'oauth_state_invalid':
      return {
        title: '登录校验状态已失效',
        detail: formatErrorCode('oauth_state_invalid', { kind: 'conflict' }),
        tip: '可能是登录页面停留时间过长或跨浏览器打开了回调链接，请重新发起登录。',
      };
    case 'oauth_exchange_failed':
      return {
        title: '第三方授权验证未完成',
        detail: formatErrorCode('oauth_exchange_failed', { kind: 'server' }),
        tip: '第三方平台令牌交换失败，请稍后重试，或优先使用邮箱验证码登录。',
      };
    case 'oauth_provider_unreachable':
      return {
        title: '暂时无法连接第三方登录服务',
        detail: formatErrorCode('oauth_provider_unreachable', { kind: 'offline' }),
        tip: '校园网环境下推荐优先使用「邮箱 6 位验证码免密登录」，直连稳定且同邮箱自动合并积分。',
      };
    case 'account_suspended':
      return {
        title: '账号当前处于暂停状态',
        detail: formatErrorCode('account_suspended', { kind: 'forbidden' }),
        tip: '如对账号状态有疑问，可通过知识库反馈渠道联系 SCSWiki 维护组核实。',
      };
    case 'identity_in_use':
      return {
        title: '该第三方账号已绑定至其他账号',
        detail: formatErrorCode('identity_in_use', { kind: 'conflict' }),
        tip: '如需更换绑定关系，请先登录原绑定账号解绑，或在满足合并条件时执行账号合并。',
      };
    default:
      return {
        title: '登录回调未能完成',
        detail: rawCode
          ? formatErrorCode(rawCode, { kind: 'validation' })
          : '未识别到有效的登录回调参数，请重新发起登录。',
        tip: '请返回登录页重新尝试登录。',
      };
  }
});

function clearRedirectTimer(): void {
  if (redirectTimer) {
    clearTimeout(redirectTimer);
    redirectTimer = null;
  }
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `merge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function processCallbackState(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  clearRedirectTimer();
  actionError.value = '';
  actionSuccess.value = '';
  okError.value = '';

  const currentStatus = statusParam.value;

  if (currentStatus === 'ok') {
    completingOk.value = true;
    try {
      await session.refresh();
      if (isLinked.value) {
        redirectTimer = setTimeout(() => {
          window.location.replace(safeReturnHref.value);
        }, 1_400);
      } else {
        window.location.replace(safeReturnHref.value);
      }
    } catch (err) {
      okError.value = err instanceof ApiError ? err.message : '同步登录会话失败，请稍后重试。';
    } finally {
      completingOk.value = false;
    }
    return;
  }

  if (currentStatus === 'link_required') {
    if (session.hasSessionHint()) {
      await session.ensure();
    }
    return;
  }

  if (currentStatus === 'merge_available') {
    await session.ensure();
  }
}

async function handleConfirmLink(): Promise<void> {
  if (linkConfirmPending.value) return;
  linkConfirmPending.value = true;
  actionError.value = '';

  try {
    const res = await useApi().request(ROUTES.authLinkConfirm, {
      method: 'POST',
      body: {},
      schema: linkConfirmResponseSchema,
    });
    await session.refresh();
    actionSuccess.value = `已成功将 ${res.identity.label} 关联至当前账号，正在跳转…`;
    if (typeof window !== 'undefined') {
      redirectTimer = setTimeout(() => {
        window.location.replace(safeReturnHref.value);
      }, 900);
    }
  } catch (err) {
    actionError.value = err instanceof ApiError ? err.message : '确认关联失败，请稍后再试。';
  } finally {
    linkConfirmPending.value = false;
  }
}

async function handleDeclineLink(): Promise<void> {
  if (linkDeclinePending.value) return;
  linkDeclinePending.value = true;
  actionError.value = '';

  try {
    const res = await useApi().request(ROUTES.authLinkDecline, {
      method: 'POST',
      body: {},
      schema: linkDeclineResponseSchema,
    });
    if (res.authenticated) {
      session.setAuthenticatedSession(res);
      if (typeof window !== 'undefined') {
        window.location.replace(safeReturnHref.value);
      }
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.assign(session.loginHref(safeReturnTo.value));
    }
  } catch (err) {
    actionError.value = err instanceof ApiError ? err.message : '操作失败，请稍后再试。';
  } finally {
    linkDeclinePending.value = false;
  }
}

async function handleConfirmMerge(): Promise<void> {
  if (mergePending.value) return;
  mergePending.value = true;
  actionError.value = '';

  try {
    const res = await session.withStepUp(() =>
      useApi().request(ROUTES.authMerge, {
        method: 'POST',
        body: { confirm: true },
        idempotencyKey: makeIdempotencyKey(),
        schema: mergeResponseSchema,
      }),
    );
    mergeResult.value = res;
    await session.refresh();
  } catch (err) {
    actionError.value = err instanceof ApiError ? err.message : '账号合并未完成，请稍后重试。';
  } finally {
    mergePending.value = false;
  }
}

onMounted(() => {
  void processCallbackState();
});

watch(
  () => [statusParam.value, codeParam.value, isLinked.value, safeReturnTo.value] as const,
  () => {
    void processCallbackState();
  },
);

onBeforeUnmount(() => {
  clearRedirectTimer();
});
</script>

<template>
  <div class="scs-app-page scs-oauth-return">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <!-- 1. status === 'ok' -->
    <template v-else-if="statusParam === 'ok'">
      <StateBlock
        v-if="okError"
        state="error"
        title="登录状态同步失败"
        :text="okError"
        @retry="processCallbackState"
      />

      <section v-else-if="isLinked" class="scs-card scs-return-card" role="status">
        <div class="scs-return-card__badge scs-return-card__badge--success" aria-hidden="true">
          ✓
        </div>
        <h2 class="scs-return-card__title">已自动关联到你原有的账号</h2>
        <p class="scs-return-card__desc">
          第三方身份已关联至当前知识库账号，贡献值、投稿记录与历史提交认领保持同一账号累计。
        </p>
        <div class="scs-return-card__actions">
          <a :href="safeReturnHref" class="scs-btn scs-btn--primary">继续前往目标页面</a>
        </div>
      </section>

      <StateBlock
        v-else
        state="loading"
        :title="completingOk ? '正在同步登录会话…' : '登录成功，正在跳转…'"
      >
        <div class="scs-return-card__actions">
          <a :href="safeReturnHref" class="scs-btn scs-btn--secondary">
            如未自动跳转，请点击此处继续
          </a>
        </div>
      </StateBlock>
    </template>

    <!-- 2. status === 'link_required' -->
    <section v-else-if="statusParam === 'link_required'" class="scs-card scs-return-card">
      <div class="scs-return-card__badge scs-return-card__badge--brand" aria-hidden="true">⇄</div>
      <h2 class="scs-return-card__title">确认关联已有账号</h2>
      <p class="scs-return-card__lead">这个邮箱已有账号。请先用原来的方式登录，再确认关联。</p>
      <p class="scs-return-card__desc">
        确认关联后，新登录方式将绑定到你的原有账号名下，不会产生重复账号，贡献值保持统一累计。
      </p>

      <div
        v-if="session.status.value === 'authenticated' && session.user.value"
        class="scs-return-card__current"
      >
        当前已登录账号：<strong>{{ session.user.value.displayName }}</strong> （@{{
          session.user.value.handle
        }}
        · {{ session.user.value.totalPoints }} 贡献值）
      </div>

      <p v-if="actionSuccess" role="status" class="scs-return-card__ok">
        {{ actionSuccess }}
      </p>
      <p v-if="actionError" role="alert" class="scs-field-row__error">
        <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
        <span>{{ actionError }}</span>
      </p>

      <div class="scs-return-card__actions">
        <AsyncButton
          v-if="session.status.value === 'authenticated' && session.user.value"
          type="button"
          kind="primary"
          :pending="linkConfirmPending"
          :disabled="linkDeclinePending"
          @click="handleConfirmLink"
        >
          确认关联到当前账号
        </AsyncButton>
        <a v-else :href="loginToConfirmHref" class="scs-btn scs-btn--primary">去登录并关联</a>

        <AsyncButton
          type="button"
          kind="secondary"
          :pending="linkDeclinePending"
          :disabled="linkConfirmPending"
          @click="handleDeclineLink"
        >
          这不是我的账号（创建独立新账号）
        </AsyncButton>
      </div>
    </section>

    <!-- 3. status === 'merge_available' -->
    <template v-else-if="statusParam === 'merge_available'">
      <StateBlock
        v-if="session.status.value === 'unknown' || session.status.value === 'loading'"
        state="loading"
      />

      <StateBlock
        v-else-if="session.status.value !== 'authenticated' || !session.user.value"
        state="login"
        :return-to="mergeLoginReturnPath"
        text="请先登录需要保留的主账号，再执行账号合并。"
      />

      <section v-else-if="mergeResult" class="scs-card scs-return-card" role="status">
        <div class="scs-return-card__badge scs-return-card__badge--success" aria-hidden="true">
          ✓
        </div>
        <h2 class="scs-return-card__title">账号合并已完成</h2>
        <p class="scs-return-card__desc">
          外部身份与历史贡献记录已全部归并至当前账号
          <strong>{{ session.user.value.displayName }}</strong
          >（@{{ session.user.value.handle }}）。
        </p>

        <dl class="scs-merge-summary">
          <div class="scs-merge-summary__item">
            <dt>合并后总贡献值</dt>
            <dd class="scs-merge-summary__points scs-tabular">
              {{ mergeResult.totalPoints }} 贡献值
            </dd>
          </div>
          <div class="scs-merge-summary__item">
            <dt>迁移登录方式</dt>
            <dd class="scs-tabular">{{ mergeResult.moved.identities }} 项</dd>
          </div>
          <div class="scs-merge-summary__item">
            <dt>迁移投稿记录</dt>
            <dd class="scs-tabular">{{ mergeResult.moved.submissions }} 份</dd>
          </div>
          <div class="scs-merge-summary__item">
            <dt>迁移 QQ 绑定</dt>
            <dd class="scs-tabular">{{ mergeResult.moved.qqBindings }} 项</dd>
          </div>
          <div class="scs-merge-summary__item">
            <dt>迁移历史认领</dt>
            <dd class="scs-tabular">{{ mergeResult.moved.gitClaims }} 项</dd>
          </div>
        </dl>

        <div class="scs-return-card__actions">
          <a :href="safeReturnHref" class="scs-btn scs-btn--primary">完成并继续</a>
        </div>
      </section>

      <section v-else class="scs-card scs-return-card">
        <div class="scs-return-card__badge scs-return-card__badge--brand" aria-hidden="true">⊕</div>
        <h2 class="scs-return-card__title">发现可合并的已有账号</h2>
        <p class="scs-return-card__desc">
          该第三方登录方式已关联过另一个知识库账号。确认合并后，系统将执行以下归并操作：
        </p>
        <ul class="scs-return-card__list">
          <li>
            将原账号名下的<strong
              >登录方式、投稿记录、累计贡献值、QQ 机器人绑定与历史 Git 提交认领</strong
            >全部迁移至当前账号（<strong>{{ session.user.value.displayName }}</strong> · @{{
              session.user.value.handle
            }}）。
          </li>
          <li>
            合并过程受二次安全验证保护，合并完成后原重复账号将停用归档，<strong>不可撤销</strong>。
          </li>
        </ul>

        <p v-if="actionError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ actionError }}</span>
        </p>

        <div class="scs-return-card__actions">
          <AsyncButton
            type="button"
            kind="primary"
            :pending="mergePending"
            @click="handleConfirmMerge"
          >
            确认合并账号
          </AsyncButton>
          <a :href="safeReturnHref" class="scs-btn scs-btn--secondary">暂不合并，返回原页面</a>
        </div>
      </section>
    </template>

    <!-- 4. status === 'error' or unrecognized callback -->
    <section v-else class="scs-card scs-return-card scs-return-card--error" role="alert">
      <div class="scs-return-card__badge scs-return-card__badge--danger" aria-hidden="true">!</div>
      <h2 class="scs-return-card__title">{{ errorSummary.title }}</h2>
      <p class="scs-return-card__lead">{{ errorSummary.detail }}</p>
      <p class="scs-return-card__desc">{{ errorSummary.tip }}</p>

      <div class="scs-return-card__actions">
        <a :href="session.loginHref(safeReturnTo)" class="scs-btn scs-btn--primary"> 重新登录 </a>
        <a
          v-if="codeParam === 'identity_in_use'"
          :href="withSiteBase('/account/identities')"
          class="scs-btn scs-btn--secondary"
        >
          管理账号绑定
        </a>
        <a :href="withSiteBase('/')" class="scs-btn scs-btn--secondary">返回知识库首页</a>
      </div>
    </section>
  </div>
</template>

<style>
.scs-oauth-return {
  max-width: 560px;
  margin: 16px auto 36px;
}

.scs-return-card {
  padding: 26px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-return-card--error {
  border-color: var(--scs-danger-border);
}

.scs-return-card__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
}

.scs-return-card__badge--brand {
  background: var(--scs-brand-soft);
  border: 1px solid var(--scs-brand-border);
  color: var(--scs-brand);
}

.scs-return-card__badge--success {
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-return-card__badge--danger {
  background: var(--scs-danger-bg);
  border: 1px solid var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-return-card__title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
}

.scs-return-card__lead {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 14.5px !important;
  font-weight: 600 !important;
  line-height: 1.55 !important;
}

.scs-return-card__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
}

.scs-return-card__current {
  padding: 10px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 8px;
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 13.5px;
  line-height: 1.5;
}

.scs-return-card__ok {
  margin: 0 !important;
  padding: 10px 14px;
  border: 1px solid var(--scs-success-border);
  border-radius: 8px;
  background: var(--scs-success-bg);
  color: var(--scs-success-text) !important;
  font-size: 13.5px !important;
  font-weight: 500;
}

.scs-return-card__list {
  margin: 0 !important;
  padding-inline-start: 1.3em !important;
  display: grid;
  gap: 8px;
  color: var(--scs-text-secondary);
  font-size: 13.5px;
  line-height: 1.6;
}

.scs-return-card__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
}

.scs-merge-summary {
  margin: 4px 0 !important;
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-soft);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 12px;
}

.scs-merge-summary__item {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.scs-merge-summary__item dt {
  color: var(--scs-text-subtle);
  font-size: 12px;
  font-weight: 500;
}

.scs-merge-summary__item dd {
  margin: 0;
  color: var(--scs-text-primary);
  font-size: 15px;
  font-weight: 640;
}

.scs-merge-summary__points {
  color: var(--scs-brand) !important;
}

@media (max-width: 480px) {
  .scs-return-card {
    padding: 20px 18px;
  }
}
</style>
