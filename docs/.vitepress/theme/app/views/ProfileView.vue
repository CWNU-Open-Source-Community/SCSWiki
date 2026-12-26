<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { publicProfileResponseSchema, type PublicProfile } from '@scswiki/shared/contracts/profile';
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { isInternalSiteHref } from '../../api/safe-links';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import StateBlock from '../ui/StateBlock.vue';

const session = useSession();
const query = useQueryParams(['u'] as const);

const profile = ref<PublicProfile | null>(null);
const loading = ref(false);
const notFound = ref(false);
const errorState = ref<'error' | 'offline' | null>(null);
const errorMessage = ref('');
const avatarBroken = ref(false);

let activeController: AbortController | null = null;

const handle = computed(() => query.values.value.u.trim());
const isOwnProfile = computed(() =>
  Boolean(profile.value && session.user.value?.handle === profile.value.handle),
);

const typeLabels: Record<SubmissionType, { label: string; tone: string }> = {
  course_material: { label: '课程资料', tone: 'scs-tag--brand' },
  event_entry: { label: '竞赛与活动', tone: 'scs-tag--indigo' },
  page_revision: { label: '页面修订', tone: 'scs-tag--success' },
  faq_guide: { label: '问答与导学', tone: 'scs-tag--indigo' },
  quick_fix: { label: '快速纠错', tone: '' },
};

function formatDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function safeContributionHref(pagePath: string): string | null {
  const trimmed = pagePath.trim();
  if (!isInternalSiteHref(trimmed)) return null;
  return withBase(trimmed);
}

function initialOf(name: string): string {
  const clean = name.trim();
  return clean ? clean.charAt(0).toUpperCase() : '?';
}

async function loadProfile(): Promise<void> {
  activeController?.abort();
  activeController = null;

  if (!apiAvailable) {
    profile.value = null;
    loading.value = false;
    notFound.value = false;
    errorState.value = null;
    return;
  }

  const targetHandle = handle.value;
  if (!targetHandle) {
    profile.value = null;
    loading.value = false;
    notFound.value = false;
    errorState.value = null;
    return;
  }

  const controller = new AbortController();
  activeController = controller;
  loading.value = true;
  notFound.value = false;
  errorState.value = null;
  errorMessage.value = '';
  avatarBroken.value = false;

  try {
    const res = await useApi().request(ROUTES.user(targetHandle), {
      method: 'GET',
      schema: publicProfileResponseSchema,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    profile.value = res;
  } catch (err) {
    if (controller.signal.aborted) return;
    profile.value = null;
    if (err instanceof ApiError) {
      if (err.kind === 'not_found' || err.code === 'user_not_found') {
        notFound.value = true;
        return;
      }
      errorState.value = err.kind === 'offline' ? 'offline' : 'error';
      errorMessage.value = err.message;
    } else {
      errorState.value =
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error';
      errorMessage.value = '暂时无法载入贡献者主页，请稍后再试。';
    }
  } finally {
    if (activeController === controller) {
      activeController = null;
      loading.value = false;
    }
  }
}

watch(handle, () => {
  void loadProfile();
});

onMounted(() => {
  void session.ensure();
  void loadProfile();
});

onBeforeUnmount(() => {
  activeController?.abort();
  activeController = null;
});
</script>

<template>
  <div class="scs-profile">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock
      v-else-if="!handle"
      state="empty"
      title="请选择一位社区共建者"
      text="从贡献榜或知识库页面底部的「本页共建者」点击昵称即可查看公开贡献主页。"
      action-label="前往贡献榜"
      action-href="/leaderboard/"
    />

    <StateBlock v-else-if="loading" state="loading" />

    <StateBlock
      v-else-if="notFound"
      state="empty"
      title="未找到该贡献者主页"
      text="未找到该贡献者主页，或对方已将主页设为不公开。"
      action-label="返回贡献榜"
      action-href="/leaderboard/"
    />

    <StateBlock
      v-else-if="errorState"
      :state="errorState"
      :text="errorMessage || undefined"
      @retry="loadProfile"
    />

    <template v-else-if="profile">
      <!-- Top Profile Card -->
      <section class="scs-card scs-profile__header" aria-label="贡献者基本信息">
        <div class="scs-profile__identity">
          <span class="scs-avatar scs-profile__avatar" aria-hidden="true">
            <img
              v-if="profile.avatarUrl && !avatarBroken"
              :src="profile.avatarUrl"
              :alt="''"
              width="64"
              height="64"
              referrerpolicy="no-referrer"
              @error="avatarBroken = true"
            />
            <span v-else>{{ initialOf(profile.displayName) }}</span>
          </span>

          <div class="scs-profile__info">
            <div class="scs-profile__name-row">
              <h2 class="scs-profile__name">{{ profile.displayName }}</h2>
              <span class="scs-profile__handle scs-mono">@{{ profile.handle }}</span>
              <span
                v-if="profile.badges.includes('legacy_contributor')"
                class="scs-tag scs-tag--indigo"
              >
                历史共建者
              </span>
              <span v-if="isOwnProfile" class="scs-tag scs-tag--brand">我</span>
            </div>

            <p v-if="profile.bio" class="scs-profile__bio">{{ profile.bio }}</p>
            <p v-else class="scs-profile__bio is-muted">这位共建者暂未填写个人简介。</p>

            <div class="scs-profile__meta">
              <span class="scs-tabular">加入时间：{{ formatDate(profile.joinedAt) }}</span>
              <a v-if="isOwnProfile" :href="withBase('/account/')" class="scs-profile__edit-link">
                编辑个人资料 →
              </a>
            </div>
          </div>
        </div>

        <div class="scs-profile__metrics" aria-label="贡献值统计">
          <div class="scs-profile__metric-card">
            <span class="scs-profile__metric-label">本学期贡献值</span>
            <strong class="scs-profile__metric-value is-brand scs-tabular">{{
              profile.semesterPoints
            }}</strong>
          </div>
          <div class="scs-profile__metric-card">
            <span class="scs-profile__metric-label">累计总贡献值</span>
            <strong class="scs-profile__metric-value scs-tabular">{{ profile.totalPoints }}</strong>
          </div>
        </div>
      </section>

      <!-- Recent Public Approved Contributions -->
      <section class="scs-card scs-profile__contrib" aria-labelledby="scs-profile-contrib-heading">
        <div class="scs-profile__section-head">
          <h2 id="scs-profile-contrib-heading" class="scs-profile__section-title">最近公开贡献</h2>
          <span class="scs-profile__section-count scs-tabular"
            >共 {{ profile.contributions.length }} 条公开记录</span
          >
        </div>

        <div v-if="profile.contributions.length === 0" class="scs-profile__empty">
          <p>暂无公开展示的过审贡献记录。</p>
        </div>

        <ul v-else class="scs-profile__list">
          <li
            v-for="(item, idx) in profile.contributions"
            :key="`${item.pagePath}:${item.approvedAt}:${idx}`"
            class="scs-profile__item"
          >
            <div class="scs-profile__item-main">
              <span class="scs-tag" :class="typeLabels[item.type].tone">
                {{ typeLabels[item.type].label }}
              </span>
              <a
                v-if="safeContributionHref(item.pagePath)"
                :href="safeContributionHref(item.pagePath)!"
                class="scs-profile__item-title"
              >
                {{ item.title }}
              </a>
              <span v-else class="scs-profile__item-title">{{ item.title }}</span>
            </div>

            <div class="scs-profile__item-side">
              <span class="scs-tag scs-tag--success scs-tabular">+{{ item.points }} 贡献值</span>
              <time :datetime="item.approvedAt" class="scs-profile__item-date scs-tabular">
                {{ formatDate(item.approvedAt) }}
              </time>
            </div>
          </li>
        </ul>
      </section>

      <nav class="scs-profile__nav" aria-label="贡献榜导航">
        <a :href="withBase('/leaderboard/')" class="scs-btn scs-btn--secondary">← 返回贡献榜</a>
        <a :href="withBase('/contribute/')" class="scs-btn scs-btn--primary">参与知识库共建</a>
      </nav>
    </template>
  </div>
</template>

<style scoped>
.scs-profile {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.scs-profile__header {
  padding: 24px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 24px;
  align-items: center;
}

.scs-profile__identity {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  min-width: 0;
}

.scs-profile__avatar {
  width: 64px;
  height: 64px;
  font-size: 24px;
}

.scs-profile__info {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.scs-profile__name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.scs-profile__name {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 22px !important;
  font-weight: 650 !important;
  line-height: 1.3 !important;
}

.scs-profile__handle {
  color: var(--scs-text-subtle);
  font-size: 13.5px;
}

.scs-profile__bio {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
  max-width: 60ch;
}

.scs-profile__bio.is-muted {
  color: var(--scs-text-subtle) !important;
}

.scs-profile__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-profile__edit-link {
  color: var(--scs-brand) !important;
  font-weight: 500;
  text-decoration: none !important;
}

.scs-profile__edit-link:hover {
  text-decoration: underline !important;
}

.scs-profile__metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(126px, 1fr));
  gap: 12px;
}

.scs-profile__metric-card {
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-soft);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.scs-profile__metric-label {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
}

.scs-profile__metric-value {
  color: var(--scs-text-primary);
  font-size: 24px;
  font-weight: 700;
  line-height: 1.2;
}

.scs-profile__metric-value.is-brand {
  color: var(--scs-brand);
}

.scs-profile__contrib {
  overflow: hidden;
}

.scs-profile__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 16px 24px;
  background: var(--scs-bg-soft);
  border-bottom: 1px solid var(--scs-line);
}

.scs-profile__section-title {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 16px !important;
  font-weight: 620 !important;
  line-height: 1.4 !important;
}

.scs-profile__section-count {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-profile__empty {
  padding: 32px 24px;
  color: var(--scs-text-subtle);
  font-size: 14px;
  text-align: center;
}

.scs-profile__empty p {
  margin: 0 !important;
}

.scs-profile__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
}

.scs-profile__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--scs-line);
}

.scs-profile__item:last-child {
  border-bottom: 0;
}

.scs-profile__item-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.scs-profile__item-title {
  color: var(--scs-text-primary) !important;
  font-size: 14.5px;
  font-weight: 550;
  line-height: 1.5;
  text-decoration: none !important;
  overflow-wrap: anywhere;
}

a.scs-profile__item-title:hover {
  color: var(--scs-brand) !important;
  text-decoration: underline !important;
}

.scs-profile__item-side {
  display: flex;
  align-items: center;
  flex: none;
  gap: 12px;
}

.scs-profile__item-date {
  color: var(--scs-text-subtle);
  font-size: 13px;
}

.scs-profile__nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

@media (max-width: 820px) {
  .scs-profile__header {
    grid-template-columns: minmax(0, 1fr);
    padding: 20px 18px;
  }

  .scs-profile__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .scs-profile__identity {
    flex-direction: column;
    gap: 14px;
  }

  .scs-profile__section-head,
  .scs-profile__item {
    padding: 14px 16px;
  }

  .scs-profile__item {
    flex-direction: column;
    align-items: flex-start;
  }

  .scs-profile__item-side {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
