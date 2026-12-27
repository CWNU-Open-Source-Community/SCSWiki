<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { withBase } from 'vitepress';
import {
  leaderboardResponseSchema,
  type LeaderboardEntry,
} from '@scswiki/shared/contracts/leaderboard';
import { createBindCodeResponseSchema } from '@scswiki/shared/contracts/profile';
import { semesterKey } from '@scswiki/shared/points';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, apiMock } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { isInternalSiteHref } from '../../api/safe-links';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import StateBlock from '../ui/StateBlock.vue';

type TagTone = 'brand' | 'indigo' | 'success' | 'neutral';

type ShowcaseMeta = {
  titleTag: string;
  tagTone: TagTone;
  verifiedProviders: ReadonlyArray<'github' | 'email'>;
  featuredEntryTitle: string;
  featuredEntryPath: string;
};

const SEMESTER_RE = /^20\d{2}-(?:Spring|Fall)$/;

function deriveContributorTitle(
  points: number,
  approvedCount: number,
): { titleTag: string; tagTone: TagTone } {
  if (points >= 280) {
    return { titleTag: '资料拓荒者', tagTone: 'brand' };
  }
  if (points >= 190 || (points >= 150 && approvedCount >= 6)) {
    return { titleTag: '核心导学作者', tagTone: 'indigo' };
  }
  if (points >= 100 || approvedCount >= 4) {
    return { titleTag: '热心勘误员', tagTone: 'success' };
  }
  return { titleTag: '新人共建者', tagTone: 'neutral' };
}

function previousSemesterOf(sem: string): string {
  const match = /^(20\d{2})-(Spring|Fall)$/.exec(sem);
  if (!match) return '2026-Spring';
  const year = Number(match[1]);
  const term = match[2];
  return term === 'Fall' ? `${year}-Spring` : `${year - 1}-Fall`;
}

function formatSemesterLabel(sem: string): string {
  const match = /^(20\d{2})-(Spring|Fall)$/.exec(sem);
  if (!match) return sem;
  return `${match[1]} ${match[2] === 'Fall' ? '秋季学期' : '春季学期'}`;
}

function buildRecentSemesters(current: string, active: string): string[] {
  const list: string[] = [];
  let cursor = current;
  for (let i = 0; i < 6; i += 1) {
    list.push(cursor);
    cursor = previousSemesterOf(cursor);
  }
  if (active && SEMESTER_RE.test(active) && !list.includes(active)) {
    list.push(active);
  }
  return list;
}

const session = useSession();
const query = useQueryParams(['semester', 'scope'] as const);
const uid = useId();
const captionId = `scs-lb-caption-${uid}`;
const bindDialogTitleId = `scs-lb-bind-title-${uid}`;

const currentDefaultSemester = semesterKey(new Date());

const activeScope = computed<'semester' | 'all'>(() =>
  query.values.value.scope === 'all' ? 'all' : 'semester',
);

const selectedSemester = computed<string>(() => {
  const raw = query.values.value.semester.trim();
  return SEMESTER_RE.test(raw) ? raw : currentDefaultSemester;
});

const semesterOptions = computed(() =>
  buildRecentSemesters(currentDefaultSemester, selectedSemester.value),
);

const items = ref<LeaderboardEntry[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const loadingMore = ref(false);
const errorState = ref<'error' | 'offline' | null>(null);
const errorMessage = ref('');
const brokenAvatars = ref<Record<string, boolean>>({});
const myAvatarBroken = ref(false);

const showcaseMap = ref<Readonly<Record<string, ShowcaseMeta>>>({});

let activeController: AbortController | null = null;

// Quick QQ Bind Code Modal State
const bindDialogEl = ref<HTMLDialogElement | null>(null);
const bindLoading = ref(false);
const bindCooldown = ref(0);
const bindError = ref('');
const bindResult = ref<{ code: string; command: string; expiresAt: string } | null>(null);
const copyAnnouncement = ref('');

const myLeaderboardEntry = computed<LeaderboardEntry | null>(() => {
  const myHandle = session.user.value?.handle;
  if (!myHandle) return null;
  return items.value.find((entry) => entry.user.handle === myHandle) ?? null;
});

const myDisplayedPoints = computed<number>(() => {
  if (myLeaderboardEntry.value) {
    return myLeaderboardEntry.value.points;
  }
  return session.user.value?.totalPoints ?? 0;
});

function formatRank(rank: number): string {
  return rank < 10 ? `0${rank}` : String(rank);
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() : '?';
}

function toneClass(tone: TagTone): string {
  if (tone === 'brand') return 'scs-tag--brand';
  if (tone === 'indigo') return 'scs-tag--indigo';
  if (tone === 'success') return 'scs-tag--success';
  return '';
}

function rowMeta(entry: LeaderboardEntry): {
  titleTag: string;
  tagTone: TagTone;
  verifiedProviders: ReadonlyArray<'github' | 'email'>;
  featuredEntryTitle: string | null;
  featuredEntryHref: string | null;
} {
  const showcase = showcaseMap.value[entry.user.handle];
  const derived = deriveContributorTitle(entry.points, entry.approvedCount);
  const featuredPath = showcase?.featuredEntryPath ?? '';
  const safeHref = featuredPath && isInternalSiteHref(featuredPath) ? withBase(featuredPath) : null;

  return {
    titleTag: showcase?.titleTag ?? derived.titleTag,
    tagTone: showcase?.tagTone ?? derived.tagTone,
    verifiedProviders: showcase?.verifiedProviders ?? [],
    featuredEntryTitle:
      safeHref && showcase?.featuredEntryTitle ? showcase.featuredEntryTitle : null,
    featuredEntryHref: safeHref,
  };
}

function switchScope(nextScope: 'semester' | 'all'): void {
  if (nextScope === 'all') {
    query.set({ scope: 'all', semester: undefined });
  } else {
    const sem =
      selectedSemester.value === currentDefaultSemester ? undefined : selectedSemester.value;
    query.set({ scope: undefined, semester: sem });
  }
}

function handleSemesterChange(event: Event): void {
  const target = event.target as HTMLSelectElement;
  const nextSem = target.value;
  if (!SEMESTER_RE.test(nextSem)) return;
  query.set({
    scope: undefined,
    semester: nextSem === currentDefaultSemester ? undefined : nextSem,
  });
}

function viewPreviousSemester(): void {
  const prev = previousSemesterOf(selectedSemester.value);
  query.set({
    scope: undefined,
    semester: prev === currentDefaultSemester ? undefined : prev,
  });
}

async function fetchLeaderboard(append = false): Promise<void> {
  if (!apiAvailable) {
    items.value = [];
    nextCursor.value = null;
    loading.value = false;
    loadingMore.value = false;
    return;
  }

  if (append) {
    if (!nextCursor.value || loadingMore.value || loading.value) return;
    loadingMore.value = true;
  } else {
    activeController?.abort();
    loading.value = true;
    errorState.value = null;
    errorMessage.value = '';
  }

  const controller = new AbortController();
  if (!append) {
    activeController = controller;
  }

  try {
    const scope = activeScope.value;
    const sem = scope === 'semester' ? selectedSemester.value : undefined;
    const res = await useApi().request(ROUTES.leaderboard, {
      method: 'GET',
      query: {
        scope,
        semester: sem,
        limit: 50,
        cursor: append ? (nextCursor.value ?? undefined) : undefined,
      },
      schema: leaderboardResponseSchema,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;

    if (append) {
      items.value = [...items.value, ...res.items];
    } else {
      items.value = res.items;
    }
    nextCursor.value = res.nextCursor;
  } catch (err) {
    if (controller.signal.aborted) return;
    if (!append) {
      items.value = [];
      nextCursor.value = null;
    }
    if (err instanceof ApiError) {
      errorState.value = err.kind === 'offline' ? 'offline' : 'error';
      errorMessage.value = err.message;
    } else {
      errorState.value =
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error';
      errorMessage.value = '暂时无法载入贡献榜，请稍后再试。';
    }
  } finally {
    if (append) {
      loadingMore.value = false;
    } else if (activeController === controller) {
      activeController = null;
      loading.value = false;
    }
  }
}

function formatExpiryTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '10 分钟内有效';
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `有效期至 ${hh}:${mm}（10 分钟内有效）`;
}

async function generateBindCode(): Promise<void> {
  if (bindLoading.value) return;
  bindLoading.value = true;
  bindError.value = '';
  copyAnnouncement.value = '';

  try {
    const res = await useApi().request(ROUTES.meQqBindCode, {
      method: 'POST',
      body: {},
      schema: createBindCodeResponseSchema,
    });
    bindResult.value = res;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.kind === 'unauthenticated') {
        closeBindDialog();
        session.openAuthModal('/leaderboard/');
        return;
      }
      if (err.retryAfterSeconds) {
        bindCooldown.value = err.retryAfterSeconds;
      }
      bindError.value = err.message;
    } else {
      bindError.value = '获取 6 位绑定码失败，请稍后重试。';
    }
  } finally {
    bindLoading.value = false;
  }
}

async function openBindDialog(): Promise<void> {
  if (session.status.value !== 'authenticated') {
    session.openAuthModal('/leaderboard/');
    return;
  }
  copyAnnouncement.value = '';
  bindError.value = '';
  await nextTick();
  const el = bindDialogEl.value;
  if (el && !el.open) {
    if (typeof el.showModal === 'function') {
      el.showModal();
    } else {
      el.setAttribute('open', '');
    }
  }
  if (!bindResult.value) {
    void generateBindCode();
  }
}

function closeBindDialog(): void {
  const el = bindDialogEl.value;
  if (!el || !el.open) return;
  el.returnValue = '';
  if (typeof el.close === 'function') {
    el.close();
  } else {
    el.removeAttribute('open');
  }
}

function handleBindDialogClose(): void {
  if (bindDialogEl.value) {
    bindDialogEl.value.returnValue = '';
  }
}

function handleBindDialogBackdropClick(event: MouseEvent): void {
  const el = bindDialogEl.value;
  if (!el || typeof HTMLDialogElement === 'undefined') return;
  if ('closedBy' in HTMLDialogElement.prototype) return;
  if (event.target !== el) return;
  const rect = el.getBoundingClientRect();
  const inside =
    rect.top <= event.clientY &&
    event.clientY <= rect.top + rect.height &&
    rect.left <= event.clientX &&
    event.clientX <= rect.left + rect.width;
  if (!inside) {
    closeBindDialog();
  }
}

async function copyBindCommand(): Promise<void> {
  if (!bindResult.value) return;
  const commandText = bindResult.value.command;
  try {
    await navigator.clipboard.writeText(commandText);
    copyAnnouncement.value = `已复制指令：${commandText}`;
  } catch {
    copyAnnouncement.value = `请手动复制指令：${commandText}`;
  }
}

watch([activeScope, selectedSemester], () => {
  void fetchLeaderboard(false);
});

watch(
  () => session.user.value?.avatarUrl,
  () => {
    myAvatarBroken.value = false;
  },
);

onMounted(async () => {
  if (import.meta.env.DEV && apiMock) {
    try {
      const mod = await import('../../mock/fixtures/leaderboard');
      showcaseMap.value = mod.mockContributorShowcaseMeta;
    } catch {
      // Ignore dev-only showcase metadata error.
    }
  }
  void session.ensure();
  void fetchLeaderboard(false);
});

onBeforeUnmount(() => {
  activeController?.abort();
  activeController = null;
});
</script>

<template>
  <div class="scs-lb" data-scs-own-header>
    <!-- Top Dual White Cards (Strictly Aligned Top & Bottom Edges) -->
    <div class="scs-lb__hero-grid">
      <!-- Left Card: Title, Subtitle & Nested 10px -> 6px Segmented Track -->
      <section class="scs-card scs-lb-header-card" aria-label="排行榜时间维度切换">
        <div class="scs-lb-header-card__top">
          <div class="scs-lb-header-card__title-row">
            <h2 class="scs-lb__title">共建贡献值排行榜</h2>
            <select
              v-if="activeScope === 'semester'"
              class="scs-lb__sem-select"
              :value="selectedSemester"
              aria-label="选择历史学期"
              @change="handleSemesterChange"
            >
              <option v-for="sem in semesterOptions" :key="sem" :value="sem">
                {{ formatSemesterLabel(sem) }}
              </option>
            </select>
          </div>
          <p class="scs-lb__subtitle">记录每一位参与资料补充、词条修订与内容勘误的学院共建者</p>
        </div>

        <div class="scs-segmented scs-lb__tabs" role="group" aria-label="榜单范围">
          <button
            type="button"
            class="scs-segmented__item scs-lb__tab"
            :class="{ 'is-active': activeScope === 'semester' }"
            :aria-pressed="activeScope === 'semester'"
            @click="switchScope('semester')"
          >
            {{ formatSemesterLabel(selectedSemester) }}榜
          </button>
          <button
            type="button"
            class="scs-segmented__item scs-lb__tab"
            :class="{ 'is-active': activeScope === 'all' }"
            :aria-pressed="activeScope === 'all'"
            @click="switchScope('all')"
          >
            历史总榜
          </button>
        </div>
      </section>

      <!-- Right Card: My Contributor Card & Quick QQ Robot Bind Trigger -->
      <section class="scs-card scs-lb-my-card" aria-label="我的共建名片">
        <template v-if="session.status.value === 'authenticated' && session.user.value">
          <div class="scs-lb-my-card__head">
            <strong class="scs-lb-my-card__name">{{ session.user.value.displayName }}</strong>
            <span class="scs-tag">我的共建名片</span>
          </div>

          <div class="scs-lb-my-card__body">
            <div class="scs-lb-my-card__stats">
              <span class="scs-avatar scs-lb-my-card__avatar" aria-hidden="true">
                <img
                  v-if="session.user.value.avatarUrl && !myAvatarBroken"
                  :src="session.user.value.avatarUrl"
                  alt=""
                  width="44"
                  height="44"
                  referrerpolicy="no-referrer"
                  @error="myAvatarBroken = true"
                />
                <span v-else>{{ initialOf(session.user.value.displayName) }}</span>
              </span>

              <div class="scs-lb-my-card__metrics">
                <div class="scs-lb-metric">
                  <span class="scs-lb-metric__label">当前积分</span>
                  <strong class="scs-lb-metric__value is-brand scs-tabular">{{
                    myDisplayedPoints
                  }}</strong>
                </div>
                <span class="scs-lb-metric__dot" aria-hidden="true">·</span>
                <div class="scs-lb-metric">
                  <span class="scs-lb-metric__label">当前排名</span>
                  <strong class="scs-lb-metric__value scs-tabular">{{
                    myLeaderboardEntry ? `#${myLeaderboardEntry.rank}` : '未上榜'
                  }}</strong>
                </div>
              </div>
            </div>

            <button
              type="button"
              class="scs-btn scs-btn--primary scs-lb-my-card__cta"
              @click="openBindDialog"
            >
              绑定 QQ 群机器人（获取 6 位绑定码）
            </button>
          </div>

          <p class="scs-lb-my-card__hint">
            <span class="scs-lb-my-card__hint-icon" aria-hidden="true">i</span>
            <span>绑定后可在 QQ 群 @机器人 查积分并接收过审喜报</span>
          </p>
        </template>

        <template v-else>
          <div class="scs-lb-my-card__head">
            <strong class="scs-lb-my-card__name">我的共建名片</strong>
            <span class="scs-tag">未登录</span>
          </div>

          <div class="scs-lb-my-card__body is-guest">
            <p class="scs-lb-my-card__guest-text">登录查看我的共建名片与绑定 QQ 群机器人</p>
            <button
              v-if="apiAvailable"
              type="button"
              class="scs-btn scs-btn--primary scs-lb-my-card__cta"
              @click="session.openAuthModal('/leaderboard/')"
            >
              登录 / 注册
            </button>
            <a
              v-else
              :href="withBase('/contribute/')"
              class="scs-btn scs-btn--secondary scs-lb-my-card__cta"
            >
              了解参与共建
            </a>
          </div>

          <p class="scs-lb-my-card__hint">
            <span class="scs-lb-my-card__hint-icon" aria-hidden="true">i</span>
            <span>绑定后可在 QQ 群 @机器人 查积分并接收过审喜报</span>
          </p>
        </template>
      </section>
    </div>

    <!-- Main Leaderboard Table / State Section -->
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock v-else-if="loading && items.length === 0" state="loading" />

    <StateBlock
      v-else-if="errorState && items.length === 0"
      :state="errorState"
      :text="errorMessage || undefined"
      @retry="fetchLeaderboard(false)"
    />

    <StateBlock
      v-else-if="!loading && items.length === 0"
      state="empty"
      title="暂无贡献记录"
      :text="
        activeScope === 'semester' ? '本学期还没有贡献记录。' : '当前还没有公开的累计贡献记录。'
      "
    >
      <template #actions>
        <button
          v-if="activeScope === 'semester'"
          type="button"
          class="scs-btn scs-btn--primary"
          @click="viewPreviousSemester"
        >
          查看上学期
        </button>
        <a :href="withBase('/contribute/')" class="scs-btn scs-btn--secondary">去补充知识库</a>
      </template>
    </StateBlock>

    <section v-else class="scs-card scs-lb-board" aria-label="贡献值排行榜">
      <div class="scs-lb-table-wrap" tabindex="0" role="region" :aria-labelledby="captionId">
        <table class="scs-lb-table">
          <caption :id="captionId" class="scs-visually-hidden">
            {{
              activeScope === 'all'
                ? 'SCSWiki 历史总榜贡献者排名'
                : `SCSWiki ${formatSemesterLabel(selectedSemester)}贡献者排名`
            }}
          </caption>
          <thead>
            <tr>
              <th scope="col" class="col-rank">排名</th>
              <th scope="col" class="col-user">贡献者</th>
              <th scope="col" class="col-title">共建头衔</th>
              <th scope="col" class="col-count is-num">过审贡献数</th>
              <th scope="col" class="col-entry">代表贡献词条</th>
              <th scope="col" class="col-points is-num">累计贡献值</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in items"
              :key="entry.user.handle"
              :class="{ 'is-me': session.user.value?.handle === entry.user.handle }"
            >
              <td class="col-rank scs-tabular" data-label="排名">
                <span
                  class="scs-lb-rank"
                  :class="{
                    'is-top1': entry.rank === 1,
                    'is-top3': entry.rank <= 3,
                  }"
                >
                  {{ formatRank(entry.rank) }}
                </span>
              </td>

              <th scope="row" class="col-user" data-label="贡献者">
                <div class="scs-lb-user-cell">
                  <span class="scs-avatar scs-lb-user-avatar" aria-hidden="true">
                    <img
                      v-if="entry.user.avatarUrl && !brokenAvatars[entry.user.handle]"
                      :src="entry.user.avatarUrl"
                      alt=""
                      width="36"
                      height="36"
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="brokenAvatars[entry.user.handle] = true"
                    />
                    <span v-else>{{ initialOf(entry.user.displayName) }}</span>
                  </span>

                  <div class="scs-lb-user-meta">
                    <a
                      class="scs-lb-user-name"
                      :href="withBase('/contributors/?u=' + encodeURIComponent(entry.user.handle))"
                    >
                      {{ entry.user.displayName }}
                    </a>
                    <span
                      v-if="session.user.value?.handle === entry.user.handle"
                      class="scs-tag scs-tag--brand scs-lb-badge-me"
                    >
                      我
                    </span>
                    <span
                      v-for="provider in rowMeta(entry).verifiedProviders"
                      :key="provider"
                      class="scs-tag scs-lb-badge-provider"
                    >
                      {{ provider === 'github' ? 'GitHub' : '邮箱' }}
                    </span>
                  </div>
                </div>
              </th>

              <td class="col-title" data-label="共建头衔">
                <span class="scs-tag" :class="toneClass(rowMeta(entry).tagTone)">
                  {{ rowMeta(entry).titleTag }}
                </span>
              </td>

              <td class="col-count is-num scs-tabular" data-label="过审贡献数">
                {{ entry.approvedCount }} 次
              </td>

              <td class="col-entry" data-label="代表贡献词条">
                <a
                  v-if="rowMeta(entry).featuredEntryTitle && rowMeta(entry).featuredEntryHref"
                  class="scs-lb-entry-link"
                  :href="rowMeta(entry).featuredEntryHref!"
                >
                  {{ rowMeta(entry).featuredEntryTitle }}
                </a>
                <a
                  v-else
                  class="scs-lb-entry-link is-fallback"
                  :href="withBase('/contributors/?u=' + encodeURIComponent(entry.user.handle))"
                >
                  查看贡献主页 →
                </a>
              </td>

              <td class="col-points is-num scs-tabular" data-label="累计贡献值">
                <strong
                  class="scs-lb-points"
                  :class="{ 'is-me': session.user.value?.handle === entry.user.handle }"
                >
                  {{ entry.points }}
                </strong>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="nextCursor" class="scs-lb-more">
        <AsyncButton kind="secondary" :pending="loadingMore" @click="fetchLeaderboard(true)">
          加载更多共建者
        </AsyncButton>
      </div>

      <footer class="scs-lb-footer">
        <span class="scs-lb-footer__note">
          历史 GitHub Commit 贡献将在绑定账号后自动合并计入历史总榜
        </span>
        <a :href="withBase('/contribute/')" class="scs-lb-footer__cta">去补充知识库 →</a>
      </footer>
    </section>

    <!-- Native Modal Dialog: Quick 6-Digit QQ Robot Bind Code -->
    <dialog
      ref="bindDialogEl"
      class="scs-dialog scs-lb-bind-dialog"
      v-bind="{ closedby: 'any' } as Record<string, unknown>"
      :aria-labelledby="bindDialogTitleId"
      @close="handleBindDialogClose"
      @click="handleBindDialogBackdropClick"
    >
      <div class="scs-dialog__inner">
        <div class="scs-dialog__head">
          <h1 :id="bindDialogTitleId" class="scs-dialog__title">绑定 QQ 群机器人</h1>
          <button
            type="button"
            class="scs-dialog__close"
            aria-label="关闭绑定码弹窗"
            @click="closeBindDialog"
          >
            ×
          </button>
        </div>

        <p class="scs-dialog__desc">
          请在学院共建 QQ 群中发送下方指令（或私聊群机器人），即可完成知识库账号关联。
        </p>

        <div v-if="bindLoading && !bindResult" class="scs-lb-bind-box" role="status">
          <span>正在生成 6 位绑定码…</span>
        </div>

        <div v-else-if="bindResult" class="scs-lb-bind-box">
          <span class="scs-lb-bind-box__label">6 位一次性绑定指令</span>
          <code class="scs-lb-bind-box__cmd scs-mono">{{ bindResult.command }}</code>
          <span class="scs-lb-bind-box__exp scs-tabular">
            {{ formatExpiryTime(bindResult.expiresAt) }}
          </span>
        </div>

        <p v-if="bindError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ bindError }}</span>
        </p>

        <p v-if="copyAnnouncement" role="status" class="scs-lb-copy-status">
          {{ copyAnnouncement }}
        </p>

        <div class="scs-lb-bind-actions">
          <button
            v-if="bindResult"
            type="button"
            class="scs-btn scs-btn--primary"
            autofocus
            @click="copyBindCommand"
          >
            复制绑定指令
          </button>
          <AsyncButton
            type="button"
            kind="secondary"
            :pending="bindLoading"
            :cooldown="bindCooldown"
            @click="generateBindCode"
          >
            {{ bindResult ? '重新生成' : '获取 6 位绑定码' }}
          </AsyncButton>
        </div>

        <div class="scs-lb-bind-foot">
          <a :href="withBase('/account/qq')" class="scs-lb-bind-manage">
            前往账号设置管理已绑定的 QQ →
          </a>
        </div>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.scs-lb {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

/* Top Dual White Cards: Strictly Flush Top & Bottom Boundaries */
.scs-lb__hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  gap: 20px;
  align-items: stretch;
}

.scs-lb-header-card,
.scs-lb-my-card {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
}

.scs-lb-header-card__top {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-lb-header-card__title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-lb__title {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: clamp(22px, 2.1vw, 28px) !important;
  font-weight: 650 !important;
  line-height: 1.28 !important;
  letter-spacing: -0.02em;
}

.scs-lb__sem-select {
  height: 30px;
  padding: 2px 8px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.scs-lb__sem-select:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: 1px;
}

.scs-lb__subtitle {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.55 !important;
}

/* Segmented Track: 10px Outer Track -> 6px Inner Active Tab */
.scs-lb__tabs {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  width: 100%;
  padding: 3px;
  border-radius: var(--scs-radius-track);
}

.scs-lb__tab {
  width: 100%;
  min-height: 36px;
  border-radius: var(--scs-radius-track-item);
}

/* Right Card: My Contributor Card */
.scs-lb-my-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.scs-lb-my-card__name {
  color: var(--scs-text-primary);
  font-size: 18px;
  font-weight: 650;
  line-height: 1.3;
}

.scs-lb-my-card__body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px 16px;
}

.scs-lb-my-card__body.is-guest {
  align-items: center;
}

.scs-lb-my-card__guest-text {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.55 !important;
}

.scs-lb-my-card__stats {
  display: flex;
  align-items: center;
  gap: 14px;
}

.scs-lb-my-card__avatar {
  width: 44px;
  height: 44px;
  font-size: 17px;
}

.scs-lb-my-card__metrics {
  display: flex;
  align-items: center;
  gap: 14px;
}

.scs-lb-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.scs-lb-metric__label {
  color: var(--scs-text-subtle);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
}

.scs-lb-metric__value {
  color: var(--scs-text-primary);
  font-size: 24px;
  font-weight: 700;
  line-height: 1.15;
}

.scs-lb-metric__value.is-brand {
  color: var(--scs-brand);
}

.scs-lb-metric__dot {
  color: var(--scs-line-strong);
  font-size: 18px;
  user-select: none;
}

.scs-lb-my-card__cta {
  padding-inline: 16px;
  white-space: nowrap;
}

.scs-lb-my-card__hint {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 !important;
  padding-top: 12px;
  border-top: 1px solid var(--scs-line);
  color: var(--scs-text-secondary) !important;
  font-size: 12.5px !important;
  line-height: 1.45 !important;
}

.scs-lb-my-card__hint-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 9999px;
  background: var(--scs-text-subtle);
  color: var(--scs-bg-page);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

/* Main Leaderboard Table Card (12px radius, 1px #E3E3E8 border) */
.scs-lb-board {
  overflow: hidden;
}

.scs-lb-table-wrap {
  container-type: inline-size;
  overflow-x: auto;
  max-width: 100%;
}

.scs-lb-table-wrap:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: -2px;
}

.scs-lb-table {
  width: 100%;
  margin: 0 !important;
  border-collapse: collapse;
  border-spacing: 0;
  display: table !important;
}

.scs-lb-table thead th {
  padding: 13px 20px;
  background: var(--scs-bg-soft);
  border: 0 !important;
  border-bottom: 1px solid var(--scs-line) !important;
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.4;
  text-align: left;
  white-space: nowrap;
}

.scs-lb-table thead th.is-num,
.scs-lb-table tbody td.is-num {
  text-align: right;
}

.scs-lb-table .col-rank {
  width: 76px;
}

.scs-lb-table .col-user {
  width: 296px;
}

.scs-lb-table .col-title {
  width: 148px;
}

.scs-lb-table .col-count {
  width: 116px;
}

.scs-lb-table .col-points {
  width: 124px;
}

.scs-lb-table tbody tr {
  background: transparent !important;
  border-bottom: 1px solid var(--scs-line);
  transition: background-color 120ms ease;
}

.scs-lb-table tbody tr:last-child {
  border-bottom: 0;
}

.scs-lb-table tbody tr:hover {
  background: var(--scs-bg-alt) !important;
}

/* Current Signed-In User Highlight Row (#F4F8FF light / high-contrast slate-blue dark + Left 3px Klein Blue Indicator Bar) */
.scs-lb-table tbody tr.is-me {
  background: color-mix(in srgb, var(--scs-brand-soft) 72%, var(--scs-bg-page)) !important;
}

.scs-lb-table tbody tr.is-me td:first-child {
  box-shadow: inset 3px 0 0 var(--scs-brand);
}

.scs-lb-table tbody td,
.scs-lb-table tbody th {
  padding: 13px 20px;
  border: 0 !important;
  background: transparent !important;
  color: var(--scs-text-primary);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.5;
  vertical-align: middle;
  text-align: left;
}

.scs-lb-rank {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--scs-text-primary);
}

.scs-lb-rank.is-top1 {
  color: var(--scs-brand);
  font-weight: 700;
}

.scs-lb-user-cell {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.scs-lb-user-avatar {
  width: 36px;
  height: 36px;
  font-size: 14px;
}

.scs-lb-user-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.scs-lb-user-name {
  color: var(--scs-text-primary) !important;
  font-size: 14.5px;
  font-weight: 600;
  text-decoration: none !important;
}

.scs-lb-user-name:hover {
  color: var(--scs-brand) !important;
  text-decoration: underline !important;
}

.scs-lb-badge-me {
  padding: 1px 6px;
  font-size: 11.5px;
  font-weight: 600;
}

.scs-lb-badge-provider {
  padding: 1px 6px;
  font-size: 11.5px;
  color: var(--scs-text-subtle);
}

.scs-lb-entry-link {
  color: var(--scs-brand) !important;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none !important;
  overflow-wrap: anywhere;
}

.scs-lb-entry-link:hover {
  text-decoration: underline !important;
}

.scs-lb-entry-link.is-fallback {
  color: var(--scs-text-secondary) !important;
  font-size: 13px;
}

.scs-lb-entry-link.is-fallback:hover {
  color: var(--scs-brand) !important;
}

.scs-lb-points {
  font-size: 15px;
  font-weight: 700;
  color: var(--scs-text-primary);
}

.scs-lb-points.is-me {
  color: var(--scs-brand);
}

.scs-lb-more {
  display: flex;
  justify-content: center;
  padding: 14px 20px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-page);
}

.scs-lb-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 14px 20px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
  font-size: 13px;
  line-height: 1.5;
}

.scs-lb-footer__note {
  color: var(--scs-text-subtle);
}

.scs-lb-footer__cta {
  color: var(--scs-brand) !important;
  font-weight: 600;
  text-decoration: none !important;
  white-space: nowrap;
}

.scs-lb-footer__cta:hover {
  text-decoration: underline !important;
}

/* Quick 6-Digit Bind Code Modal */
.scs-lb-bind-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 16px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  text-align: center;
}

.scs-lb-bind-box__label {
  color: var(--scs-info-text);
  font-size: 12.5px;
  font-weight: 550;
}

.scs-lb-bind-box__cmd {
  color: var(--scs-brand);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.04em;
  background: transparent !important;
  padding: 2px 0 !important;
}

.scs-lb-bind-box__exp {
  color: var(--scs-text-secondary);
  font-size: 12px;
}

.scs-lb-copy-status {
  margin: 0 !important;
  color: var(--scs-success-text) !important;
  font-size: 13px !important;
  font-weight: 500;
}

.scs-lb-bind-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
}

.scs-lb-bind-foot {
  padding-top: 12px;
  border-top: 1px solid var(--scs-line);
  text-align: center;
}

.scs-lb-bind-manage {
  color: var(--scs-brand) !important;
  font-size: 13px;
  font-weight: 500;
  text-decoration: none !important;
}

.scs-lb-bind-manage:hover {
  text-decoration: underline !important;
}

/* Responsive Breakpoints: Dual Hero Cards Stack < 860px; Table Stacks into Cards < 760px */
@media (max-width: 860px) {
  .scs-lb__hero-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (max-width: 700px) {
  .scs-lb-table,
  .scs-lb-table tbody,
  .scs-lb-table tr,
  .scs-lb-table td,
  .scs-lb-table th {
    display: block !important;
    width: 100% !important;
    box-sizing: border-box;
  }

  .scs-lb-table thead {
    display: none !important;
  }

  .scs-lb-table tbody tr {
    padding: 14px 16px;
    border-bottom: 1px solid var(--scs-line);
    display: grid !important;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .scs-lb-table tbody tr.is-me {
    box-shadow: inset 3px 0 0 var(--scs-brand);
  }

  .scs-lb-table tbody tr.is-me td:first-child {
    box-shadow: none;
  }

  .scs-lb-table tbody td,
  .scs-lb-table tbody th {
    padding: 0 !important;
    display: flex !important;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    text-align: right !important;
  }

  .scs-lb-table tbody th.col-user {
    order: -1;
    padding-bottom: 8px !important;
    border-bottom: 1px dashed var(--scs-line) !important;
    text-align: left !important;
  }

  .scs-lb-table tbody th.col-user::before {
    display: none;
  }

  .scs-lb-table tbody td::before {
    content: attr(data-label);
    color: var(--scs-text-subtle);
    font-size: 12.5px;
    font-weight: 500;
    flex: none;
    text-align: left;
  }

  .scs-lb-entry-link {
    text-align: right;
  }
}

@media (max-width: 760px) {
  .scs-lb-header-card,
  .scs-lb-my-card {
    padding: 18px 16px;
  }

  .scs-lb-my-card__cta {
    width: 100%;
    white-space: normal;
    text-align: center;
  }

  .scs-lb-table,
  .scs-lb-table tbody,
  .scs-lb-table tr,
  .scs-lb-table td,
  .scs-lb-table th {
    display: block !important;
    width: 100% !important;
    box-sizing: border-box;
  }

  .scs-lb-table thead {
    display: none !important;
  }

  .scs-lb-table tbody tr {
    padding: 14px 16px;
    border-bottom: 1px solid var(--scs-line);
    display: grid !important;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .scs-lb-table tbody tr.is-me {
    box-shadow: inset 3px 0 0 var(--scs-brand);
  }

  .scs-lb-table tbody tr.is-me td:first-child {
    box-shadow: none;
  }

  .scs-lb-table tbody td,
  .scs-lb-table tbody th {
    padding: 0 !important;
    display: flex !important;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    text-align: right !important;
  }

  .scs-lb-table tbody th.col-user {
    order: -1;
    padding-bottom: 8px !important;
    border-bottom: 1px dashed var(--scs-line) !important;
    text-align: left !important;
  }

  .scs-lb-table tbody th.col-user::before {
    display: none;
  }

  .scs-lb-table tbody td::before {
    content: attr(data-label);
    color: var(--scs-text-subtle);
    font-size: 12.5px;
    font-weight: 500;
    flex: none;
    text-align: left;
  }

  .scs-lb-entry-link {
    text-align: right;
  }

  .scs-lb-footer {
    padding: 14px 16px;
  }

  .scs-lb-bind-actions {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
