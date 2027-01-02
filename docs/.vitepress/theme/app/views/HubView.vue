<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import {
  submissionsResponseSchema,
  type SubmissionListItem,
} from '@scswiki/shared/contracts/submission-endpoints';
import { pointTiers } from '@scswiki/shared/points';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import ReaderIcon from '../../components/ReaderIcon.vue';
import { useSession } from '../composables/useSession';
import { DRAFT_STORAGE_PREFIX, readLocalDraft } from '../composables/useSubmissionDraft';
import McpSetupPanel from '../ui/McpSetupPanel.vue';
import StateBlock from '../ui/StateBlock.vue';

type HubTypeCard = {
  type: SubmissionType;
  title: string;
  reward: string;
  path: string;
  cta: string;
  icon: 'upload' | 'clock' | 'edit' | 'book' | 'check';
  scene: string;
};

type LocalDraftItem = {
  storageKey: string;
  type: SubmissionType;
  contextKey: string;
  savedAt: number;
  submissionId: string | null;
  href: string;
  label: string;
};

const session = useSession();
const isReviewOnly = computed(() => session.isReviewOnly.value);

const typeCards: ReadonlyArray<HubTypeCard> = [
  {
    type: 'course_material',
    title: '补充课程资料',
    reward: `+${pointTiers.course_material.min} ~ +${pointTiers.course_material.max} 贡献值`,
    path: '/contribute/material',
    cta: '去上传资料',
    icon: 'upload',
    scene: '上传原创复习笔记、实验指导报告或已获授权的历年试题，支持 PDF / ZIP / Office 直传云端。',
  },
  {
    type: 'event_entry',
    title: '竞赛与活动',
    reward: `+${pointTiers.event_entry.min} ~ +${pointTiers.event_entry.max} 贡献值`,
    path: '/contribute/event',
    cta: '去提交活动',
    icon: 'clock',
    scene: '推荐面向本科生的学科竞赛、开源编程夏令营或社区共建活动，完善报名时间与准备路线。',
  },
  {
    type: 'page_revision',
    title: '修订现有词条',
    reward: `+${pointTiers.page_revision.min} ~ +${pointTiers.page_revision.max} 贡献值`,
    path: '/contribute/revise',
    cta: '去改进页面',
    icon: 'edit',
    scene: '基于站内任意页面的最新 Markdown 源码直接修改完善章节内容，支持实时对比审阅。',
  },
  {
    type: 'faq_guide',
    title: '新建导学 / FAQ',
    reward: `+${pointTiers.faq_guide.min} ~ +${pointTiers.major_guide.max} 贡献值`,
    path: '/contribute/faq',
    cta: '去撰写问答或指南',
    icon: 'book',
    scene: '补充一条常见问答（+15~+30），或撰写一篇结构完整的专业学习与校园专题指南（最高 +100）。',
  },
  {
    type: 'quick_fix',
    title: '快速纠错',
    reward: `+${pointTiers.quick_fix.min} ~ +${pointTiers.quick_fix.max} 贡献值`,
    path: '/contribute/fix',
    cta: '去快速纠错',
    icon: 'check',
    scene: '无需通篇编辑 Markdown，直接划选页面中的错别字、过期时间、失效链接或事实错误提交勘误。',
  },
];

const formRouteByType: Record<SubmissionType, string> = {
  course_material: '/contribute/material',
  event_entry: '/contribute/event',
  page_revision: '/contribute/revise',
  faq_guide: '/contribute/faq',
  quick_fix: '/contribute/fix',
};

const typeLabelMap: Record<SubmissionType, string> = {
  course_material: '课程资料',
  event_entry: '竞赛与活动',
  page_revision: '词条修订',
  faq_guide: '导学 / FAQ',
  quick_fix: '快速纠错',
};

const statusLabelMap: Record<SubmissionListItem['status'], string> = {
  draft: '草稿',
  submitted: '待审核',
  in_review: '审核中',
  changes_requested: '待修改',
  approved: '已通过',
  rejected: '未通过',
  withdrawn: '已撤回',
};

const recentSubmissions = ref<SubmissionListItem[]>([]);
const openChangesSubmissions = ref<SubmissionListItem[]>([]);
const localDrafts = ref<LocalDraftItem[]>([]);
const loadingSubmissions = ref(false);
const loadError = ref<string | null>(null);

function formatShortTicketCode(id: string): string {
  const suffix =
    id
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(-6) || '000000';
  return `#SUB-${suffix}`;
}

const HUB_LOGIN_CMD = 'npx -y scswiki login';
const hubLoginCopied = ref(false);
const hubCopyNotice = ref('');
let hubCopyTimer: ReturnType<typeof setTimeout> | null = null;

function clearHubCopyTimer(): void {
  if (hubCopyTimer) {
    clearTimeout(hubCopyTimer);
    hubCopyTimer = null;
  }
}

async function copyHubLoginCommand(): Promise<void> {
  clearHubCopyTimer();
  let ok = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(HUB_LOGIN_CMD);
      ok = true;
    } else if (typeof document !== 'undefined') {
      const prev = document.activeElement as HTMLElement | null;
      const helper = document.createElement('textarea');
      helper.value = HUB_LOGIN_CMD;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '0';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      ok = document.execCommand('copy');
      document.body.removeChild(helper);
      prev?.focus?.({ preventScroll: true });
    }
  } catch {
    ok = false;
  }
  hubLoginCopied.value = ok;
  hubCopyNotice.value = ok ? '已复制登录命令' : '复制失败，请手动选中复制';
  hubCopyTimer = setTimeout(() => {
    hubLoginCopied.value = false;
    hubCopyNotice.value = '';
  }, 2_200);
}

onBeforeUnmount(() => {
  clearHubCopyTimer();
});

function scanLocalDrafts(): void {
  if (typeof window === 'undefined') return;
  const found: LocalDraftItem[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(DRAFT_STORAGE_PREFIX)) continue;

      const rest = key.slice(DRAFT_STORAGE_PREFIX.length);
      const colonIdx = rest.indexOf(':');
      if (colonIdx <= 0) continue;

      const rawType = rest.slice(0, colonIdx) as SubmissionType;
      const contextKey = rest.slice(colonIdx + 1);
      if (!Object.hasOwn(formRouteByType, rawType)) continue;

      const record = readLocalDraft<Record<string, unknown>>(key);
      if (!record) continue;

      const baseRoute = formRouteByType[rawType];
      let query = '';
      if (record.submissionId) {
        query = `?draft=${encodeURIComponent(record.submissionId)}`;
      } else if (rawType === 'course_material' && contextKey && contextKey !== 'new') {
        query = `?course=${encodeURIComponent(contextKey)}`;
      } else if (
        (rawType === 'page_revision' || rawType === 'quick_fix') &&
        contextKey &&
        contextKey !== 'new'
      ) {
        query = `?path=${encodeURIComponent(contextKey)}`;
      }

      const rawTitle =
        typeof record.payload.title === 'string' && record.payload.title.trim()
          ? record.payload.title.trim()
          : typeof record.payload.summary === 'string' && record.payload.summary.trim()
            ? record.payload.summary.trim()
            : typeof record.payload.question === 'string' && record.payload.question.trim()
              ? record.payload.question.trim()
              : contextKey !== 'new'
                ? `${typeLabelMap[rawType]}（${contextKey}）`
                : `未命名${typeLabelMap[rawType]}草稿`;

      found.push({
        storageKey: key,
        type: rawType,
        contextKey,
        savedAt: record.savedAt,
        submissionId: record.submissionId,
        href: withSiteBase(`${baseRoute}${query}`),
        label: rawTitle,
      });
    }
  } catch {
    // Ignore restricted storage environments.
  }

  found.sort((a, b) => b.savedAt - a.savedAt);
  localDrafts.value = found.slice(0, 5);
}

async function fetchMyRecentSubmissions(): Promise<void> {
  if (!apiAvailable || session.status.value !== 'authenticated' || isReviewOnly.value) {
    recentSubmissions.value = [];
    openChangesSubmissions.value = [];
    return;
  }

  loadingSubmissions.value = true;
  loadError.value = null;
  try {
    const [res, changesRes] = await Promise.all([
      useApi().request(ROUTES.submissions, {
        method: 'GET',
        query: { limit: 5 },
        schema: submissionsResponseSchema,
      }),
      useApi()
        .request(ROUTES.submissions, {
          method: 'GET',
          query: { status: 'changes_requested', limit: 5 },
          schema: submissionsResponseSchema,
        })
        .catch(() => null),
    ]);
    recentSubmissions.value = res.items;
    const fromChanges =
      changesRes?.items.filter((item) => item.status === 'changes_requested') ?? [];
    const fromRecent = res.items.filter((item) => item.status === 'changes_requested');
    const mergedMap = new Map<string, SubmissionListItem>();
    for (const item of [...fromChanges, ...fromRecent]) {
      mergedMap.set(item.id, item);
    }
    openChangesSubmissions.value = [...mergedMap.values()];
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : '暂时无法加载最近投稿记录。';
  } finally {
    loadingSubmissions.value = false;
  }
}

const unsyncedLocalDrafts = computed(() => {
  const remoteIds = new Set(recentSubmissions.value.map((item) => item.id));
  return localDrafts.value.filter(
    (draft) => !draft.submissionId || !remoteIds.has(draft.submissionId),
  );
});

function submissionHref(item: SubmissionListItem): string {
  if (item.status === 'draft' || item.status === 'changes_requested') {
    return withSiteBase(`${formRouteByType[item.type]}?draft=${encodeURIComponent(item.id)}`);
  }
  return withSiteBase(`/account/contribution?id=${encodeURIComponent(item.id)}`);
}

function statusTagClass(status: SubmissionListItem['status']): string {
  if (status === 'approved') return 'scs-tag--success';
  if (status === 'rejected') return 'scs-tag--danger';
  if (status === 'changes_requested' || status === 'submitted' || status === 'in_review') {
    return 'scs-tag--warning';
  }
  return 'scs-tag--brand';
}

function formatShortTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
  });
}

onMounted(async () => {
  scanLocalDrafts();
  if (apiAvailable) {
    await session.ensure();
    if (session.status.value === 'authenticated') {
      await fetchMyRecentSubmissions();
    }
  }
});

watch(
  () => session.status.value,
  (nextStatus) => {
    scanLocalDrafts();
    if (nextStatus === 'authenticated') {
      void fetchMyRecentSubmissions();
    } else {
      recentSubmissions.value = [];
      openChangesSubmissions.value = [];
    }
  },
);
</script>

<template>
  <div class="scs-hub">
    <section
      v-if="isReviewOnly"
      class="scs-card scs-review-only-banner"
      role="status"
      aria-label="专职审核账号提示"
    >
      <div class="scs-review-only-banner__main">
        <div class="scs-review-only-banner__tags">
          <span class="scs-tag scs-tag--brand">专职审核 · 不参与贡献</span>
          <span class="scs-tag">全局超管工作区</span>
        </div>
        <p class="scs-review-only-banner__title">
          当前为专职全局超级管理员账号（仅用于内容与认领审核，不参与投稿或积分排行）
        </p>
        <p class="scs-review-only-banner__desc">
          为落实治理与贡献职责分离并避免自审冲突，当前账号已关闭网页草稿创建、附件上传、历史提交认领与
          CLI / MCP 投稿令牌签发权限。
        </p>
      </div>

      <div class="scs-review-only-banner__actions">
        <a :href="withSiteBase('/review/')" class="scs-btn scs-btn--primary">
          <span>前往内容审核台</span>
          <span aria-hidden="true">→</span>
        </a>
      </div>
    </section>

    <section
      v-if="!isReviewOnly && openChangesSubmissions.length > 0"
      class="scs-card scs-hub-changes-callout"
      aria-labelledby="scs-hub-changes-heading"
    >
      <div class="scs-hub-changes-callout__copy">
        <div class="scs-hub-changes-callout__tags">
          <span class="scs-tag scs-tag--warning">待补充修改 · 原单重交</span>
          <span class="scs-tabular scs-hub-changes-callout__count">
            共 {{ openChangesSubmissions.length }} 份退回工单
          </span>
        </div>
        <h2 id="scs-hub-changes-heading" class="scs-hub-changes-callout__title">
          你有投稿收到了审核修改意见，请直接在原工单上修改重交
        </h2>
        <p class="scs-hub-changes-callout__desc">
          无需点击下方卡片新建重复投稿；点击下方链接直接打开原工单，按意见修改提交后将自动升级版本并重新进入审核。
        </p>
      </div>

      <ul class="scs-hub-changes-callout__list" role="list">
        <li
          v-for="item in openChangesSubmissions"
          :key="item.id"
          class="scs-hub-changes-callout__item"
        >
          <div class="scs-hub-changes-callout__meta">
            <span class="scs-mono scs-hub-changes-callout__code">
              {{ formatShortTicketCode(item.id) }}
            </span>
            <span class="scs-tag">{{ typeLabelMap[item.type] }}</span>
            <strong class="scs-hub-changes-callout__item-title">{{ item.title }}</strong>
          </div>
          <a
            :href="submissionHref(item)"
            class="scs-btn scs-btn--primary scs-hub-changes-callout__cta"
          >
            <span>按意见修改《{{ item.title }}》</span>
            <span aria-hidden="true">→</span>
          </a>
        </li>
      </ul>
    </section>

    <section class="scs-hub__cards" aria-label="五类预设共建入口">
      <article
        v-for="card in typeCards"
        :key="card.type"
        class="scs-card scs-hub-card"
        :class="{ 'is-disabled': isReviewOnly }"
      >
        <div class="scs-hub-card__top">
          <div class="scs-hub-card__head">
            <span class="scs-hub-card__icon" aria-hidden="true">
              <ReaderIcon :name="card.icon" />
            </span>
            <span class="scs-tag scs-tag--brand scs-tabular">{{ card.reward }}</span>
          </div>
          <h2 class="scs-hub-card__title">{{ card.title }}</h2>
          <p class="scs-hub-card__desc">{{ card.scene }}</p>
        </div>

        <div class="scs-hub-card__footer">
          <button
            v-if="isReviewOnly"
            type="button"
            class="scs-btn scs-btn--secondary scs-hub-card__cta"
            disabled
          >
            <span>专职审核账号不可投稿</span>
          </button>
          <a
            v-else
            :href="withSiteBase(card.path)"
            class="scs-btn scs-btn--secondary scs-hub-card__cta"
          >
            <span>{{ card.cta }}</span>
            <span aria-hidden="true">→</span>
          </a>
        </div>
      </article>
    </section>

    <section
      v-if="!isReviewOnly"
      id="cli-mcp"
      class="scs-card scs-hub-cli"
      aria-labelledby="scs-hub-cli-heading"
    >
      <div class="scs-hub-cli__top">
        <div class="scs-hub-cli__copy">
          <h2 id="scs-hub-cli-heading" class="scs-hub-cli__title">用命令行或 AI 助手投稿</h2>
          <p class="scs-hub-cli__desc">
            在 Claude Code、Cursor、Codex
            等工具里搜索词条、修改页面、上传资料。提交前由你确认，之后仍由人工审核。
          </p>
        </div>

        <div class="scs-hub-cli__cmd-wrap">
          <code class="scs-hub-cli__cmd scs-mono">{{ HUB_LOGIN_CMD }}</code>
          <button
            type="button"
            class="scs-btn scs-btn--secondary scs-hub-cli__copy-btn"
            @click="copyHubLoginCommand"
          >
            {{ hubLoginCopied ? '已复制' : '复制' }}
          </button>
          <span class="scs-visually-hidden" role="status">{{ hubCopyNotice }}</span>
        </div>
      </div>

      <details class="scs-hub-cli__details">
        <summary class="scs-hub-cli__summary">配置 AI 工具</summary>
        <div class="scs-hub-cli__panel">
          <McpSetupPanel />
        </div>
      </details>
    </section>

    <section class="scs-hub__summary" aria-label="我的共建状态与反馈渠道">
      <template v-if="!apiAvailable">
        <StateBlock
          state="disabled"
          title="在线投稿服务尚未开启"
          text="当前站点处于静态阅读环境，你仍可通过 GitHub Issues 表单、QQ 交流群或 Pull Request 参与知识库共建。"
        >
          <template #actions>
            <a :href="withSiteBase('/faq/content-correction')" class="scs-btn scs-btn--primary">
              查看反馈与纠错说明
            </a>
            <a
              href="https://github.com/CWNU-Open-Source-Community/SCSWiki/issues/new/choose"
              target="_blank"
              rel="noopener noreferrer"
              class="scs-btn scs-btn--secondary"
            >
              前往 GitHub 提交反馈
            </a>
            <a
              href="https://qm.qq.com/q/GKen4KYYaC"
              target="_blank"
              rel="noopener noreferrer"
              class="scs-btn scs-btn--secondary"
            >
              加入 QQ 交流群反馈
            </a>
          </template>
        </StateBlock>
      </template>

      <template
        v-else-if="session.status.value === 'loading' || session.status.value === 'unknown'"
      >
        <StateBlock state="loading" title="正在载入你的共建概览…" />
      </template>

      <template v-else-if="session.status.value === 'authenticated' && session.user.value">
        <div v-if="isReviewOnly" class="scs-card scs-my-summary">
          <div class="scs-my-summary__header">
            <div class="scs-my-summary__identity">
              <span class="scs-avatar" aria-hidden="true">
                <img
                  v-if="session.user.value.avatarUrl"
                  :src="session.user.value.avatarUrl"
                  alt=""
                />
                <span v-else>管</span>
              </span>
              <div>
                <div class="scs-my-summary__name-row">
                  <strong class="scs-my-summary__name">{{ session.user.value.displayName }}</strong>
                  <span class="scs-tag scs-tag--brand">专职审核 · 不参与贡献</span>
                </div>
                <p class="scs-my-summary__handle scs-mono">@{{ session.user.value.handle }}</p>
              </div>
            </div>

            <div class="scs-my-summary__links">
              <a :href="withSiteBase('/account/')" class="scs-btn scs-btn--secondary">
                我的账号与安全设置
              </a>
              <a :href="withSiteBase('/review/?tab=claims')" class="scs-btn scs-btn--secondary">
                历史认领审核
              </a>
              <a :href="withSiteBase('/review/')" class="scs-btn scs-btn--primary">
                前往内容审核台 →
              </a>
            </div>
          </div>
        </div>

        <div v-else class="scs-card scs-my-summary">
          <div class="scs-my-summary__header">
            <div class="scs-my-summary__identity">
              <span class="scs-avatar" aria-hidden="true">
                <img
                  v-if="session.user.value.avatarUrl"
                  :src="session.user.value.avatarUrl"
                  alt=""
                />
                <span v-else>{{ session.user.value.displayName.slice(0, 1) }}</span>
              </span>
              <div>
                <div class="scs-my-summary__name-row">
                  <strong class="scs-my-summary__name">{{ session.user.value.displayName }}</strong>
                  <span class="scs-tag scs-tag--brand scs-tabular">
                    {{ session.user.value.totalPoints }} 贡献值
                  </span>
                </div>
                <p class="scs-my-summary__handle scs-mono">@{{ session.user.value.handle }}</p>
              </div>
            </div>

            <div class="scs-my-summary__links">
              <a :href="withSiteBase('/account/contributions')" class="scs-btn scs-btn--secondary">
                我的全部贡献
              </a>
              <a :href="withSiteBase('/leaderboard/')" class="scs-btn scs-btn--secondary">
                贡献值排行榜
              </a>
              <a :href="withSiteBase('/account/qq')" class="scs-btn scs-btn--secondary">
                QQ 机器人绑定
              </a>
              <a
                v-if="session.isReviewer.value"
                :href="withSiteBase('/review/')"
                class="scs-btn scs-btn--primary"
              >
                进入内容审核台
              </a>
            </div>
          </div>

          <div class="scs-my-summary__body">
            <h3 class="scs-my-summary__subhead">最近草稿与待处理投稿</h3>

            <p v-if="loadingSubmissions" class="scs-my-summary__muted" role="status">
              正在加载最近投稿记录…
            </p>
            <div v-else-if="loadError" class="scs-my-summary__error" role="alert">
              <span>{{ loadError }}</span>
              <button
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="fetchMyRecentSubmissions"
              >
                重试
              </button>
            </div>
            <ul
              v-else-if="recentSubmissions.length > 0 || unsyncedLocalDrafts.length > 0"
              class="scs-my-summary__list"
              role="list"
            >
              <li
                v-for="local in unsyncedLocalDrafts"
                :key="local.storageKey"
                class="scs-my-summary__row"
              >
                <div class="scs-my-summary__row-main">
                  <span class="scs-tag">本机草稿</span>
                  <span class="scs-tag scs-tag--indigo">{{ typeLabelMap[local.type] }}</span>
                  <a :href="local.href" class="scs-my-summary__item-link">{{ local.label }}</a>
                </div>
                <div class="scs-my-summary__row-meta">
                  <span class="scs-tabular">{{ formatShortTime(local.savedAt) }}</span>
                  <a :href="local.href" class="scs-my-summary__action">继续填写 →</a>
                </div>
              </li>

              <li v-for="item in recentSubmissions" :key="item.id" class="scs-my-summary__row">
                <div class="scs-my-summary__row-main">
                  <span class="scs-tag" :class="statusTagClass(item.status)">
                    {{ statusLabelMap[item.status] }}
                  </span>
                  <span class="scs-tag">{{ typeLabelMap[item.type] }}</span>
                  <a :href="submissionHref(item)" class="scs-my-summary__item-link">
                    {{ item.title }}
                  </a>
                </div>
                <div class="scs-my-summary__row-meta">
                  <span
                    v-if="item.awardedPoints !== null"
                    class="scs-tag scs-tag--success scs-tabular"
                  >
                    +{{ item.awardedPoints }}
                  </span>
                  <span class="scs-tabular">{{ formatShortTime(item.updatedAt) }}</span>
                  <a :href="submissionHref(item)" class="scs-my-summary__action">
                    {{
                      item.status === 'draft' || item.status === 'changes_requested'
                        ? '继续编辑 →'
                        : '查看进度 →'
                    }}
                  </a>
                </div>
              </li>
            </ul>
            <p v-else class="scs-my-summary__muted">
              还没有投稿记录。可以从上方任意一类表单或一处快速纠错开始参与共建。
            </p>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="scs-card scs-my-summary">
          <div class="scs-my-summary__anon">
            <div class="scs-my-summary__anon-copy">
              <h2 class="scs-my-summary__anon-title">登录即可累计贡献值并跟踪审核进度</h2>
              <p class="scs-my-summary__anon-desc">
                支持校园网直连邮箱 6 位验证码免密登录，以及 GitHub / Google
                账号一键合并；你也可以直接进入上方表单试填（内容自动暂存在本机），或使用免登录渠道反馈。
              </p>
            </div>
            <div class="scs-my-summary__links">
              <button
                type="button"
                class="scs-btn scs-btn--primary"
                @click="session.openAuthModal('/contribute/')"
              >
                登录 / 注册账号
              </button>
              <a :href="session.loginHref('/contribute/')" class="scs-btn scs-btn--secondary">
                独立登录页
              </a>
              <a
                href="https://github.com/CWNU-Open-Source-Community/SCSWiki/issues/new/choose"
                target="_blank"
                rel="noopener noreferrer"
                class="scs-btn scs-btn--secondary"
              >
                免登录 GitHub 反馈
              </a>
              <a
                href="https://qm.qq.com/q/GKen4KYYaC"
                target="_blank"
                rel="noopener noreferrer"
                class="scs-btn scs-btn--secondary"
              >
                QQ 交流群反馈
              </a>
            </div>
          </div>

          <div v-if="localDrafts.length > 0" class="scs-my-summary__body">
            <h3 class="scs-my-summary__subhead">本机暂存的未提交草稿</h3>
            <ul class="scs-my-summary__list" role="list">
              <li v-for="local in localDrafts" :key="local.storageKey" class="scs-my-summary__row">
                <div class="scs-my-summary__row-main">
                  <span class="scs-tag">本机草稿</span>
                  <span class="scs-tag scs-tag--indigo">{{ typeLabelMap[local.type] }}</span>
                  <a :href="local.href" class="scs-my-summary__item-link">{{ local.label }}</a>
                </div>
                <div class="scs-my-summary__row-meta">
                  <a :href="local.href" class="scs-my-summary__action">继续填写 →</a>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.scs-hub {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin-block: 18px 36px;
  min-width: 0;
}

.scs-hub__cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 16px;
  align-items: stretch;
}

.scs-hub-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  border-radius: var(--scs-radius-panel);
  transition:
    border-color 150ms ease,
    transform 150ms ease;
}

.scs-hub-card:hover {
  border-color: var(--scs-brand-border);
}

.scs-hub-card__top {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-hub-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scs-hub-card__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  border: 1px solid var(--scs-brand-border);
  color: var(--scs-brand);
}

.scs-hub-card__title {
  margin: 2px 0 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 17px !important;
  font-weight: 640 !important;
  line-height: 1.35 !important;
}

.scs-hub-card__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-hub-card__cta {
  width: 100%;
  justify-content: space-between;
}

.scs-hub-cli {
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-hub-cli__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px 20px;
}

.scs-hub-cli__copy {
  max-width: 64ch;
  min-width: 0;
}

.scs-hub-cli__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 17px !important;
  font-weight: 640 !important;
  line-height: 1.35 !important;
}

.scs-hub-cli__desc {
  margin: 6px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-hub-cli__cmd-wrap {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
}

.scs-hub-cli__cmd {
  padding: 8px 12px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  color: var(--scs-text-primary);
  font-size: 13px;
  line-height: 1.4;
  user-select: all;
  max-width: 100%;
  overflow-x: auto;
}

.scs-hub-cli__details {
  padding-top: 12px;
  border-top: 1px solid var(--scs-line);
}

.scs-hub-cli__summary {
  cursor: pointer;
  color: var(--scs-brand);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.5;
  user-select: none;
}

.scs-hub-cli__summary:hover {
  color: var(--scs-brand-hover);
}

.scs-hub-cli__panel {
  margin-top: 12px;
}

.scs-my-summary {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.scs-my-summary__header,
.scs-my-summary__anon {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px 20px;
}

.scs-my-summary__identity {
  display: flex;
  align-items: center;
  gap: 12px;
}

.scs-my-summary__name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-my-summary__name {
  font-size: 16px;
  font-weight: 640;
  color: var(--scs-text-primary);
}

.scs-my-summary__handle {
  margin: 2px 0 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12.5px !important;
}

.scs-my-summary__anon-copy {
  max-width: 62ch;
}

.scs-my-summary__anon-title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 17px !important;
  font-weight: 640 !important;
  line-height: 1.35 !important;
}

.scs-my-summary__anon-desc {
  margin: 6px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-my-summary__links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.scs-my-summary__body {
  padding-top: 16px;
  border-top: 1px solid var(--scs-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-my-summary__subhead {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 14.5px !important;
  font-weight: 620 !important;
}

.scs-my-summary__muted {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 13.5px !important;
}

.scs-my-summary__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 13.5px;
}

.scs-my-summary__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-my-summary__row {
  margin: 0 !important;
  padding: 10px 12px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.scs-my-summary__row-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.scs-my-summary__item-link {
  color: var(--scs-text-primary) !important;
  font-size: 13.5px;
  font-weight: 560;
  text-decoration: none !important;
  overflow-wrap: anywhere;
}

.scs-my-summary__item-link:hover {
  color: var(--scs-brand) !important;
  text-decoration: underline !important;
}

.scs-my-summary__row-meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--scs-text-subtle);
}

.scs-my-summary__action {
  color: var(--scs-brand) !important;
  font-weight: 560;
  text-decoration: none !important;
}

.scs-my-summary__action:hover {
  text-decoration: underline !important;
}

.scs-hub-card.is-disabled {
  background: var(--scs-bg-alt);
}

.scs-hub-card.is-disabled:hover {
  border-color: var(--scs-line);
}

.scs-review-only-banner {
  padding: 20px 24px;
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px 24px;
}

.scs-review-only-banner__main {
  flex: 1 1 460px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-only-banner__tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-review-only-banner__title {
  margin: 2px 0 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 16px !important;
  font-weight: 650 !important;
  line-height: 1.45 !important;
}

.scs-review-only-banner__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
}

.scs-review-only-banner__actions {
  flex: none;
  display: flex;
  align-items: center;
}

.scs-hub-changes-callout {
  padding: 20px 24px;
  border-color: var(--scs-warning-border);
  background: var(--scs-warning-bg);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-hub-changes-callout__copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-hub-changes-callout__tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-hub-changes-callout__count {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--scs-warning-text);
}

.scs-hub-changes-callout__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  font-size: 16.5px !important;
  font-weight: 650 !important;
  line-height: 1.4 !important;
  color: var(--scs-text-primary) !important;
}

.scs-hub-changes-callout__desc {
  margin: 0 !important;
  font-size: 13.5px !important;
  line-height: 1.6 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-hub-changes-callout__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-hub-changes-callout__item {
  margin: 0 !important;
  padding: 12px 14px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-page);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
}

.scs-hub-changes-callout__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.scs-hub-changes-callout__code {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--scs-warning-text);
}

.scs-hub-changes-callout__item-title {
  font-size: 14px;
  font-weight: 620;
  color: var(--scs-text-primary);
  overflow-wrap: anywhere;
}

.scs-hub-changes-callout__cta {
  max-width: 100%;
}

@media (max-width: 760px) {
  .scs-my-summary,
  .scs-hub-cli,
  .scs-review-only-banner,
  .scs-hub-changes-callout {
    padding: 18px 16px;
  }
}
</style>
