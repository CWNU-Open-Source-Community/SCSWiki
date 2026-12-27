<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import type { z } from 'zod';
import {
  authProvidersResponseSchema,
  createGitClaimResponseSchema,
  deleteIdentityResponseSchema,
  emailRequestResponseSchema,
  emailSchema,
  gitAuthorsResponseSchema,
  gitClaimsResponseSchema,
  identitiesResponseSchema,
  identityResponseSchema,
  oauthStartResponseSchema,
  type GitClaim,
  type Identity,
} from '@scswiki/shared/contracts/auth';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import FieldRow from '../ui/FieldRow.vue';
import StateBlock from '../ui/StateBlock.vue';

type GitCandidate = z.infer<typeof gitClaimsResponseSchema>['candidates'][number];
type GitAuthorSearchItem = z.infer<typeof gitAuthorsResponseSchema>['items'][number];

const session = useSession();
const isReviewOnly = computed(() => session.isReviewOnly.value);
const uid = useId();
const linkEmailInputId = `scs-id-email-${uid}`;
const linkCodeInputId = `scs-id-code-${uid}`;
const authorSearchInputId = `scs-git-q-${uid}`;
const claimStatementInputId = `scs-git-stmt-${uid}`;

const navItems = [
  { key: 'account', label: '我的账号', href: '/account/' },
  { key: 'identities', label: '账号绑定', href: '/account/identities' },
  { key: 'qq', label: '绑定 QQ', href: '/account/qq' },
  { key: 'contributions', label: '我的贡献', href: '/account/contributions' },
] as const;

// Identities state
const loadingData = ref(false);
const loadError = ref('');
const identities = ref<Identity[]>([]);
const providersMap = ref<Record<'email' | 'github' | 'google', boolean>>({
  email: true,
  github: true,
  google: true,
});

const oauthLinking = ref<'github' | 'google' | null>(null);
const identityNotice = ref('');
const identityError = ref('');

// Unlink confirmation dialog
const unlinkTarget = ref<Identity | null>(null);
const unlinkDialogOpen = ref(false);
const unlinkPending = ref(false);

// Link new email form
const showLinkEmailForm = ref(false);
const newEmail = ref('');
const newEmailCode = ref('');
const newEmailChallengeId = ref('');
const sendingLinkCode = ref(false);
const verifyingLinkCode = ref(false);
const linkResendRemaining = ref(0);
const linkEmailError = ref('');
const linkCodeError = ref('');
let linkResendTimer: ReturnType<typeof setInterval> | null = null;

// Historical Git commit claims state
const gitClaims = ref<GitClaim[]>([]);
const gitCandidates = ref<GitCandidate[]>([]);
const claimingCandidateId = ref<string | null>(null);
const claimFeedback = ref<{ kind: 'success' | 'info'; text: string } | null>(null);
const claimActionError = ref('');

// Manual Git author search & statement claim
const searchQuery = ref('');
const searchingAuthors = ref(false);
const hasSearchedAuthors = ref(false);
const searchError = ref('');
const authorResults = ref<GitAuthorSearchItem[]>([]);

const activeAuthorForStatement = ref<GitAuthorSearchItem | null>(null);
const claimStatement = ref('');
const claimStatementError = ref('');
const submittingManualClaim = ref(false);

const hasGithubLinked = computed(() => identities.value.some((i) => i.provider === 'github'));
const hasGoogleLinked = computed(() => identities.value.some((i) => i.provider === 'google'));

function clearLinkTimer(): void {
  if (linkResendTimer) {
    clearInterval(linkResendTimer);
    linkResendTimer = null;
  }
}

function startLinkCountdown(seconds: number): void {
  clearLinkTimer();
  const normalized = Math.max(0, Math.ceil(seconds));
  linkResendRemaining.value = normalized;
  if (normalized <= 0 || typeof window === 'undefined') return;
  linkResendTimer = setInterval(() => {
    if (linkResendRemaining.value <= 1) {
      linkResendRemaining.value = 0;
      clearLinkTimer();
    } else {
      linkResendRemaining.value -= 1;
    }
  }, 1_000);
}

function formatProviderName(provider: Identity['provider']): string {
  if (provider === 'github') return 'GitHub';
  if (provider === 'google') return 'Google';
  return '验证邮箱';
}

function formatEvidence(evidence: GitClaim['evidence']): string {
  if (evidence === 'verified_email') return '已验证邮箱匹配';
  if (evidence === 'github_noreply_id') return 'GitHub 身份匹配';
  return '人工审核核验';
}

function formatClaimStatus(status: GitClaim['status']): {
  label: string;
  tagClass: string;
} {
  switch (status) {
    case 'verified':
      return { label: '已核验', tagClass: 'scs-tag--success' };
    case 'pending':
      return { label: '待审核', tagClass: 'scs-tag--warning' };
    case 'rejected':
      return { label: '已驳回', tagClass: 'scs-tag--danger' };
    case 'revoked':
      return { label: '已撤销', tagClass: 'scs-tag--danger' };
  }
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

async function fetchAllData(): Promise<void> {
  loadingData.value = true;
  loadError.value = '';
  try {
    const [identitiesRes, claimsRes, providersRes] = await Promise.all([
      useApi().request(ROUTES.authIdentities, {
        method: 'GET',
        schema: identitiesResponseSchema,
      }),
      useApi().request(ROUTES.authGitClaims, {
        method: 'GET',
        schema: gitClaimsResponseSchema,
      }),
      useApi()
        .request(ROUTES.authProviders, {
          method: 'GET',
          schema: authProvidersResponseSchema,
        })
        .catch(() => null),
    ]);

    identities.value = identitiesRes.items;
    gitClaims.value = claimsRes.items;
    gitCandidates.value = claimsRes.candidates;

    if (providersRes) {
      const next: Record<'email' | 'github' | 'google', boolean> = {
        email: false,
        github: false,
        google: false,
      };
      for (const item of providersRes.items) {
        next[item.id] = item.available;
      }
      providersMap.value = next;
    }
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : '载入绑定与历史认领数据失败。';
  } finally {
    loadingData.value = false;
  }
}

async function initIdentitiesView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated') {
    await fetchAllData();
  }
}

async function handleStartOauthLink(provider: 'github' | 'google'): Promise<void> {
  if (oauthLinking.value) return;
  oauthLinking.value = provider;
  identityError.value = '';
  identityNotice.value = '';

  try {
    const res = await useApi().request(ROUTES.authOauthStart(provider), {
      method: 'POST',
      body: {
        intent: 'link',
        returnTo: '/account/identities',
      },
      schema: oauthStartResponseSchema,
    });
    if (typeof window !== 'undefined') {
      window.location.assign(res.authorizeUrl);
    }
  } catch (err) {
    identityError.value =
      err instanceof ApiError ? err.message : '无法跳转到第三方绑定授权，请稍后再试。';
  } finally {
    oauthLinking.value = null;
  }
}

async function handleRequestLinkEmailCode(): Promise<void> {
  if (sendingLinkCode.value || linkResendRemaining.value > 0) return;
  linkEmailError.value = '';
  linkCodeError.value = '';
  identityError.value = '';

  const parsedEmail = emailSchema.safeParse(newEmail.value);
  if (!parsedEmail.success) {
    linkEmailError.value = '请输入有效的待绑定邮箱地址。';
    return;
  }

  sendingLinkCode.value = true;
  try {
    const res = await session.withStepUp(() =>
      useApi().request(ROUTES.authEmailRequest, {
        method: 'POST',
        body: {
          purpose: 'link_email',
          email: parsedEmail.data,
        },
        schema: emailRequestResponseSchema,
      }),
    );
    newEmail.value = parsedEmail.data;
    newEmailChallengeId.value = res.challengeId;
    startLinkCountdown(res.resendAfterSeconds || 60);
    identityNotice.value = `验证码已发送至 ${parsedEmail.data}，请输入 6 位验证码完成绑定。`;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        startLinkCountdown(err.retryAfterSeconds);
      }
      linkEmailError.value = err.message;
    } else {
      linkEmailError.value = '发送绑定验证码失败，请稍后重试。';
    }
  } finally {
    sendingLinkCode.value = false;
  }
}

async function handleVerifyLinkEmail(): Promise<void> {
  if (verifyingLinkCode.value) return;
  linkCodeError.value = '';
  identityError.value = '';

  const trimmedCode = newEmailCode.value.trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    linkCodeError.value = '请输入 6 位数字验证码。';
    return;
  }
  if (!newEmailChallengeId.value) {
    linkCodeError.value = '请先获取 6 位绑定验证码。';
    return;
  }

  verifyingLinkCode.value = true;
  try {
    const res = await session.withStepUp(() =>
      useApi().request(ROUTES.authEmailVerify, {
        method: 'POST',
        body: {
          challengeId: newEmailChallengeId.value,
          code: trimmedCode,
        },
        schema: identityResponseSchema,
      }),
    );
    showLinkEmailForm.value = false;
    newEmail.value = '';
    newEmailCode.value = '';
    newEmailChallengeId.value = '';
    identityNotice.value = `已成功绑定新邮箱：${res.identity.label}`;
    await fetchAllData();
  } catch (err) {
    linkCodeError.value = err instanceof ApiError ? err.message : '绑定邮箱验证未通过，请重试。';
  } finally {
    verifyingLinkCode.value = false;
  }
}

function promptUnlink(item: Identity): void {
  unlinkTarget.value = item;
  unlinkDialogOpen.value = true;
}

async function handleConfirmUnlink(): Promise<void> {
  const target = unlinkTarget.value;
  if (!target || unlinkPending.value) return;
  unlinkPending.value = true;
  identityError.value = '';
  identityNotice.value = '';

  try {
    await session.withStepUp(() =>
      useApi().request(ROUTES.authIdentity(target.id), {
        method: 'DELETE',
        schema: deleteIdentityResponseSchema,
      }),
    );
    unlinkDialogOpen.value = false;
    unlinkTarget.value = null;
    identityNotice.value = `已解除绑定：${formatProviderName(target.provider)}（${target.label}）`;
    await Promise.all([fetchAllData(), session.refresh()]);
  } catch (err) {
    unlinkDialogOpen.value = false;
    identityError.value = err instanceof ApiError ? err.message : '解绑登录方式失败，请稍后再试。';
  } finally {
    unlinkPending.value = false;
  }
}

async function handleQuickClaimCandidate(candidate: GitCandidate): Promise<void> {
  if (claimingCandidateId.value) return;
  claimingCandidateId.value = candidate.gitAuthorId;
  claimActionError.value = '';
  claimFeedback.value = null;

  try {
    const res = await useApi().request(ROUTES.authGitClaims, {
      method: 'POST',
      body: {
        gitAuthorId: candidate.gitAuthorId,
      },
      schema: createGitClaimResponseSchema,
    });

    gitCandidates.value = gitCandidates.value.filter(
      (c) => c.gitAuthorId !== candidate.gitAuthorId,
    );
    const { awardedPoints, ...claimItem } = res;
    gitClaims.value = [claimItem, ...gitClaims.value.filter((i) => i.id !== claimItem.id)];

    if (awardedPoints > 0) {
      await session.refresh();
      claimFeedback.value = {
        kind: 'success',
        text: `认领成功！已自动核验「${res.authorName}」的 ${res.commitCount} 次历史提交，立即发放 +${awardedPoints} 荣誉贡献值。`,
      };
    } else {
      claimFeedback.value = {
        kind: 'info',
        text: `已提交「${res.authorName}」（${res.commitCount} 次提交）的认领申请，待维护组核验通过后自动发放荣誉贡献值。`,
      };
    }
  } catch (err) {
    claimActionError.value = err instanceof ApiError ? err.message : '提交历史认领失败，请重试。';
  } finally {
    claimingCandidateId.value = null;
  }
}

async function handleSearchGitAuthors(): Promise<void> {
  const trimmed = searchQuery.value.trim();
  searchError.value = '';
  if (trimmed.length < 2 || trimmed.length > 40) {
    searchError.value = '请输入 2–40 个字符的历史提交者名字或邮箱前缀。';
    return;
  }

  searchingAuthors.value = true;
  try {
    const res = await useApi().request(ROUTES.authGitAuthors, {
      method: 'GET',
      query: { q: trimmed },
      schema: gitAuthorsResponseSchema,
    });
    authorResults.value = res.items;
    hasSearchedAuthors.value = true;
    activeAuthorForStatement.value = null;
  } catch (err) {
    searchError.value = err instanceof ApiError ? err.message : '检索历史提交者失败，请稍后重试。';
  } finally {
    searchingAuthors.value = false;
  }
}

function openManualClaimForm(author: GitAuthorSearchItem): void {
  activeAuthorForStatement.value = author;
  claimStatement.value = '';
  claimStatementError.value = '';
  claimActionError.value = '';
}

async function handleSubmitManualClaim(): Promise<void> {
  const target = activeAuthorForStatement.value;
  if (!target || submittingManualClaim.value) return;

  const trimmedStmt = claimStatement.value.trim();
  if (trimmedStmt.length < 10 || trimmedStmt.length > 500) {
    claimStatementError.value = '认领说明需填写 10–500 字，以便维护组核实身份。';
    return;
  }

  submittingManualClaim.value = true;
  claimStatementError.value = '';
  claimActionError.value = '';

  try {
    const res = await useApi().request(ROUTES.authGitClaims, {
      method: 'POST',
      body: {
        gitAuthorId: target.gitAuthorId,
        statement: trimmedStmt,
      },
      schema: createGitClaimResponseSchema,
    });

    const { awardedPoints, ...claimItem } = res;
    gitClaims.value = [claimItem, ...gitClaims.value.filter((i) => i.id !== claimItem.id)];
    authorResults.value = authorResults.value.map((a) =>
      a.gitAuthorId === target.gitAuthorId ? { ...a, isClaimed: true } : a,
    );
    activeAuthorForStatement.value = null;
    claimStatement.value = '';

    if (awardedPoints > 0) {
      await session.refresh();
      claimFeedback.value = {
        kind: 'success',
        text: `认领成功！已获得 +${awardedPoints} 荣誉贡献值。`,
      };
    } else {
      claimFeedback.value = {
        kind: 'info',
        text: `已提交「${res.authorName}」的人工审核认领申请，审核结果将通过站内通知推送。`,
      };
    }
  } catch (err) {
    claimActionError.value = err instanceof ApiError ? err.message : '提交人工认领申请失败。';
  } finally {
    submittingManualClaim.value = false;
  }
}

watch(
  () => session.status.value,
  (nextStatus) => {
    if (nextStatus === 'authenticated' && identities.value.length === 0 && !loadingData.value) {
      void fetchAllData();
    }
  },
);

onMounted(() => {
  void initIdentitiesView();
});

onBeforeUnmount(() => {
  clearLinkTimer();
});
</script>

<template>
  <div class="scs-app-page scs-account-center">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock
      v-else-if="session.status.value === 'unknown' || session.status.value === 'loading'"
      state="loading"
    />

    <StateBlock
      v-else-if="session.status.value === 'unavailable'"
      state="error"
      title="暂时无法载入账号绑定"
      text="无法连接认证服务，请检查网络后重试。"
      @retry="initIdentitiesView"
    />

    <StateBlock
      v-else-if="session.status.value !== 'authenticated' || !session.user.value"
      state="login"
      return-to="/account/identities"
      text="登录后即可管理关联登录方式与认领仓库历史 Git 提交贡献值。"
    />

    <template v-else>
      <!-- Shared Account Center Secondary Navigation -->
      <nav class="scs-account-subnav" aria-label="个人中心导航">
        <div class="scs-segmented">
          <a
            v-for="item in navItems"
            :key="item.key"
            :href="withSiteBase(item.href)"
            class="scs-segmented__item"
            :class="{ 'is-active': item.key === 'identities' }"
            :aria-current="item.key === 'identities' ? 'page' : undefined"
          >
            {{ item.label }}
          </a>
        </div>
      </nav>

      <StateBlock
        v-if="loadError && identities.length === 0"
        state="error"
        :text="loadError"
        @retry="fetchAllData"
      />

      <template v-else>
        <!-- 1. Linked Login Identities -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-id-list-heading">
          <div class="scs-account-section__head scs-account-section__head--split">
            <div>
              <h2 id="scs-id-list-heading" class="scs-account-section__title">已绑定登录方式</h2>
              <p class="scs-account-section__sub">
                关联邮箱与第三方账号后，任一方式均可直接登录同一知识库账号并共享贡献值。
              </p>
            </div>

            <div class="scs-id-bind-bar">
              <AsyncButton
                v-if="providersMap.github && !hasGithubLinked"
                type="button"
                kind="secondary"
                :pending="oauthLinking === 'github'"
                :disabled="Boolean(oauthLinking)"
                @click="handleStartOauthLink('github')"
              >
                绑定 GitHub
              </AsyncButton>
              <AsyncButton
                v-if="providersMap.google && !hasGoogleLinked"
                type="button"
                kind="secondary"
                :pending="oauthLinking === 'google'"
                :disabled="Boolean(oauthLinking)"
                @click="handleStartOauthLink('google')"
              >
                绑定 Google
              </AsyncButton>
              <button
                v-if="providersMap.email"
                type="button"
                class="scs-btn scs-btn--secondary"
                :aria-expanded="showLinkEmailForm ? 'true' : 'false'"
                @click="showLinkEmailForm = !showLinkEmailForm"
              >
                {{ showLinkEmailForm ? '收起邮箱绑定' : '新增绑定邮箱' }}
              </button>
            </div>
          </div>

          <p v-if="identityNotice" role="status" class="scs-account-ok-msg">
            {{ identityNotice }}
          </p>
          <p v-if="identityError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ identityError }}</span>
          </p>

          <!-- Add Email Form -->
          <form
            v-if="showLinkEmailForm"
            class="scs-id-email-box"
            novalidate
            @submit.prevent="handleVerifyLinkEmail"
          >
            <h3 class="scs-id-subhead">绑定新的验证邮箱</h3>
            <div class="scs-account-grid-2">
              <FieldRow
                :id="linkEmailInputId"
                label="待绑定邮箱"
                required
                :error="linkEmailError || undefined"
              >
                <template #default="{ id, describedBy, invalid }">
                  <input
                    :id="id"
                    v-model="newEmail"
                    name="linkEmail"
                    type="email"
                    autocomplete="email"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    class="scs-input"
                    placeholder="例如：linzhixing@stu.cwnu.edu.cn"
                    :aria-describedby="describedBy"
                    :aria-invalid="invalid ? 'true' : undefined"
                    @input="linkEmailError = ''"
                  />
                </template>
              </FieldRow>

              <FieldRow
                :id="linkCodeInputId"
                label="6 位验证码"
                required
                :error="linkCodeError || undefined"
              >
                <template #default="{ id, describedBy, invalid }">
                  <div class="scs-otp-row">
                    <input
                      :id="id"
                      v-model="newEmailCode"
                      name="linkCode"
                      type="text"
                      inputmode="numeric"
                      autocomplete="one-time-code"
                      maxlength="6"
                      pattern="\d{6}"
                      class="scs-input scs-mono"
                      placeholder="6 位验证码"
                      :aria-describedby="describedBy"
                      :aria-invalid="invalid ? 'true' : undefined"
                      @input="linkCodeError = ''"
                    />
                    <AsyncButton
                      type="button"
                      kind="secondary"
                      :pending="sendingLinkCode"
                      :cooldown="linkResendRemaining"
                      @click="handleRequestLinkEmailCode"
                    >
                      获取验证码
                    </AsyncButton>
                  </div>
                </template>
              </FieldRow>
            </div>

            <div class="scs-account-section__foot">
              <AsyncButton type="submit" kind="primary" :pending="verifyingLinkCode">
                确认绑定邮箱
              </AsyncButton>
              <button
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="showLinkEmailForm = false"
              >
                取消
              </button>
            </div>
          </form>

          <div v-if="loadingData && identities.length === 0" class="scs-skeleton-lines">
            <div class="scs-skeleton-bar" />
            <div class="scs-skeleton-bar scs-skeleton-bar--short" />
          </div>

          <p v-else-if="identities.length === 0" class="scs-field-row__help">
            暂无已绑定登录方式记录。
          </p>

          <ul v-else class="scs-session-list" role="list">
            <li v-for="item in identities" :key="item.id" class="scs-session-item">
              <div class="scs-session-item__main">
                <div class="scs-session-item__title">
                  <span class="scs-tag scs-tag--brand">{{
                    formatProviderName(item.provider)
                  }}</span>
                  <strong class="scs-mono">{{ item.label }}</strong>
                </div>
                <p class="scs-session-item__meta scs-tabular">
                  绑定于 {{ formatDateTime(item.linkedAt) }} · 最近使用
                  {{ item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '尚未使用' }}
                </p>
              </div>

              <button
                v-if="item.canUnlink"
                type="button"
                class="scs-btn scs-btn--danger"
                @click="promptUnlink(item)"
              >
                解除绑定
              </button>
              <span v-else class="scs-tag">至少保留一种登录方式</span>
            </li>
          </ul>
        </section>

        <!-- 2. Historical Git Commit Claims -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-git-claims-heading">
          <div class="scs-account-section__head">
            <div class="scs-account-section__title-bar">
              <h2 id="scs-git-claims-heading" class="scs-account-section__title">
                仓库历史 Git Commit 荣誉认领
              </h2>
              <span v-if="isReviewOnly" class="scs-tag scs-tag--indigo">
                专职审核 · 不参与贡献
              </span>
            </div>
            <p class="scs-account-section__sub">
              如果你在 SCSWiki 2.0 上线前曾通过 Git / PR
              参与知识库编写，认领历史提交署名即可获得荣誉贡献值与「历史共建者」标识。
            </p>
          </div>

          <div v-if="isReviewOnly" class="scs-git-banner scs-git-banner--info" role="status">
            <p class="scs-git-review-only-text">
              当前全局超级管理员账号专用于审核治理（专职审核 · 不参与贡献），不支持为本账号认领历史
              Git 提交身份。如需审核其他共建同学的历史认领申请，请前往内容审核台。
            </p>
            <a :href="withSiteBase('/review/?tab=claims')" class="scs-btn scs-btn--primary">
              前往认领审核台 →
            </a>
          </div>

          <template v-else>
            <div
              v-if="claimFeedback"
              role="status"
              class="scs-git-banner"
              :class="
                claimFeedback.kind === 'success'
                  ? 'scs-git-banner--success'
                  : 'scs-git-banner--info'
              "
            >
              {{ claimFeedback.text }}
            </div>

            <p v-if="claimActionError" role="alert" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ claimActionError }}</span>
            </p>

            <!-- A. Auto-matched Candidates -->
            <div class="scs-git-block">
              <h3 class="scs-id-subhead">自动匹配到的历史提交候选</h3>
              <p v-if="gitCandidates.length === 0" class="scs-field-row__help">
                当前暂无待认领的自动匹配记录。如你曾使用其他昵称或邮箱提交过
                PR，可在下方按提交者名字手动检索申请。
              </p>

              <ul v-else class="scs-session-list" role="list">
                <li
                  v-for="cand in gitCandidates"
                  :key="cand.gitAuthorId"
                  class="scs-session-item scs-session-item--candidate"
                >
                  <div class="scs-session-item__main">
                    <div class="scs-session-item__title">
                      <strong>{{ cand.authorName }}</strong>
                      <span class="scs-mono scs-text-muted">{{ cand.emailMasked }}</span>
                      <span class="scs-tag scs-tag--indigo scs-tabular">
                        {{ cand.commitCount }} 次提交
                      </span>
                      <span class="scs-tag">{{ formatEvidence(cand.evidence) }}</span>
                    </div>
                  </div>

                  <AsyncButton
                    type="button"
                    kind="primary"
                    :pending="claimingCandidateId === cand.gitAuthorId"
                    :disabled="Boolean(claimingCandidateId)"
                    @click="handleQuickClaimCandidate(cand)"
                  >
                    一键认领
                  </AsyncButton>
                </li>
              </ul>
            </div>

            <!-- B. Manual Search by Commit Author Name -->
            <div class="scs-git-block">
              <h3 class="scs-id-subhead">按历史提交者名字手动搜索</h3>
              <div role="search">
                <form
                  class="scs-git-search-row"
                  novalidate
                  @submit.prevent="handleSearchGitAuthors"
                >
                  <label :for="authorSearchInputId" class="scs-visually-hidden">
                    搜索历史 Git 提交者姓名或邮箱前缀
                  </label>
                  <input
                    :id="authorSearchInputId"
                    v-model="searchQuery"
                    name="q"
                    type="search"
                    minlength="2"
                    maxlength="40"
                    class="scs-input"
                    placeholder="输入曾用 Git 用户名、姓名拼音或脱敏邮箱前缀（2–40 字）"
                    @input="searchError = ''"
                  />
                  <AsyncButton type="submit" kind="secondary" :pending="searchingAuthors">
                    检索提交者
                  </AsyncButton>
                </form>
              </div>

              <p v-if="searchError" class="scs-field-row__error">
                <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
                <span>{{ searchError }}</span>
              </p>

              <template v-if="hasSearchedAuthors">
                <p v-if="authorResults.length === 0" class="scs-field-row__help">
                  未找到匹配的历史 Git 提交署名。
                </p>

                <ul v-else class="scs-session-list" role="list">
                  <li
                    v-for="author in authorResults"
                    :key="author.gitAuthorId"
                    class="scs-session-item"
                  >
                    <div class="scs-session-item__main">
                      <div class="scs-session-item__title">
                        <strong>{{ author.authorName }}</strong>
                        <span class="scs-mono scs-text-muted">{{ author.emailMasked }}</span>
                        <span class="scs-tag scs-tabular">{{ author.commitCount }} 次提交</span>
                      </div>
                    </div>

                    <span v-if="author.isClaimed" class="scs-tag scs-tag--success">已被认领</span>
                    <button
                      v-else
                      type="button"
                      class="scs-btn scs-btn--secondary"
                      @click="openManualClaimForm(author)"
                    >
                      申请人工核验认领
                    </button>
                  </li>
                </ul>
              </template>

              <!-- Inline Manual Claim Statement Form -->
              <form
                v-if="activeAuthorForStatement"
                class="scs-id-email-box"
                novalidate
                @submit.prevent="handleSubmitManualClaim"
              >
                <h4 class="scs-id-subhead">
                  申请认领历史署名：{{ activeAuthorForStatement.authorName }}（{{
                    activeAuthorForStatement.commitCount
                  }}
                  次提交）
                </h4>
                <FieldRow
                  :id="claimStatementInputId"
                  label="身份核验说明"
                  required
                  :help="`请填写 10–500 字说明（例如曾用邮箱完整前缀、提交过的 PR 编号或参与编写的页面），当前 ${claimStatement.trim().length} / 500 字。`"
                  :error="claimStatementError || undefined"
                >
                  <template #default="{ id, describedBy, invalid }">
                    <textarea
                      :id="id"
                      v-model="claimStatement"
                      name="statement"
                      rows="3"
                      minlength="10"
                      maxlength="500"
                      class="scs-textarea"
                      placeholder="请简要说明该 Git 署名属于你的核验依据…"
                      :aria-describedby="describedBy"
                      :aria-invalid="invalid ? 'true' : undefined"
                      required
                      @input="claimStatementError = ''"
                    />
                  </template>
                </FieldRow>

                <div class="scs-account-section__foot">
                  <AsyncButton type="submit" kind="primary" :pending="submittingManualClaim">
                    提交管理员审核认领
                  </AsyncButton>
                  <button
                    type="button"
                    class="scs-btn scs-btn--secondary"
                    @click="activeAuthorForStatement = null"
                  >
                    取消
                  </button>
                </div>
              </form>
            </div>

            <!-- C. Submitted / Verified Claims Table -->
            <div class="scs-git-block">
              <h3 class="scs-id-subhead">已提交与已认证认领记录</h3>
              <p v-if="gitClaims.length === 0" class="scs-field-row__help">
                暂无历史提交认领记录。
              </p>

              <div v-else class="scs-table-wrap">
                <table class="scs-data-table">
                  <caption class="scs-visually-hidden">
                    历史 Git 提交认领记录表
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">历史提交署名</th>
                      <th scope="col" class="is-num">提交次数</th>
                      <th scope="col">核验方式</th>
                      <th scope="col">认领状态</th>
                      <th scope="col">记录时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="claim in gitClaims" :key="claim.id">
                      <td>
                        <div class="scs-claim-author">
                          <strong>{{ claim.authorName }}</strong>
                          <span class="scs-mono scs-text-muted">{{ claim.emailMasked }}</span>
                        </div>
                      </td>
                      <td class="is-num scs-tabular">{{ claim.commitCount }} 次</td>
                      <td>{{ formatEvidence(claim.evidence) }}</td>
                      <td>
                        <span class="scs-tag" :class="formatClaimStatus(claim.status).tagClass">
                          {{ formatClaimStatus(claim.status).label }}
                        </span>
                      </td>
                      <td class="scs-tabular scs-text-muted">
                        {{ formatDateTime(claim.createdAt) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
        </section>

        <!-- Unlink Confirm Dialog -->
        <ConfirmDialog
          v-model:open="unlinkDialogOpen"
          title="确认解除登录方式绑定"
          :description="
            unlinkTarget
              ? `解除绑定后，你将无法再通过 ${formatProviderName(unlinkTarget.provider)}（${unlinkTarget.label}）直接登录当前账号。`
              : undefined
          "
          confirm-text="确认解绑"
          kind="danger"
          :pending="unlinkPending"
          @confirm="handleConfirmUnlink"
        />
      </template>
    </template>
  </div>
</template>

<style>
.scs-id-bind-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-id-email-box {
  padding: 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.scs-id-subhead {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 15px !important;
  font-weight: 620 !important;
  line-height: 1.4 !important;
}

.scs-git-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-git-block + .scs-git-block {
  padding-top: 16px;
  border-top: 1px solid var(--scs-line);
}

.scs-git-banner {
  padding: 12px 14px;
  border-radius: 8px;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.55;
}

.scs-git-banner--success {
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-git-banner--info {
  background: var(--scs-brand-soft);
  border: 1px solid var(--scs-brand-border);
  color: var(--scs-info-text);
}

.scs-git-review-only-text {
  margin: 0 0 12px !important;
  color: var(--scs-text-primary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-session-item--candidate {
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
}

.scs-git-search-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
}

.scs-text-muted {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
}

.scs-data-table {
  width: 100%;
  border-collapse: collapse;
  margin: 0 !important;
  font-size: 13.5px;
}

.scs-data-table th,
.scs-data-table td {
  padding: 10px 14px;
  border: 0;
  border-bottom: 1px solid var(--scs-line);
  text-align: left;
  vertical-align: middle;
}

.scs-data-table thead th {
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}

.scs-data-table tbody tr:last-child td {
  border-bottom: 0;
}

.scs-data-table .is-num {
  text-align: right;
  white-space: nowrap;
}

.scs-claim-author {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

@media (max-width: 640px) {
  .scs-git-search-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
