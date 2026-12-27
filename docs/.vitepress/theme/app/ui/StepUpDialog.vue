<script setup lang="ts">
import { nextTick, ref, useId, watch } from 'vue';
import {
  authProvidersResponseSchema,
  emailRequestResponseSchema,
  emailVerifyResponseSchema,
  oauthStartResponseSchema,
} from '@scswiki/shared/contracts/auth';
import { ROUTES } from '@scswiki/shared/routes';
import { ApiError, useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import FieldRow from './FieldRow.vue';

const session = useSession();
const uid = useId();
const titleId = `scs-stepup-title-${uid}`;
const codeInputId = `scs-stepup-code-${uid}`;

const dialogEl = ref<HTMLDialogElement | null>(null);
const codeInputEl = ref<HTMLInputElement | null>(null);

const mode = ref<'otp' | 'no-email'>('otp');
const challengeId = ref('');
const code = ref('');
const sending = ref(false);
const verifying = ref(false);
const oauthLoading = ref<'github' | 'google' | null>(null);
const resendCooldown = ref(0);
const verifyCooldown = ref(0);
const errorMessage = ref('');
const statusMessage = ref('');
const availableOauth = ref<Array<{ id: 'github' | 'google'; label: string }>>([
  { id: 'github', label: 'GitHub' },
  { id: 'google', label: 'Google' },
]);

function openNativeModal(): void {
  const el = dialogEl.value;
  if (!el || el.open) return;
  if (typeof el.showModal === 'function') {
    el.showModal();
  } else {
    el.setAttribute('open', '');
  }
}

function closeNativeModal(): void {
  const el = dialogEl.value;
  if (!el || !el.open) return;
  el.returnValue = '';
  if (typeof el.close === 'function') {
    el.close();
  } else {
    el.removeAttribute('open');
  }
}

async function loadOauthProviders(): Promise<void> {
  try {
    const res = await useApi().request(ROUTES.authProviders, {
      method: 'GET',
      schema: authProvidersResponseSchema,
    });
    const filtered = res.items.filter(
      (item): item is { id: 'github' | 'google'; label: string; available: boolean } =>
        (item.id === 'github' || item.id === 'google') && item.available,
    );
    if (filtered.length > 0) {
      availableOauth.value = filtered.map(({ id, label }) => ({ id, label }));
    }
  } catch {
    // Keep default GitHub / Google fallback buttons.
  }
}

async function requestStepUpCode(): Promise<void> {
  if (sending.value) return;
  sending.value = true;
  errorMessage.value = '';
  statusMessage.value = '';

  try {
    const res = await useApi().request(ROUTES.authEmailRequest, {
      method: 'POST',
      body: { purpose: 'step_up' },
      schema: emailRequestResponseSchema,
    });
    challengeId.value = res.challengeId;
    resendCooldown.value = res.resendAfterSeconds || 60;
    mode.value = 'otp';
    statusMessage.value = '验证码已发送至账号绑定邮箱，有效期 10 分钟。';
    await nextTick();
    codeInputEl.value?.focus();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'no_email_identity') {
        mode.value = 'no-email';
        await loadOauthProviders();
        return;
      }
      if (err.retryAfterSeconds) {
        resendCooldown.value = err.retryAfterSeconds;
      }
      errorMessage.value = err.message;
    } else {
      errorMessage.value = '发送验证码失败，请稍后重试。';
    }
  } finally {
    sending.value = false;
  }
}

async function handleVerifySubmit(): Promise<void> {
  if (verifying.value) return;
  const trimmedCode = code.value.trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    errorMessage.value = '请输入 6 位数字验证码。';
    return;
  }
  if (!challengeId.value) {
    errorMessage.value = '请先获取 6 位验证码。';
    return;
  }

  verifying.value = true;
  errorMessage.value = '';

  try {
    await useApi().request(ROUTES.authEmailVerify, {
      method: 'POST',
      body: {
        challengeId: challengeId.value,
        code: trimmedCode,
      },
      schema: emailVerifyResponseSchema,
    });
    closeNativeModal();
    session.resolveStepUp(true);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        verifyCooldown.value = err.retryAfterSeconds;
      }
      errorMessage.value = err.message;
    } else {
      errorMessage.value = '安全验证未通过，请重试。';
    }
  } finally {
    verifying.value = false;
  }
}

async function startOauthReauth(provider: 'github' | 'google'): Promise<void> {
  if (oauthLoading.value) return;
  oauthLoading.value = provider;
  errorMessage.value = '';

  const returnTo =
    typeof window !== 'undefined'
      ? session.sanitizeReturnTo(
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
        )
      : '/account/';

  try {
    const res = await useApi().request(ROUTES.authOauthStart(provider), {
      method: 'POST',
      body: {
        intent: 'login',
        returnTo,
      },
      schema: oauthStartResponseSchema,
    });
    if (typeof window !== 'undefined') {
      window.location.assign(res.authorizeUrl);
    }
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError ? err.message : '无法跳转到第三方登录，请稍后再试。';
  } finally {
    oauthLoading.value = null;
  }
}

function cancelDialog(): void {
  if (verifying.value) return;
  closeNativeModal();
  session.resolveStepUp(false);
}

function handleNativeClose(): void {
  if (dialogEl.value) {
    dialogEl.value.returnValue = '';
  }
  if (session.stepUpOpen.value) {
    session.resolveStepUp(false);
  }
}

watch(
  () => session.stepUpOpen.value,
  (isOpen) => {
    if (isOpen) {
      code.value = '';
      challengeId.value = '';
      errorMessage.value = '';
      statusMessage.value = '';
      mode.value = 'otp';
      void nextTick(() => {
        openNativeModal();
        void requestStepUpCode();
      });
    } else {
      closeNativeModal();
    }
  },
  { flush: 'post' },
);
</script>

<template>
  <dialog
    ref="dialogEl"
    class="scs-dialog scs-stepup-dialog"
    :aria-labelledby="titleId"
    @close="handleNativeClose"
  >
    <div class="scs-dialog__inner">
      <div class="scs-dialog__head">
        <h1 :id="titleId" class="scs-dialog__title">安全二次验证</h1>
        <button
          type="button"
          class="scs-dialog__close"
          aria-label="取消二次验证"
          :disabled="verifying"
          @click="cancelDialog"
        >
          ×
        </button>
      </div>

      <template v-if="mode === 'otp'">
        <p class="scs-dialog__desc">
          为保障账号与积分安全，执行此敏感操作前请验证绑定邮箱收到的 6 位验证码。
        </p>

        <p v-if="statusMessage" role="status" class="scs-field-row__help">
          {{ statusMessage }}
        </p>

        <form novalidate @submit.prevent="handleVerifySubmit">
          <FieldRow
            :id="codeInputId"
            label="6 位验证码"
            required
            :error="errorMessage || undefined"
          >
            <template #default="{ id, describedBy, invalid }">
              <div class="scs-otp-row">
                <input
                  :id="id"
                  ref="codeInputEl"
                  v-model="code"
                  name="code"
                  type="text"
                  class="scs-input scs-mono"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  maxlength="6"
                  pattern="\d{6}"
                  placeholder="请输入 6 位验证码"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : undefined"
                  @input="errorMessage = ''"
                />
                <AsyncButton
                  type="button"
                  kind="secondary"
                  :pending="sending"
                  :cooldown="resendCooldown"
                  @click="requestStepUpCode"
                >
                  获取 6 位验证码
                </AsyncButton>
              </div>
            </template>
          </FieldRow>

          <div class="scs-dialog__actions">
            <button
              type="button"
              class="scs-btn scs-btn--secondary"
              :disabled="verifying"
              @click="cancelDialog"
            >
              取消
            </button>
            <AsyncButton
              type="submit"
              kind="primary"
              :pending="verifying"
              :cooldown="verifyCooldown"
            >
              完成验证
            </AsyncButton>
          </div>
        </form>
      </template>

      <template v-else>
        <p class="scs-dialog__desc">
          当前账号尚未绑定验证邮箱，请使用已关联的第三方账号重新登录以完成安全身份核验。
        </p>

        <p v-if="errorMessage" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ errorMessage }}</span>
        </p>

        <div class="scs-form-shell__footer">
          <AsyncButton
            v-for="provider in availableOauth"
            :key="provider.id"
            type="button"
            kind="secondary"
            :pending="oauthLoading === provider.id"
            :disabled="Boolean(oauthLoading)"
            @click="startOauthReauth(provider.id)"
          >
            使用 {{ provider.label }} 重新验证
          </AsyncButton>
          <button type="button" class="scs-btn scs-btn--secondary" @click="cancelDialog">
            取消
          </button>
        </div>
      </template>
    </div>
  </dialog>
</template>
