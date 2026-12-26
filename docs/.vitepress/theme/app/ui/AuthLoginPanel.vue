<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import {
  authProvidersResponseSchema,
  emailRequestResponseSchema,
  emailSchema,
  emailVerifyResponseSchema,
  linkConfirmResponseSchema,
  linkDeclineResponseSchema,
  linkRequiredDetailsSchema,
  oauthStartResponseSchema,
  sessionResponseSchema,
} from '@scswiki/shared/contracts/auth';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';

const props = withDefaults(
  defineProps<{
    titleId?: string;
    headingTag?: 'h1' | 'h2';
    returnTo?: string;
    closable?: boolean;
  }>(),
  {
    headingTag: 'h1',
    returnTo: '/account/',
    closable: false,
  },
);

const emit = defineEmits<{
  close: [];
  authenticated: [];
}>();

const session = useSession();
const uid = useId();
const resolvedTitleId = computed(() => props.titleId ?? `scs-auth-title-${uid}`);
const emailInputId = `scs-auth-email-${uid}`;
const emailErrorId = `scs-auth-email-err-${uid}`;
const codeInputId = `scs-auth-code-${uid}`;
const codeErrorId = `scs-auth-code-err-${uid}`;
const passwordInputId = `scs-auth-pwd-${uid}`;
const passwordErrorId = `scs-auth-pwd-err-${uid}`;
const linkPasswordId = `scs-auth-link-pwd-${uid}`;

type PanelMode = 'otp' | 'password' | 'link_required';

const panelMode = ref<PanelMode>('otp');
const email = ref('');
const code = ref('');
const password = ref('');
const showPassword = ref(false);
const challengeId = ref('');

const emailError = ref('');
const codeError = ref('');
const passwordError = ref('');
const formError = ref('');
const statusMessage = ref('');

const sendingCode = ref(false);
const verifying = ref(false);
const passwordPending = ref(false);
const oauthLoading = ref<'github' | 'google' | null>(null);
const linkConfirmPending = ref(false);
const linkDeclinePending = ref(false);
const showLinkPasswordForm = ref(false);

const resendRemaining = ref(0);
const verifyCooldown = ref(0);
let resendTimer: ReturnType<typeof setInterval> | null = null;

const providersAvailability = ref<Record<'email' | 'github' | 'google', boolean>>({
  email: true,
  github: true,
  google: true,
});
const linkRequiredProviders = ref<Array<'email' | 'github' | 'google'>>([]);

const codeInputEl = ref<HTMLInputElement | null>(null);
const emailInputEl = ref<HTMLInputElement | null>(null);

const safeReturnTo = computed(() => session.sanitizeReturnTo(props.returnTo));
const emailAvailable = computed(() => providersAvailability.value.email);
const githubAvailable = computed(() => providersAvailability.value.github);
const googleAvailable = computed(() => providersAvailability.value.google);
const anyOauthAvailable = computed(() => githubAvailable.value || googleAvailable.value);

const linkProvidersLabel = computed(() => {
  const names = linkRequiredProviders.value
    .map((p) => (p === 'github' ? 'GitHub' : p === 'google' ? 'Google' : '密码或原邮箱'))
    .filter((v, idx, arr) => arr.indexOf(v) === idx);
  return names.length > 0 ? names.join(' / ') : '原来的登录方式';
});

function clearResendTimer(): void {
  if (resendTimer) {
    clearInterval(resendTimer);
    resendTimer = null;
  }
}

function startResendCountdown(seconds: number): void {
  clearResendTimer();
  const normalized = Math.max(0, Math.ceil(seconds));
  resendRemaining.value = normalized;
  if (normalized <= 0 || typeof window === 'undefined') return;
  resendTimer = setInterval(() => {
    if (resendRemaining.value <= 1) {
      resendRemaining.value = 0;
      clearResendTimer();
    } else {
      resendRemaining.value -= 1;
    }
  }, 1_000);
}

function clearMessages(): void {
  emailError.value = '';
  codeError.value = '';
  passwordError.value = '';
  formError.value = '';
  statusMessage.value = '';
}

function switchMode(next: PanelMode): void {
  clearMessages();
  panelMode.value = next;
}

function parseNormalizedEmail(): string | null {
  const parsed = emailSchema.safeParse(email.value);
  if (!parsed.success) {
    emailError.value = '请输入有效的常用邮箱地址。';
    return null;
  }
  emailError.value = '';
  return parsed.data;
}

function handleEmailBlur(): void {
  if (!email.value.trim()) return;
  parseNormalizedEmail();
}

async function loadProviders(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  try {
    const res = await useApi().request(ROUTES.authProviders, {
      method: 'GET',
      schema: authProvidersResponseSchema,
    });
    const next: Record<'email' | 'github' | 'google', boolean> = {
      email: false,
      github: false,
      google: false,
    };
    for (const item of res.items) {
      next[item.id] = item.available;
    }
    providersAvailability.value = next;
  } catch {
    // Keep default provider visibility if /auth/providers fails transiently.
  }
}

async function handleRequestCode(): Promise<void> {
  if (sendingCode.value || resendRemaining.value > 0) return;
  formError.value = '';
  statusMessage.value = '';

  const normalizedEmail = parseNormalizedEmail();
  if (!normalizedEmail) {
    emailInputEl.value?.focus();
    return;
  }

  sendingCode.value = true;
  try {
    const res = await useApi().request(ROUTES.authEmailRequest, {
      method: 'POST',
      body: {
        purpose: 'login',
        email: normalizedEmail,
      },
      schema: emailRequestResponseSchema,
    });
    email.value = normalizedEmail;
    challengeId.value = res.challengeId;
    startResendCountdown(res.resendAfterSeconds || 60);
    statusMessage.value = '6 位验证码已发送至邮箱，10 分钟内有效。';
    await nextTick();
    codeInputEl.value?.focus();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        startResendCountdown(err.retryAfterSeconds);
      }
      formError.value = err.message;
    } else {
      formError.value = '验证码发送失败，请稍后再试。';
    }
  } finally {
    sendingCode.value = false;
  }
}

async function handleOtpSubmit(): Promise<void> {
  if (verifying.value) return;
  formError.value = '';

  const normalizedEmail = parseNormalizedEmail();
  if (!normalizedEmail) {
    emailInputEl.value?.focus();
    return;
  }

  const trimmedCode = code.value.trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    codeError.value = '请输入 6 位数字验证码。';
    codeInputEl.value?.focus();
    return;
  }
  if (!challengeId.value) {
    codeError.value = '请先点击「获取 6 位验证码」。';
    return;
  }

  verifying.value = true;
  try {
    const res = await useApi().request(ROUTES.authEmailVerify, {
      method: 'POST',
      body: {
        challengeId: challengeId.value,
        code: trimmedCode,
      },
      schema: emailVerifyResponseSchema,
    });

    if ('authenticated' in res && res.authenticated) {
      session.setAuthenticatedSession(res);
      emit('authenticated');
      return;
    }

    await session.refresh();
    if (session.status.value === 'authenticated') {
      emit('authenticated');
    }
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'link_required') {
        const parsedDetails = linkRequiredDetailsSchema.safeParse(err.details);
        linkRequiredProviders.value = parsedDetails.success ? parsedDetails.data.providers : [];
        showLinkPasswordForm.value = false;
        password.value = '';
        clearMessages();
        panelMode.value = 'link_required';
        return;
      }
      if (err.retryAfterSeconds) {
        verifyCooldown.value = err.retryAfterSeconds;
      }
      formError.value = err.message;
    } else {
      formError.value = '登录验证未通过，请稍后再试。';
    }
  } finally {
    verifying.value = false;
  }
}

async function handlePasswordSubmit(): Promise<void> {
  if (passwordPending.value) return;
  formError.value = '';

  const normalizedEmail = parseNormalizedEmail();
  if (!normalizedEmail) {
    emailInputEl.value?.focus();
    return;
  }

  if (!password.value) {
    passwordError.value = '请输入登录密码。';
    return;
  }

  passwordPending.value = true;
  try {
    const res = await useApi().request(ROUTES.authPasswordLogin, {
      method: 'POST',
      body: {
        email: normalizedEmail,
        password: password.value,
      },
      schema: sessionResponseSchema,
    });

    if (res.authenticated) {
      session.setAuthenticatedSession(res);
      emit('authenticated');
    } else {
      formError.value = '登录未完成，请重试。';
    }
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        verifyCooldown.value = err.retryAfterSeconds;
      }
      formError.value = err.message;
    } else {
      formError.value = '密码登录失败，请稍后再试。';
    }
  } finally {
    passwordPending.value = false;
  }
}

async function startOauth(provider: 'github' | 'google', overrideReturnTo?: string): Promise<void> {
  if (oauthLoading.value) return;
  oauthLoading.value = provider;
  formError.value = '';

  try {
    const res = await useApi().request(ROUTES.authOauthStart(provider), {
      method: 'POST',
      body: {
        intent: 'login',
        returnTo: overrideReturnTo ?? safeReturnTo.value,
      },
      schema: oauthStartResponseSchema,
    });
    if (typeof window !== 'undefined') {
      window.location.assign(res.authorizeUrl);
    }
  } catch (err) {
    formError.value =
      err instanceof ApiError ? err.message : '无法连接第三方登录服务，推荐使用邮箱免密登录。';
  } finally {
    oauthLoading.value = null;
  }
}

async function handleLinkConfirm(): Promise<void> {
  if (linkConfirmPending.value) return;
  linkConfirmPending.value = true;
  formError.value = '';

  try {
    await useApi().request(ROUTES.authLinkConfirm, {
      method: 'POST',
      body: {},
      schema: linkConfirmResponseSchema,
    });
    await session.refresh();
    emit('authenticated');
  } catch (err) {
    formError.value = err instanceof ApiError ? err.message : '关联账号失败，请重试。';
  } finally {
    linkConfirmPending.value = false;
  }
}

async function handlePasswordLoginAndConfirmLink(): Promise<void> {
  if (linkConfirmPending.value) return;
  const normalizedEmail = parseNormalizedEmail();
  if (!normalizedEmail) return;
  if (!password.value) {
    passwordError.value = '请输入原账号登录密码。';
    return;
  }

  linkConfirmPending.value = true;
  formError.value = '';
  try {
    const loginRes = await useApi().request(ROUTES.authPasswordLogin, {
      method: 'POST',
      body: {
        email: normalizedEmail,
        password: password.value,
      },
      schema: sessionResponseSchema,
    });
    if (!loginRes.authenticated) {
      formError.value = '原账号登录未成功，请核对后重试。';
      return;
    }
    session.setAuthenticatedSession(loginRes);
    await useApi().request(ROUTES.authLinkConfirm, {
      method: 'POST',
      body: {},
      schema: linkConfirmResponseSchema,
    });
    await session.refresh();
    emit('authenticated');
  } catch (err) {
    formError.value = err instanceof ApiError ? err.message : '登录并关联失败，请稍后重试。';
  } finally {
    linkConfirmPending.value = false;
  }
}

async function handleLinkDecline(): Promise<void> {
  if (linkDeclinePending.value) return;
  linkDeclinePending.value = true;
  formError.value = '';

  try {
    const res = await useApi().request(ROUTES.authLinkDecline, {
      method: 'POST',
      body: {},
      schema: linkDeclineResponseSchema,
    });
    if (res.authenticated) {
      session.setAuthenticatedSession(res);
      emit('authenticated');
      return;
    }
    switchMode('otp');
    statusMessage.value = '已取消与原有账号关联，你可以重新验证或使用其他方式登录。';
  } catch (err) {
    formError.value = err instanceof ApiError ? err.message : '操作未成功，请稍后再试。';
  } finally {
    linkDeclinePending.value = false;
  }
}

function startOauthForLinkRequired(provider: 'github' | 'google'): void {
  const callbackReturn = `/account/return?status=link_required&returnTo=${encodeURIComponent(safeReturnTo.value)}`;
  void startOauth(provider, callbackReturn);
}

function resetPanel(): void {
  clearMessages();
  code.value = '';
  password.value = '';
  challengeId.value = '';
  panelMode.value = 'otp';
}

onMounted(() => {
  void loadProviders();
});

onBeforeUnmount(() => {
  clearResendTimer();
});

defineExpose({
  resetPanel,
  focusPrimary: () => {
    emailInputEl.value?.focus();
  },
});
</script>

<template>
  <div class="scs-auth-panel">
    <!-- Top Brand Header matching auth-modal-desktop-v01.jpg -->
    <div class="scs-auth-panel__head">
      <div class="scs-auth-panel__brand">
        <span class="scs-auth-panel__logo-box" aria-hidden="true">
          <img :src="withSiteBase('/logo.svg')" width="36" height="36" alt="" />
        </span>
        <div class="scs-auth-panel__titles">
          <component :is="headingTag" :id="resolvedTitleId" class="scs-auth-panel__title">
            登录 SCSWiki
          </component>
          <p class="scs-auth-panel__subtitle">登录即可补充课程资料、修订词条并累计贡献值</p>
        </div>
      </div>

      <button
        v-if="closable"
        type="button"
        class="scs-dialog__close scs-auth-panel__close"
        aria-label="关闭登录弹窗"
        @click="emit('close')"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M18 6L6 18M6 6l12 12"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>

    <!-- 409 link_required resolution branch (B3.2 & F3.3) -->
    <div v-if="panelMode === 'link_required'" class="scs-auth-link-box">
      <div class="scs-auth-link-box__notice" role="status">
        <p class="scs-auth-link-box__lead">这个邮箱已有账号。请先用原来的方式登录，再确认关联。</p>
        <p class="scs-auth-link-box__hint">
          检测到该邮箱已存在知识库账号（原方式：{{
            linkProvidersLabel
          }}）。关联后贡献值将归入同一账号。
        </p>
      </div>

      <p v-if="formError" role="alert" class="scs-field-row__error">
        <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
        <span>{{ formError }}</span>
      </p>

      <div v-if="session.status.value === 'authenticated'" class="scs-auth-link-box__actions">
        <AsyncButton
          type="button"
          kind="primary"
          class="scs-auth-submit"
          :pending="linkConfirmPending"
          @click="handleLinkConfirm"
        >
          确认关联到当前账号
        </AsyncButton>
      </div>

      <div v-else class="scs-auth-link-box__actions">
        <button
          v-if="githubAvailable"
          type="button"
          class="scs-btn scs-auth-oauth-btn"
          :disabled="Boolean(oauthLoading)"
          @click="startOauthForLinkRequired('github')"
        >
          <span>使用 GitHub 登录并关联</span>
        </button>

        <button
          v-if="googleAvailable"
          type="button"
          class="scs-btn scs-auth-oauth-btn"
          :disabled="Boolean(oauthLoading)"
          @click="startOauthForLinkRequired('google')"
        >
          <span>使用 Google 登录并关联</span>
        </button>

        <button
          v-if="!showLinkPasswordForm"
          type="button"
          class="scs-auth-switch-btn"
          @click="showLinkPasswordForm = true"
        >
          使用原账号密码登录并关联
        </button>

        <form
          v-else
          class="scs-auth-form"
          novalidate
          @submit.prevent="handlePasswordLoginAndConfirmLink"
        >
          <div class="scs-auth-field">
            <label :for="linkPasswordId" class="scs-auth-field__label">原账号密码</label>
            <input
              :id="linkPasswordId"
              v-model="password"
              name="password"
              type="password"
              class="scs-input scs-auth-control"
              autocomplete="current-password"
              placeholder="请输入原账号登录密码"
              @input="
                passwordError = '';
                formError = '';
              "
            />
            <p v-if="passwordError" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ passwordError }}</span>
            </p>
          </div>
          <AsyncButton
            type="submit"
            kind="primary"
            class="scs-auth-submit"
            :pending="linkConfirmPending"
          >
            登录并确认关联
          </AsyncButton>
        </form>
      </div>

      <div class="scs-auth-link-box__secondary">
        <AsyncButton
          type="button"
          kind="secondary"
          class="scs-auth-full-btn"
          :pending="linkDeclinePending"
          @click="handleLinkDecline"
        >
          这不是我的账号
        </AsyncButton>
        <button type="button" class="scs-auth-switch-btn" @click="switchMode('otp')">
          返回换用其他邮箱
        </button>
      </div>
    </div>

    <!-- Primary Email OTP & Password Login -->
    <template v-else>
      <!-- Mode A: Email 6-Digit OTP (Primary visual focus) -->
      <div v-if="panelMode === 'otp' && emailAvailable" class="scs-auth-section">
        <div class="scs-auth-section__bar">
          <div class="scs-auth-section__heading">
            <span class="scs-auth-section__title">邮箱免密登录</span>
            <span class="scs-auth-recommend-tag">校园网直连推荐</span>
          </div>
        </div>

        <form class="scs-auth-form" novalidate @submit.prevent="handleOtpSubmit">
          <div class="scs-auth-field">
            <label :for="emailInputId" class="scs-auth-field__label">常用邮箱</label>
            <input
              :id="emailInputId"
              ref="emailInputEl"
              v-model="email"
              name="email"
              type="email"
              class="scs-input scs-auth-control"
              autocomplete="email"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="例如：linzhixing@stu.cwnu.edu.cn"
              :aria-invalid="emailError ? 'true' : undefined"
              :aria-describedby="emailError ? emailErrorId : undefined"
              required
              @input="
                emailError = '';
                formError = '';
              "
              @blur="handleEmailBlur"
            />
            <p v-if="emailError" :id="emailErrorId" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ emailError }}</span>
            </p>
          </div>

          <div class="scs-auth-field">
            <label :for="codeInputId" class="scs-auth-field__label">6 位验证码</label>
            <div class="scs-auth-otp-row">
              <input
                :id="codeInputId"
                ref="codeInputEl"
                v-model="code"
                name="code"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                maxlength="6"
                pattern="\d{6}"
                class="scs-input scs-auth-control scs-mono"
                placeholder="请输入 6 位验证码"
                :aria-invalid="codeError ? 'true' : undefined"
                :aria-describedby="codeError ? codeErrorId : undefined"
                required
                @input="
                  codeError = '';
                  formError = '';
                "
              />
              <button
                type="button"
                class="scs-btn scs-auth-code-btn"
                :disabled="sendingCode || resendRemaining > 0"
                :aria-busy="sendingCode ? 'true' : undefined"
                @click="handleRequestCode"
              >
                <span v-if="sendingCode" class="scs-btn__spinner" aria-hidden="true" />
                <span v-if="sendingCode">发送中…</span>
                <span v-else-if="resendRemaining > 0" class="scs-tabular">
                  {{ resendRemaining }}s 后重发
                </span>
                <span v-else>获取 6 位验证码</span>
              </button>
            </div>
            <p v-if="codeError" :id="codeErrorId" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ codeError }}</span>
            </p>
            <p v-else-if="statusMessage" role="status" class="scs-field-row__help">
              {{ statusMessage }}
            </p>
          </div>

          <p v-if="formError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ formError }}</span>
          </p>

          <AsyncButton
            type="submit"
            kind="primary"
            class="scs-auth-submit"
            :pending="verifying"
            :cooldown="verifyCooldown"
          >
            登录 / 注册
          </AsyncButton>

          <div class="scs-auth-sublink-row">
            <button type="button" class="scs-auth-switch-btn" @click="switchMode('password')">
              使用密码登录
            </button>
          </div>
        </form>
      </div>

      <!-- Mode B: Password Login -->
      <div v-else-if="panelMode === 'password'" class="scs-auth-section">
        <div class="scs-auth-section__bar">
          <span class="scs-auth-section__title">邮箱密码登录</span>
          <button
            v-if="emailAvailable"
            type="button"
            class="scs-auth-switch-btn"
            @click="switchMode('otp')"
          >
            使用 6 位验证码免密登录
          </button>
        </div>

        <form class="scs-auth-form" novalidate @submit.prevent="handlePasswordSubmit">
          <div class="scs-auth-field">
            <label :for="emailInputId" class="scs-auth-field__label">常用邮箱</label>
            <input
              :id="emailInputId"
              ref="emailInputEl"
              v-model="email"
              name="email"
              type="email"
              class="scs-input scs-auth-control"
              autocomplete="email"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="例如：linzhixing@stu.cwnu.edu.cn"
              :aria-invalid="emailError ? 'true' : undefined"
              :aria-describedby="emailError ? emailErrorId : undefined"
              required
              @input="
                emailError = '';
                formError = '';
              "
              @blur="handleEmailBlur"
            />
            <p v-if="emailError" :id="emailErrorId" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ emailError }}</span>
            </p>
          </div>

          <div class="scs-auth-field">
            <div class="scs-auth-field__head">
              <label :for="passwordInputId" class="scs-auth-field__label">登录密码</label>
              <button
                type="button"
                class="scs-auth-pwd-toggle"
                :aria-pressed="showPassword ? 'true' : 'false'"
                @click="showPassword = !showPassword"
              >
                {{ showPassword ? '隐藏密码' : '显示密码' }}
              </button>
            </div>
            <input
              :id="passwordInputId"
              v-model="password"
              name="password"
              :type="showPassword ? 'text' : 'password'"
              class="scs-input scs-auth-control"
              autocomplete="current-password"
              placeholder="请输入已设置的登录密码"
              :aria-invalid="passwordError ? 'true' : undefined"
              :aria-describedby="passwordError ? passwordErrorId : undefined"
              required
              @input="
                passwordError = '';
                formError = '';
              "
            />
            <p v-if="passwordError" :id="passwordErrorId" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ passwordError }}</span>
            </p>
          </div>

          <p v-if="formError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ formError }}</span>
          </p>

          <AsyncButton
            type="submit"
            kind="primary"
            class="scs-auth-submit"
            :pending="passwordPending"
            :cooldown="verifyCooldown"
          >
            登录
          </AsyncButton>
        </form>
      </div>

      <!-- Third-Party OAuth Section -->
      <template v-if="anyOauthAvailable">
        <div class="scs-auth-divider" aria-hidden="true">
          <span>或使用第三方账号</span>
        </div>

        <div class="scs-auth-oauth-stack">
          <button
            v-if="githubAvailable"
            type="button"
            class="scs-btn scs-auth-oauth-btn"
            :disabled="Boolean(oauthLoading)"
            :aria-busy="oauthLoading === 'github' ? 'true' : undefined"
            @click="startOauth('github')"
          >
            <span v-if="oauthLoading === 'github'" class="scs-btn__spinner" aria-hidden="true" />
            <svg
              v-else
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.79-.26.79-.56v-2.17c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.78 1.2 1.78 1.2 1.03 1.77 2.71 1.26 3.37.97.11-.75.4-1.26.73-1.55-2.58-.29-5.29-1.29-5.29-5.74 0-1.27.45-2.31 1.2-3.12-.12-.3-.52-1.48.12-3.08 0 0 .97-.31 3.19 1.19a11.15 11.15 0 0 1 5.8 0c2.22-1.5 3.19-1.19 3.19-1.19.64 1.6.24 2.78.12 3.08.75.81 1.2 1.85 1.2 3.12 0 4.46-2.72 5.44-5.3 5.73.42.36.79 1.06.79 2.14v3.19c0 .31.21.67.8.56A11.6 11.6 0 0 0 12 .7Z"
              />
            </svg>
            <span>使用 GitHub 登录</span>
          </button>

          <button
            v-if="googleAvailable"
            type="button"
            class="scs-btn scs-auth-oauth-btn"
            :disabled="Boolean(oauthLoading)"
            :aria-busy="oauthLoading === 'google' ? 'true' : undefined"
            @click="startOauth('google')"
          >
            <span v-if="oauthLoading === 'google'" class="scs-btn__spinner" aria-hidden="true" />
            <svg v-else width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84Z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52Z"
              />
            </svg>
            <span>使用 Google 登录</span>
          </button>
        </div>
      </template>

      <!-- Historical Commit Honor Points Tip -->
      <div class="scs-auth-commit-tip">
        <svg
          class="scs-auth-commit-tip__icon"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="1.8" />
          <path
            d="M12 11.2v5.3M12 7.8h.01"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
        <span>首次绑定 GitHub 可自动认领仓库历史 Commit 荣誉贡献值</span>
      </div>

      <!-- Bottom Micro Note -->
      <p class="scs-auth-panel__footnote">同一邮箱多方式登录自动合并贡献值账号</p>
    </template>
  </div>
</template>

<style>
.scs-auth-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  font-family: var(--scs-font-sans);
  color: var(--scs-text-primary);
}

.scs-auth-panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.scs-auth-panel__brand {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.scs-auth-panel__logo-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  background: var(--scs-bg-soft);
  border: 1px solid var(--scs-line);
}

.scs-auth-panel__logo-box img {
  width: 28px;
  height: 26px;
  display: block;
}

:root.dark .scs-auth-panel__logo-box img,
.dark .scs-auth-panel__logo-box img {
  filter: invert(1);
}

.scs-auth-panel__titles {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.scs-auth-panel__title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
  line-height: 1.3 !important;
  letter-spacing: -0.015em;
}

.scs-auth-panel__subtitle {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 12.5px !important;
  line-height: 1.45 !important;
}

.scs-auth-panel__close {
  flex: none;
}

.scs-auth-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 2px;
}

.scs-auth-section__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-auth-section__heading {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-auth-section__title {
  color: var(--scs-text-primary);
  font-size: 14.5px;
  font-weight: 620;
  line-height: 1.35;
}

.scs-auth-recommend-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 12px;
  font-weight: 560;
  line-height: 1.4;
}

.scs-auth-form {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.scs-auth-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-auth-field__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scs-auth-field__label {
  color: var(--scs-text-secondary);
  font-size: 13px;
  font-weight: 520;
  line-height: 1.35;
  cursor: pointer;
}

.scs-auth-control {
  min-height: 42px;
  border-radius: 8px;
}

.scs-auth-otp-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: stretch;
}

.scs-auth-code-btn {
  min-height: 42px;
  padding: 0 14px;
  border: 1px solid var(--scs-line-strong);
  border-radius: 8px;
  background: var(--scs-bg-page);
  color: var(--scs-brand) !important;
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
}

.scs-auth-code-btn:hover:not(:disabled) {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand);
}

.scs-auth-submit {
  width: 100%;
  min-height: 44px;
  border-radius: 8px;
  font-size: 14.5px;
  font-weight: 600;
}

.scs-auth-full-btn {
  width: 100%;
}

.scs-auth-sublink-row {
  display: flex;
  justify-content: flex-end;
  margin-top: -4px;
}

.scs-auth-switch-btn,
.scs-auth-pwd-toggle {
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--scs-text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  text-decoration: none;
}

.scs-auth-switch-btn:hover,
.scs-auth-pwd-toggle:hover {
  color: var(--scs-brand);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.scs-auth-switch-btn:focus-visible,
.scs-auth-pwd-toggle:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: 2px;
  border-radius: 4px;
}

.scs-auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--scs-text-subtle);
  font-size: 12.5px;
  line-height: 1.3;
}

.scs-auth-divider::before,
.scs-auth-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--scs-line);
}

.scs-auth-oauth-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-auth-oauth-btn {
  width: 100%;
  min-height: 42px;
  padding: 8px 16px;
  border: 1px solid var(--scs-line-strong);
  border-radius: 8px;
  background: var(--scs-bg-page);
  color: var(--scs-text-primary) !important;
  font-size: 14px;
  font-weight: 560;
  gap: 10px;
}

.scs-auth-oauth-btn:hover:not(:disabled) {
  background: var(--scs-bg-soft);
  border-color: var(--scs-brand);
}

.scs-auth-commit-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 8px;
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.45;
}

.scs-auth-commit-tip__icon {
  flex: none;
  color: var(--scs-brand);
}

.scs-auth-panel__footnote {
  margin: -2px 0 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12px !important;
  line-height: 1.45 !important;
  text-align: center;
}

.scs-auth-link-box {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-auth-link-box__notice {
  padding: 12px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 8px;
  background: var(--scs-brand-soft);
}

.scs-auth-link-box__lead {
  margin: 0 !important;
  color: var(--scs-info-text) !important;
  font-size: 13.5px !important;
  font-weight: 600 !important;
  line-height: 1.5 !important;
}

.scs-auth-link-box__hint {
  margin: 6px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 12.5px !important;
  line-height: 1.5 !important;
}

.scs-auth-link-box__actions,
.scs-auth-link-box__secondary {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

@media (max-width: 420px) {
  .scs-auth-otp-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
