<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import type { z } from 'zod';
import {
  deletePasswordResponseSchema,
  identitiesResponseSchema,
  revokeSessionsResponseSchema,
  sessionsResponseSchema,
  setPasswordResponseSchema,
} from '@scswiki/shared/contracts/auth';
import {
  deleteAccountResponseSchema,
  publicProfileResponseSchema,
  updateProfileRequestSchema,
  updateProfileResponseSchema,
} from '@scswiki/shared/contracts/profile';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AccessTokenPanel from '../ui/AccessTokenPanel.vue';
import AsyncButton from '../ui/AsyncButton.vue';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import FieldRow from '../ui/FieldRow.vue';
import FormErrors from '../ui/FormErrors.vue';
import StateBlock from '../ui/StateBlock.vue';

type SessionItem = z.infer<typeof sessionsResponseSchema>['items'][number];

const session = useSession();
const uid = useId();
const displayNameId = `scs-acc-name-${uid}`;
const handleId = `scs-acc-handle-${uid}`;
const bioId = `scs-acc-bio-${uid}`;
const newPasswordId = `scs-acc-pwd-${uid}`;
const deleteConfirmId = `scs-acc-del-${uid}`;

const navItems = [
  { key: 'account', label: '我的账号', href: '/account/' },
  { key: 'identities', label: '账号绑定', href: '/account/identities' },
  { key: 'qq', label: '绑定 QQ', href: '/account/qq' },
  { key: 'contributions', label: '我的贡献', href: '/account/contributions' },
] as const;

// Profile form state
const displayName = ref('');
const handle = ref('');
const bio = ref('');
const isProfilePublic = ref(true);
const isOnLeaderboard = ref(true);
const gitAttribution = ref<'alias' | 'github'>('alias');
const hasGithubIdentity = ref(false);

const profileSaving = ref(false);
const profileErrors = ref<Record<string, string>>({});
const profileSuccess = ref('');

// Password management state
const newPassword = ref('');
const showNewPassword = ref(false);
const passwordPending = ref(false);
const passwordError = ref('');
const passwordSuccess = ref('');
const removePwdOpen = ref(false);
const removePwdPending = ref(false);

// Active sessions state
const sessionsLoading = ref(false);
const sessionsError = ref('');
const sessionsList = ref<SessionItem[]>([]);
const revokingSessionId = ref<string | null>(null);
const revokingOthers = ref(false);
const sessionsNotice = ref('');
const accessTokenPanelRef = ref<InstanceType<typeof AccessTokenPanel> | null>(null);

// Account deletion state
const deleteDialogOpen = ref(false);
const deleteConfirmInput = ref('');
const deleteError = ref('');
const deletePending = ref(false);

const profileFieldLabels: Record<string, string> = {
  displayName: '展示昵称',
  handle: '个人标识',
  bio: '个人简介',
  gitAttribution: 'Git 署名方式',
};

const user = computed(() => session.user.value);
const isReviewOnly = computed(() => session.isReviewOnly.value);

const avatarInitial = computed(() => {
  if (isReviewOnly.value) return '管';
  const name = user.value?.displayName?.trim() ?? '';
  if (!name) return '学';
  const [first] = [...name];
  return (first ?? '学').toUpperCase();
});

const roleLabel = computed(() => {
  const role = user.value?.role;
  if (role === 'admin') return '系统管理员';
  if (role === 'reviewer') return '学院维护者';
  return '学生贡献者';
});

const otherSessionsCount = computed(() => sessionsList.value.filter((s) => !s.current).length);

function formatAuthMethod(method: SessionItem['authMethod']): string {
  switch (method) {
    case 'email_otp':
      return '邮箱验证码';
    case 'password':
      return '密码登录';
    case 'github':
      return 'GitHub';
    case 'google':
      return 'Google';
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

function syncFormFromSessionUser(): void {
  const u = session.user.value;
  if (!u) return;
  displayName.value = u.displayName;
  handle.value = u.handle;
  gitAttribution.value = u.gitAttribution;
  if (isReviewOnly.value) {
    isProfilePublic.value = false;
    isOnLeaderboard.value = false;
  }
}

async function loadProfileExtras(): Promise<void> {
  const u = session.user.value;
  if (!u) return;
  if (isReviewOnly.value) {
    isProfilePublic.value = false;
    isOnLeaderboard.value = false;
    return;
  }

  try {
    const publicProfile = await useApi().request(ROUTES.user(u.handle), {
      method: 'GET',
      schema: publicProfileResponseSchema,
    });
    bio.value = publicProfile.bio ?? '';
    isProfilePublic.value = true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      isProfilePublic.value = false;
    }
  }
}

async function loadIdentitiesCheck(): Promise<void> {
  try {
    const res = await useApi().request(ROUTES.authIdentities, {
      method: 'GET',
      schema: identitiesResponseSchema,
    });
    hasGithubIdentity.value = res.items.some((item) => item.provider === 'github');
  } catch {
    // Non-blocking hint check.
  }
}

async function loadSessions(): Promise<void> {
  sessionsLoading.value = true;
  sessionsError.value = '';
  try {
    const res = await useApi().request(ROUTES.authSessions, {
      method: 'GET',
      schema: sessionsResponseSchema,
    });
    sessionsList.value = res.items;
  } catch (err) {
    sessionsError.value = err instanceof ApiError ? err.message : '载入登录设备列表失败。';
  } finally {
    sessionsLoading.value = false;
  }
}

async function initAccountView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated' && session.user.value) {
    syncFormFromSessionUser();
    await Promise.all([loadProfileExtras(), loadIdentitiesCheck(), loadSessions()]);
  }
}

async function handleSaveProfile(): Promise<void> {
  const current = session.user.value;
  if (!current || profileSaving.value) return;

  profileErrors.value = {};
  profileSuccess.value = '';

  const trimmedName = displayName.value.trim();
  const trimmedHandle = handle.value.trim();
  const normalizedBio = bio.value.trim();

  const payloadCandidate: Record<string, unknown> = {
    displayName: trimmedName,
    bio: normalizedBio.length > 0 ? normalizedBio : null,
    isProfilePublic: isReviewOnly.value ? false : isProfilePublic.value,
    isOnLeaderboard: isReviewOnly.value ? false : isOnLeaderboard.value,
    gitAttribution: isReviewOnly.value ? 'alias' : gitAttribution.value,
  };
  if (!isReviewOnly.value && trimmedHandle !== current.handle) {
    payloadCandidate.handle = trimmedHandle;
  }

  const parsed = updateProfileRequestSchema.safeParse(payloadCandidate);
  if (!parsed.success) {
    const nextErrs: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? '_form');
      if (!nextErrs[key]) {
        if (key === 'handle') {
          nextErrs.handle = '个人标识需为 3–30 位小写字母、数字或短横线，且以字母或数字开头。';
        } else if (key === 'displayName') {
          nextErrs.displayName = '请填写 1–40 字的展示昵称。';
        } else if (key === 'bio') {
          nextErrs.bio = '个人简介请控制在 200 字以内。';
        } else {
          nextErrs[key] = issue.message;
        }
      }
    }
    profileErrors.value = nextErrs;
    return;
  }

  profileSaving.value = true;
  try {
    const res = await useApi().request(ROUTES.meProfile, {
      method: 'PATCH',
      body: parsed.data,
      schema: updateProfileResponseSchema,
    });
    displayName.value = res.user.displayName;
    handle.value = res.user.handle;
    bio.value = res.user.bio ?? '';
    isProfilePublic.value = res.user.isProfilePublic;
    isOnLeaderboard.value = res.user.isOnLeaderboard;
    gitAttribution.value = res.user.gitAttribution;
    await session.refresh();
    profileSuccess.value = '个人资料与隐私设置已保存。';
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'handle_taken' || err.code === 'handle_change_too_soon') {
        profileErrors.value = { handle: err.message };
      } else if (err.code === 'github_not_linked') {
        profileErrors.value = { gitAttribution: err.message };
      } else if (err.code === 'name_not_allowed') {
        profileErrors.value = { displayName: err.message };
      } else {
        profileErrors.value = { _form: err.message };
      }
    } else {
      profileErrors.value = { _form: '保存资料失败，请稍后再试。' };
    }
  } finally {
    profileSaving.value = false;
  }
}

async function handleSetPassword(): Promise<void> {
  if (passwordPending.value) return;
  passwordError.value = '';
  passwordSuccess.value = '';

  if (newPassword.value.length < 10 || newPassword.value.length > 128) {
    passwordError.value = '新密码长度需在 10–128 位之间，且不能为常见弱口令。';
    return;
  }

  passwordPending.value = true;
  try {
    const res = await session.withStepUp(() =>
      useApi().request(ROUTES.authPassword, {
        method: 'PUT',
        body: { newPassword: newPassword.value },
        schema: setPasswordResponseSchema,
      }),
    );
    newPassword.value = '';
    showNewPassword.value = false;
    await Promise.all([session.refresh(), loadSessions(), accessTokenPanelRef.value?.reload()]);
    passwordSuccess.value =
      res.revokedSessions > 0
        ? `登录密码已更新，并已自动下线其余 ${res.revokedSessions} 台登录设备。`
        : '登录密码已设置生效。';
  } catch (err) {
    passwordError.value = err instanceof ApiError ? err.message : '设置登录密码失败，请稍后重试。';
  } finally {
    passwordPending.value = false;
  }
}

async function handleRemovePassword(): Promise<void> {
  if (removePwdPending.value) return;
  removePwdPending.value = true;
  passwordError.value = '';
  passwordSuccess.value = '';

  try {
    await session.withStepUp(() =>
      useApi().request(ROUTES.authPassword, {
        method: 'DELETE',
        schema: deletePasswordResponseSchema,
      }),
    );
    removePwdOpen.value = false;
    await session.refresh();
    passwordSuccess.value = '已移除登录密码，你仍可使用邮箱验证码或已绑定的第三方账号登录。';
  } catch (err) {
    removePwdOpen.value = false;
    passwordError.value = err instanceof ApiError ? err.message : '移除密码失败，请稍后再试。';
  } finally {
    removePwdPending.value = false;
  }
}

async function handleRevokeSession(sessionId: string): Promise<void> {
  if (revokingSessionId.value) return;
  revokingSessionId.value = sessionId;
  sessionsNotice.value = '';
  sessionsError.value = '';

  try {
    await useApi().request(ROUTES.authSessionById(sessionId), {
      method: 'DELETE',
      schema: revokeSessionsResponseSchema,
    });
    sessionsList.value = sessionsList.value.filter((s) => s.id !== sessionId);
    sessionsNotice.value = '已下线所选登录设备。';
  } catch (err) {
    sessionsError.value = err instanceof ApiError ? err.message : '下线设备失败，请稍后再试。';
  } finally {
    revokingSessionId.value = null;
  }
}

async function handleRevokeOthers(): Promise<void> {
  if (revokingOthers.value) return;
  revokingOthers.value = true;
  sessionsNotice.value = '';
  sessionsError.value = '';

  try {
    const res = await useApi().request(ROUTES.authSessionsRevokeOthers, {
      method: 'POST',
      body: {},
      schema: revokeSessionsResponseSchema,
    });
    sessionsList.value = sessionsList.value.filter((s) => s.current);
    sessionsNotice.value = `已一键下线其余 ${res.revoked} 台登录设备。`;
  } catch (err) {
    sessionsError.value = err instanceof ApiError ? err.message : '下线其他设备失败，请重试。';
  } finally {
    revokingOthers.value = false;
  }
}

function openDeleteDialog(): void {
  deleteConfirmInput.value = '';
  deleteError.value = '';
  deleteDialogOpen.value = true;
}

async function handleDeleteAccount(): Promise<void> {
  if (deletePending.value) return;
  if (deleteConfirmInput.value.trim() !== '注销账号') {
    deleteError.value = '请输入准确的四字确认词：注销账号';
    return;
  }

  deletePending.value = true;
  deleteError.value = '';
  try {
    await session.withStepUp(() =>
      useApi().request(ROUTES.me, {
        method: 'DELETE',
        body: { confirm: '注销账号' },
        schema: deleteAccountResponseSchema,
      }),
    );
    deleteDialogOpen.value = false;
    session.markAnonymous();
    if (typeof window !== 'undefined') {
      window.location.replace(withSiteBase('/'));
    }
  } catch (err) {
    deleteError.value = err instanceof ApiError ? err.message : '注销账号失败，请稍后再试。';
  } finally {
    deletePending.value = false;
  }
}

watch(
  () => session.user.value?.id,
  (nextId, prevId) => {
    if (nextId && nextId !== prevId) {
      syncFormFromSessionUser();
      void Promise.all([loadProfileExtras(), loadIdentitiesCheck(), loadSessions()]);
    }
  },
);

onMounted(() => {
  void initAccountView();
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
      title="暂时无法载入账号信息"
      text="无法连接认证与个人中心服务，请检查网络连接后重试。"
      @retry="initAccountView"
    />

    <StateBlock
      v-else-if="session.status.value !== 'authenticated' || !user"
      state="login"
      return-to="/account/"
      text="登录后即可管理公开资料、Git 署名偏好与账号安全设置。"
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
            :class="{ 'is-active': item.key === 'account' }"
            :aria-current="item.key === 'account' ? 'page' : undefined"
          >
            {{ item.label }}
          </a>
        </div>
      </nav>

      <!-- Review-Only Global Super Admin Notice -->
      <section
        v-if="isReviewOnly"
        class="scs-card scs-account-review-only"
        role="status"
        aria-label="专职审核账号提示"
      >
        <div class="scs-account-review-only__copy">
          <div class="scs-account-hero__title-row">
            <span class="scs-tag scs-tag--brand">专职审核 · 不参与贡献</span>
            <span class="scs-tag">全局超管工作区</span>
          </div>
          <p class="scs-account-review-only__title">
            当前为专职全局超级管理员账号（仅用于内容与认领审核，不参与投稿或积分排行）
          </p>
          <p class="scs-account-review-only__desc">
            账号标识（@{{ user.handle }}）、公开主页与贡献排行榜开关已固定锁定关闭，不签发投稿类 CLI
            / MCP 令牌，也不参与历史 Git 提交身份认领。
          </p>
        </div>
        <a :href="withSiteBase('/review/')" class="scs-btn scs-btn--primary"> 前往内容审核台 → </a>
      </section>

      <!-- 1. Personal Overview Card -->
      <section class="scs-card scs-account-hero" aria-label="个人账号概览">
        <div class="scs-account-hero__main">
          <span class="scs-avatar scs-account-hero__avatar" aria-hidden="true">
            <img v-if="user.avatarUrl" :src="user.avatarUrl" alt="" />
            <span v-else>{{ avatarInitial }}</span>
          </span>

          <div class="scs-account-hero__info">
            <div class="scs-account-hero__title-row">
              <h2 class="scs-account-hero__name">{{ user.displayName }}</h2>
              <span class="scs-tag scs-tag--brand">{{ roleLabel }}</span>
              <span v-if="isReviewOnly" class="scs-tag scs-tag--indigo">
                专职审核 · 不参与贡献
              </span>
              <span
                v-if="user.badges.includes('legacy_contributor')"
                class="scs-tag scs-tag--indigo"
              >
                历史共建者
              </span>
            </div>
            <p class="scs-account-hero__handle">@{{ user.handle }}</p>
          </div>
        </div>

        <div class="scs-account-hero__side">
          <div v-if="!isReviewOnly" class="scs-account-hero__points-box">
            <span class="scs-account-hero__points-label">累计总贡献值</span>
            <strong class="scs-account-hero__points-val scs-tabular">{{ user.totalPoints }}</strong>
          </div>

          <div class="scs-account-hero__links">
            <a
              v-if="isProfilePublic && !isReviewOnly"
              :href="withSiteBase(`/contributors/?handle=${encodeURIComponent(user.handle)}`)"
              class="scs-btn scs-btn--secondary"
            >
              查看公开主页
            </a>
            <a
              v-if="!isReviewOnly"
              :href="withSiteBase('/contribute/')"
              class="scs-btn scs-btn--primary"
            >
              去参与共建
            </a>
            <a
              v-if="session.isReviewer.value"
              :href="withSiteBase('/review/')"
              class="scs-btn"
              :class="isReviewOnly ? 'scs-btn--primary' : 'scs-btn--secondary'"
            >
              内容审核台
            </a>
          </div>
        </div>
      </section>

      <!-- 2. Profile & Privacy Form -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-acc-profile-heading">
        <div class="scs-account-section__head">
          <h2 id="scs-acc-profile-heading" class="scs-account-section__title">
            个人资料与隐私设置
          </h2>
          <p class="scs-account-section__sub">
            设置你在词条贡献者条、贡献排行榜及公开 Git 提交中的展示方式。
          </p>
        </div>

        <FormErrors :errors="profileErrors" :field-labels="profileFieldLabels" />

        <form novalidate @submit.prevent="handleSaveProfile">
          <div class="scs-account-grid-2">
            <FieldRow
              :id="displayNameId"
              label="展示昵称"
              required
              help="1–40 字，显示在顶栏、排行榜与词条贡献者署名处。"
              :error="profileErrors.displayName"
            >
              <template #default="{ id, describedBy, invalid }">
                <input
                  :id="id"
                  v-model="displayName"
                  name="displayName"
                  type="text"
                  maxlength="40"
                  autocomplete="nickname"
                  class="scs-input"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : undefined"
                  required
                  @input="
                    delete profileErrors.displayName;
                    profileSuccess = '';
                  "
                />
              </template>
            </FieldRow>

            <FieldRow
              :id="handleId"
              label="个人标识 (@handle)"
              :required="!isReviewOnly"
              :help="
                isReviewOnly
                  ? '专职全局超级管理员账号标识已锁定，不可修改。'
                  : '3–30 位小写字母、数字或短横线，每 30 天可修改一次。'
              "
              :error="profileErrors.handle"
            >
              <template #default="{ id, describedBy, invalid }">
                <input
                  :id="id"
                  v-model="handle"
                  name="handle"
                  type="text"
                  maxlength="30"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  class="scs-input scs-mono"
                  :disabled="isReviewOnly"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : undefined"
                  :required="!isReviewOnly"
                  @input="
                    delete profileErrors.handle;
                    profileSuccess = '';
                  "
                />
              </template>
            </FieldRow>
          </div>

          <FieldRow
            :id="bioId"
            label="个人简介"
            :help="`选填，最多 200 字（当前 ${bio.length} / 200）。请勿填写学号、手机号等个人敏感隐私。`"
            :error="profileErrors.bio"
          >
            <template #default="{ id, describedBy, invalid }">
              <textarea
                :id="id"
                v-model="bio"
                name="bio"
                rows="3"
                maxlength="200"
                class="scs-textarea"
                placeholder="例如：计科 2024 级本科生，关注操作系统、计算机网络与竞赛资料整理。"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : undefined"
                @input="
                  delete profileErrors.bio;
                  profileSuccess = '';
                "
              />
            </template>
          </FieldRow>

          <fieldset class="scs-account-fieldset">
            <legend class="scs-account-fieldset__legend">主页与排行榜隐私</legend>

            <div class="scs-account-check">
              <input
                :id="`scs-pub-profile-${uid}`"
                v-model="isProfilePublic"
                type="checkbox"
                name="isProfilePublic"
                :disabled="isReviewOnly"
                @change="profileSuccess = ''"
              />
              <label :for="`scs-pub-profile-${uid}`">
                <strong>公开个人共建主页</strong>
                <span>
                  {{
                    isReviewOnly
                      ? '专职审核账号不参与内容贡献，已固定关闭公开个人主页。'
                      : `允许通过 @${handle || user.handle} 查看你的公开贡献主页与代表词条。`
                  }}
                </span>
              </label>
            </div>

            <div class="scs-account-check">
              <input
                :id="`scs-pub-board-${uid}`"
                v-model="isOnLeaderboard"
                type="checkbox"
                name="isOnLeaderboard"
                :disabled="isReviewOnly"
                @change="profileSuccess = ''"
              />
              <label :for="`scs-pub-board-${uid}`">
                <strong>参与贡献榜公开排名</strong>
                <span>
                  {{
                    isReviewOnly
                      ? '专职审核账号不计入贡献值，已固定关闭公开排行榜展示。'
                      : '关闭后你的贡献值仍正常累计，但不会出现在公开排行榜名单中。'
                  }}
                </span>
              </label>
            </div>
          </fieldset>

          <fieldset v-if="!isReviewOnly" class="scs-account-fieldset">
            <legend class="scs-account-fieldset__legend">公开 Git 仓库提交署名方式</legend>

            <div class="scs-account-radio-list">
              <div
                class="scs-account-radio-card"
                :class="{ 'is-checked': gitAttribution === 'alias' }"
              >
                <input
                  :id="`scs-git-alias-${uid}`"
                  v-model="gitAttribution"
                  type="radio"
                  name="gitAttribution"
                  value="alias"
                  @change="
                    delete profileErrors.gitAttribution;
                    profileSuccess = '';
                  "
                />
                <label :for="`scs-git-alias-${uid}`">
                  <strong>使用站内昵称署名（默认保护隐私）</strong>
                  <span>
                    过审内容同步至 GitHub
                    仓库时，使用你的站内昵称与平台免回复地址署名，不暴露个人邮箱或 GitHub 账号。
                  </span>
                </label>
              </div>

              <div
                class="scs-account-radio-card"
                :class="{ 'is-checked': gitAttribution === 'github' }"
              >
                <input
                  :id="`scs-git-github-${uid}`"
                  v-model="gitAttribution"
                  type="radio"
                  name="gitAttribution"
                  value="github"
                  @change="
                    delete profileErrors.gitAttribution;
                    profileSuccess = '';
                  "
                />
                <label :for="`scs-git-github-${uid}`">
                  <strong>使用 GitHub 身份署名（计入 GitHub 贡献记录）</strong>
                  <span>
                    需先绑定 GitHub 账号。启用后未来的过审提交将关联你的 GitHub 身份；请注意<strong
                      >写入公开 Git 历史后无法撤回</strong
                    >。
                  </span>
                </label>
              </div>
            </div>

            <p v-if="!hasGithubIdentity" class="scs-field-row__help">
              提示：当前账号尚未绑定 GitHub，如需启用 GitHub 身份署名，请先前往
              <a :href="withSiteBase('/account/identities')">账号绑定</a> 完成关联。
            </p>
            <p v-if="profileErrors.gitAttribution" class="scs-field-row__error">
              <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
              <span>{{ profileErrors.gitAttribution }}</span>
            </p>
          </fieldset>

          <div class="scs-account-section__foot">
            <AsyncButton type="submit" kind="primary" :pending="profileSaving">
              保存个人资料
            </AsyncButton>
            <span v-if="profileSuccess" role="status" class="scs-account-ok-msg">
              {{ profileSuccess }}
            </span>
          </div>
        </form>
      </section>

      <!-- 3. Password Management -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-acc-pwd-heading">
        <div class="scs-account-section__head">
          <div class="scs-account-section__title-bar">
            <h2 id="scs-acc-pwd-heading" class="scs-account-section__title">登录密码管理</h2>
            <span class="scs-tag" :class="user.hasPassword ? 'scs-tag--success' : ''">
              {{ user.hasPassword ? '已设置登录密码' : '未设置密码（免密登录中）' }}
            </span>
          </div>
          <p class="scs-account-section__sub">
            日常推荐使用邮箱 6 位验证码免密登录；也可按需设置至少 10
            位的独立密码（需二次身份验证）。
          </p>
        </div>

        <form novalidate @submit.prevent="handleSetPassword">
          <FieldRow
            :id="newPasswordId"
            :label="user.hasPassword ? '修改登录密码' : '设置新登录密码'"
            help="密码长度需为 10–128 位。修改密码会退出其他设备，并撤销所有令牌。"
            :error="passwordError || undefined"
          >
            <template #default="{ id, describedBy, invalid }">
              <div class="scs-account-pwd-row">
                <input
                  :id="id"
                  v-model="newPassword"
                  name="newPassword"
                  :type="showNewPassword ? 'text' : 'password'"
                  minlength="10"
                  maxlength="128"
                  autocomplete="new-password"
                  class="scs-input"
                  placeholder="请输入至少 10 位的新密码"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : undefined"
                  @input="
                    passwordError = '';
                    passwordSuccess = '';
                  "
                />
                <button
                  type="button"
                  class="scs-btn scs-btn--secondary"
                  :aria-pressed="showNewPassword ? 'true' : 'false'"
                  @click="showNewPassword = !showNewPassword"
                >
                  {{ showNewPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </template>
          </FieldRow>

          <div class="scs-account-section__foot">
            <AsyncButton type="submit" kind="primary" :pending="passwordPending">
              {{ user.hasPassword ? '更新登录密码' : '设置登录密码' }}
            </AsyncButton>

            <button
              v-if="user.hasPassword"
              type="button"
              class="scs-btn scs-btn--danger"
              :disabled="passwordPending || removePwdPending"
              @click="removePwdOpen = true"
            >
              移除登录密码
            </button>

            <span v-if="passwordSuccess" role="status" class="scs-account-ok-msg">
              {{ passwordSuccess }}
            </span>
          </div>
        </form>
      </section>

      <!-- 4. Active Devices & Sessions -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-acc-sessions-heading">
        <div class="scs-account-section__head scs-account-section__head--split">
          <div>
            <h2 id="scs-acc-sessions-heading" class="scs-account-section__title">
              登录设备与活动会话
            </h2>
            <p class="scs-account-section__sub">
              查看当前账号处于登录状态的浏览器与设备，可随时远程下线。
            </p>
          </div>

          <AsyncButton
            v-if="otherSessionsCount > 0"
            type="button"
            kind="secondary"
            :pending="revokingOthers"
            @click="handleRevokeOthers"
          >
            一键下线其他设备 ({{ otherSessionsCount }})
          </AsyncButton>
        </div>

        <p v-if="sessionsNotice" role="status" class="scs-account-ok-msg">
          {{ sessionsNotice }}
        </p>
        <p v-if="sessionsError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ sessionsError }}</span>
        </p>

        <div v-if="sessionsLoading && sessionsList.length === 0" class="scs-skeleton-lines">
          <div class="scs-skeleton-bar" />
          <div class="scs-skeleton-bar scs-skeleton-bar--short" />
        </div>

        <p v-else-if="sessionsList.length === 0" class="scs-field-row__help">暂无活动会话记录。</p>

        <ul v-else class="scs-session-list" role="list">
          <li v-for="item in sessionsList" :key="item.id" class="scs-session-item">
            <div class="scs-session-item__main">
              <div class="scs-session-item__title">
                <strong>{{ item.device }}</strong>
                <span v-if="item.current" class="scs-tag scs-tag--success">当前设备</span>
                <span class="scs-tag">{{ formatAuthMethod(item.authMethod) }}</span>
              </div>
              <p class="scs-session-item__meta scs-tabular">
                登录于 {{ formatDateTime(item.createdAt) }} · 最近活跃
                {{ formatDateTime(item.lastSeenAt) }}
              </p>
            </div>

            <AsyncButton
              v-if="!item.current"
              type="button"
              kind="secondary"
              :pending="revokingSessionId === item.id"
              :disabled="Boolean(revokingSessionId) || revokingOthers"
              @click="handleRevokeSession(item.id)"
            >
              下线该设备
            </AsyncButton>
          </li>
        </ul>
      </section>

      <!-- 4.5 CLI & AI Scoped Access Tokens + Quick MCP Setup -->
      <AccessTokenPanel id="tokens" ref="accessTokenPanelRef" />

      <!-- 5. Danger Zone: Account Deletion -->
      <section
        class="scs-card scs-account-section scs-account-section--danger"
        aria-labelledby="scs-acc-danger-heading"
      >
        <div class="scs-account-section__head scs-account-section__head--split">
          <div>
            <h2 id="scs-acc-danger-heading" class="scs-account-section__title">危险操作区</h2>
            <p class="scs-account-section__sub">
              注销账号将清除你的个人资料、登录绑定与 QQ 关联（需先处理或撤回待审核投稿；已按 CC
              BY-SA 4.0 合入公开 Git 仓库的知识库内容将按开源协议保留）。
            </p>
          </div>

          <button type="button" class="scs-btn scs-btn--danger" @click="openDeleteDialog">
            注销账号
          </button>
        </div>
      </section>

      <!-- Confirm Remove Password Dialog -->
      <ConfirmDialog
        v-model:open="removePwdOpen"
        title="确认移除登录密码"
        description="移除后将无法通过密码登录，你仍可使用绑定邮箱 6 位验证码或关联的 GitHub / Google 账号登录。"
        confirm-text="确认移除密码"
        kind="danger"
        :pending="removePwdPending"
        @confirm="handleRemovePassword"
      />

      <!-- Confirm Account Deletion Dialog -->
      <ConfirmDialog
        v-model:open="deleteDialogOpen"
        title="确认永久注销账号"
        description="注销后当前账号的登录方式、会话、个人主页与 QQ 机器人绑定将立即失效，此操作不可撤销。"
        confirm-text="永久注销账号"
        kind="danger"
        :pending="deletePending"
        @confirm="handleDeleteAccount"
      >
        <FieldRow
          :id="deleteConfirmId"
          label="请输入「注销账号」以确认操作"
          required
          :error="deleteError || undefined"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="deleteConfirmInput"
              name="confirmDelete"
              type="text"
              autocomplete="off"
              class="scs-input"
              placeholder="注销账号"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : undefined"
              @input="deleteError = ''"
            />
          </template>
        </FieldRow>
      </ConfirmDialog>
    </template>
  </div>
</template>

<style>
.scs-account-center {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin-block: 12px 36px;
  min-width: 0;
  max-width: 100%;
}

.scs-account-subnav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}

.scs-account-review-only {
  padding: 20px 24px;
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px 24px;
}

.scs-account-review-only__copy {
  flex: 1 1 440px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-account-review-only__title {
  margin: 2px 0 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 15.5px !important;
  font-weight: 650 !important;
  line-height: 1.45 !important;
}

.scs-account-review-only__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-account-hero {
  padding: 22px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 18px 24px;
}

.scs-account-hero__main {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

.scs-account-hero__avatar {
  width: 52px;
  height: 52px;
  font-size: 19px;
}

.scs-account-hero__info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-account-hero__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-account-hero__name {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
  line-height: 1.3 !important;
}

.scs-account-hero__handle {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-family: var(--scs-font-mono);
  font-size: 13px !important;
  line-height: 1.4 !important;
}

.scs-account-hero__side {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px 20px;
}

.scs-account-hero__points-box {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.scs-account-hero__points-label {
  color: var(--scs-text-subtle);
  font-size: 12px;
  font-weight: 500;
}

.scs-account-hero__points-val {
  color: var(--scs-brand);
  font-size: 24px;
  font-weight: 700;
  line-height: 1.15;
}

.scs-account-hero__links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.scs-account-section {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
  max-width: 100%;
}

.scs-account-section--danger {
  border-color: var(--scs-danger-border);
}

.scs-account-section__head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--scs-line);
}

.scs-account-section__head--split {
  flex-direction: row;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.scs-account-section__title-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.scs-account-section__title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 17.5px !important;
  font-weight: 640 !important;
  line-height: 1.35 !important;
}

.scs-account-section__sub {
  margin: 4px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.55 !important;
  max-width: 66ch;
}

.scs-account-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 18px;
}

.scs-account-fieldset {
  --option-padding: 14px;
  margin: 0 0 18px;
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.scs-account-fieldset__legend {
  padding: 0 6px;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 600;
}

.scs-account-check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  /* Match the radio card's inset including its border. */
  padding-inline: calc(var(--option-padding) + 1px);
}

.scs-account-check input[type='checkbox'],
.scs-account-radio-card input[type='radio'] {
  margin: 2px 0 0;
  width: 17px;
  height: 17px;
  flex: none;
  cursor: pointer;
}

.scs-account-check label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13.5px;
  line-height: 1.5;
  cursor: pointer;
}

.scs-account-check label span {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
}

.scs-account-radio-list {
  display: grid;
  gap: 10px;
}

.scs-account-radio-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px var(--option-padding);
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-page);
  transition:
    border-color 140ms ease,
    background-color 140ms ease;
}

.scs-account-radio-card.is-checked {
  border-color: var(--scs-brand);
  background: var(--scs-brand-soft);
}

.scs-account-radio-card label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 13.5px;
  line-height: 1.5;
  cursor: pointer;
}

.scs-account-radio-card label span {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
}

.scs-account-pwd-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
}

.scs-account-section__foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 4px;
}

.scs-account-ok-msg {
  color: var(--scs-success-text);
  font-size: 13.5px;
  font-weight: 500;
}

.scs-session-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-session-item {
  margin: 0 !important;
  padding: 12px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
}

.scs-session-item__main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-session-item__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
}

.scs-session-item__meta {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12.5px !important;
  line-height: 1.45 !important;
}

@media (max-width: 760px) {
  .scs-account-grid-2 {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-account-hero,
  .scs-account-section {
    padding: 18px 16px;
  }

  .scs-account-hero__points-box {
    align-items: flex-start;
  }
}
</style>
