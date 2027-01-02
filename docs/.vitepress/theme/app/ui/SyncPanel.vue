<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from 'vue';
import {
  gitSyncDetailResponseSchema,
  gitSyncJobResponseSchema,
  gitSyncListResponseSchema,
  gitSyncResolveRequestSchema,
  gitSyncRunResponseSchema,
  type GitSyncConfigSummary,
  type GitSyncJob,
} from '@scswiki/shared/contracts/admin';
import { ROUTES } from '@scswiki/shared/routes';
import { withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import {
  validateCommunityMarkdownAsync,
  type ExplainedMarkdownIssue,
} from '../../api/markdown-check';
import { isExternalHttpHref } from '../../api/safe-links';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import DiffView from './DiffView.vue';
import {
  formatDateTime,
  formatTicketCode,
  GIT_SYNC_STATUS_LABELS,
  gitSyncStatusTagClass,
} from './ReviewShell.vue';
import StateBlock from './StateBlock.vue';

const session = useSession();
const uid = useId();
const statusSelectId = `scs-sync-status-${uid}`;
const resolveBodyId = `scs-sync-resolve-body-${uid}`;
const resolveQuoteId = `scs-sync-resolve-quote-${uid}`;
const resolveReplaceId = `scs-sync-resolve-replace-${uid}`;

type SyncStatusFilter = '' | GitSyncJob['status'];

const STATUS_FILTER_OPTIONS: Array<{ value: SyncStatusFilter; label: string }> = [
  { value: '', label: '全部任务' },
  { value: 'pending', label: '等待发布' },
  { value: 'syncing', label: '正在发布' },
  { value: 'pr_open', label: '发布检查中' },
  { value: 'synced', label: '已发布' },
  { value: 'failed_retryable', label: '自动重试中' },
  { value: 'failed_terminal', label: '发布失败 / 冲突' },
];

const statusFilter = ref<SyncStatusFilter>('');
const jobs = ref<GitSyncJob[]>([]);
const gitSyncConfig = ref<GitSyncConfigSummary | null>(null);
const loading = ref(false);
const loadError = ref('');

function formatIntervalLabel(seconds: number): string {
  if (seconds <= 0) return '实时触发';
  if (seconds < 60) return `约 ${seconds} 秒`;
  const mins = Math.round((seconds / 60) * 10) / 10;
  return `约 ${mins} 分钟（${seconds}s）`;
}

const runningBatch = ref(false);
const runCooldown = ref(0);
const retryingJobId = ref<string | null>(null);
const retryCooldowns = ref<Record<string, number>>({});

const statusNotice = ref('');
const actionError = ref('');

// Conflict Resolver State
const activeConflictJob = ref<GitSyncJob | null>(null);
const activeConflictData = ref<{
  currentBody: string;
  currentSha256: string;
  proposedBody: string;
} | null>(null);
const loadingConflictId = ref<string | null>(null);
const resolveMode = ref<'body' | 'quote'>('body');
const resolvedBody = ref('');
const resolvedQuote = ref('');
const resolvedReplacement = ref('');
const resolveIssues = ref<ExplainedMarkdownIssue[]>([]);
const resolving = ref(false);
const resolveError = ref('');
const resolveTextareaEl = ref<HTMLTextAreaElement | null>(null);

const isAdmin = computed(() => session.user.value?.role === 'admin');

async function loadJobs(): Promise<void> {
  loading.value = true;
  loadError.value = '';

  try {
    const res = await useApi().request(ROUTES.adminGitSync, {
      method: 'GET',
      query: {
        status: statusFilter.value || undefined,
      },
      schema: gitSyncListResponseSchema,
    });
    jobs.value = res.items;
    if (res.gitSync) {
      gitSyncConfig.value = res.gitSync;
    }
  } catch (err) {
    loadError.value =
      err instanceof ApiError ? err.message : '暂时无法载入 Git 同步队列，请稍后重试。';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadJobs();
});

function handleStatusFilterChange(next: SyncStatusFilter): void {
  if (statusFilter.value === next) return;
  statusFilter.value = next;
  void loadJobs();
}

function handleSelectStatusChange(event: Event): void {
  const next = (event.target as HTMLSelectElement).value as SyncStatusFilter;
  handleStatusFilterChange(next);
}

async function handleRunNextBatch(): Promise<void> {
  if (runningBatch.value || !isAdmin.value) return;
  runningBatch.value = true;
  actionError.value = '';
  statusNotice.value = '';

  try {
    await useApi().request(ROUTES.adminGitSyncRun, {
      method: 'POST',
      body: {},
      schema: gitSyncRunResponseSchema,
    });
    statusNotice.value = '已触发下一批次 Git 同步发布流程。';
    await loadJobs();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        runCooldown.value = err.retryAfterSeconds;
      }
      actionError.value = err.message;
    } else {
      actionError.value = '触发同步批次失败，请稍后重试。';
    }
  } finally {
    runningBatch.value = false;
  }
}

async function handleRetryJob(job: GitSyncJob): Promise<void> {
  if (retryingJobId.value) return;
  retryingJobId.value = job.id;
  actionError.value = '';
  statusNotice.value = '';

  try {
    const res = await useApi().request(ROUTES.adminGitSyncRetry(job.id), {
      method: 'POST',
      body: {},
      schema: gitSyncJobResponseSchema,
    });
    jobs.value = jobs.value.map((item) => (item.id === job.id ? res.job : item));
    statusNotice.value = `已将「${job.title}」重新加入等待发布队列。`;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        retryCooldowns.value = {
          ...retryCooldowns.value,
          [job.id]: err.retryAfterSeconds,
        };
      }
      actionError.value = err.message;
    } else {
      actionError.value = '重试同步任务失败，请稍后再试。';
    }
  } finally {
    retryingJobId.value = null;
  }
}

async function openConflictResolver(job: GitSyncJob): Promise<void> {
  if (loadingConflictId.value) return;
  loadingConflictId.value = job.id;
  actionError.value = '';
  resolveError.value = '';
  resolveIssues.value = [];

  try {
    const res = await useApi().request(ROUTES.adminGitSyncJob(job.id), {
      method: 'GET',
      schema: gitSyncDetailResponseSchema,
    });
    activeConflictJob.value = res.job;
    activeConflictData.value = res.conflict;
    resolveMode.value = 'body';
    resolvedBody.value = res.conflict?.proposedBody ?? '';
    resolvedQuote.value = '';
    resolvedReplacement.value = '';
    await nextTick();
    resolveTextareaEl.value?.focus();
  } catch (err) {
    actionError.value =
      err instanceof ApiError ? err.message : '无法加载该同步任务的冲突详情，请稍后重试。';
  } finally {
    loadingConflictId.value = null;
  }
}

function closeConflictResolver(): void {
  if (resolving.value) return;
  activeConflictJob.value = null;
  activeConflictData.value = null;
  resolveIssues.value = [];
  resolveError.value = '';
}

function applyConflictTemplate(source: 'proposed' | 'main' | 'merged'): void {
  if (!activeConflictData.value) return;
  if (source === 'proposed') {
    resolvedBody.value = activeConflictData.value.proposedBody;
  } else if (source === 'main') {
    resolvedBody.value = activeConflictData.value.currentBody;
  } else {
    resolvedBody.value = `${activeConflictData.value.currentBody.trimEnd()}\n\n${activeConflictData.value.proposedBody.trimStart()}`;
  }
  resolveIssues.value = [];
  resolveError.value = '';
}

async function submitConflictResolution(): Promise<void> {
  const job = activeConflictJob.value;
  if (!job || resolving.value) return;

  resolveError.value = '';
  resolveIssues.value = [];

  let payload: unknown;

  if (resolveMode.value === 'body') {
    if (!activeConflictData.value) {
      resolveError.value = '当前任务未返回主分支基准哈希，请尝试使用“重试同步”或刷新列表。';
      return;
    }
    const text = resolvedBody.value.trim();
    if (!text) {
      resolveError.value = '请填写合并后的完整 Markdown 正文。';
      await nextTick();
      resolveTextareaEl.value?.focus();
      return;
    }

    resolving.value = true;
    try {
      const issues = await validateCommunityMarkdownAsync(
        text,
        activeConflictData.value.currentBody,
      );
      if (issues.length > 0) {
        resolveIssues.value = issues;
        resolveError.value = `合并正文包含 ${issues.length} 处 Markdown 安全校验提示，请修正后再提交。`;
        resolving.value = false;
        return;
      }
    } catch {
      resolving.value = false;
      resolveError.value = 'Markdown 安全校验暂时不可用，请重试。';
      return;
    }

    payload = {
      resolvedBody: resolvedBody.value,
      againstSha256: activeConflictData.value.currentSha256,
    };
  } else {
    if (!resolvedQuote.value) {
      resolveError.value = '请填写需要替换的准确原文片段。';
      return;
    }
    resolving.value = true;
    payload = {
      resolvedQuote: resolvedQuote.value,
      resolvedReplacement: resolvedReplacement.value,
    };
  }

  const parsed = gitSyncResolveRequestSchema.safeParse(payload);
  if (!parsed.success) {
    resolving.value = false;
    resolveError.value = parsed.error.issues[0]?.message ?? '冲突解决内容未通过校验。';
    return;
  }

  try {
    const res = await useApi().request(ROUTES.adminGitSyncResolve(job.id), {
      method: 'POST',
      body: parsed.data,
      schema: gitSyncJobResponseSchema,
    });
    jobs.value = jobs.value.map((item) => (item.id === job.id ? res.job : item));
    statusNotice.value = `已解决「${job.title}」的合并冲突，任务状态已恢复为等待发布。`;
    activeConflictJob.value = null;
    activeConflictData.value = null;
  } catch (err) {
    resolveError.value =
      err instanceof ApiError ? err.message : '提交冲突解决方案失败，请稍后重试。';
  } finally {
    resolving.value = false;
  }
}

function canRetry(job: GitSyncJob): boolean {
  return (
    (job.status === 'failed_retryable' || job.status === 'failed_terminal') &&
    job.lastErrorCode !== 'taken_down'
  );
}
</script>

<template>
  <section class="scs-sync-panel" aria-labelledby="scs-sync-panel-heading">
    <div class="scs-sync-panel__head">
      <div class="scs-sync-panel__title-wrap">
        <h2 id="scs-sync-panel-heading" class="scs-sync-panel__title">
          Git 自动同步队列与冲突处理
        </h2>
        <p class="scs-sync-panel__desc">
          投稿过审后知识库检索秒级生效，后台 Worker 按批次自动创建签名提交与 PR 合入主分支。
        </p>
        <div v-if="gitSyncConfig" class="scs-sync-panel__runtime-badges">
          <span
            class="scs-tag"
            :class="gitSyncConfig.enabled ? 'scs-tag--success' : 'scs-tag--warning'"
          >
            {{ gitSyncConfig.enabled ? '自动同步已启用' : '自动同步未启用（仅生效站内检索）' }}
          </span>
          <span v-if="gitSyncConfig.enabled" class="scs-tag scs-tabular">
            批次间隔：{{ formatIntervalLabel(gitSyncConfig.minIntervalSeconds) }}
          </span>
          <span v-if="gitSyncConfig.enabled" class="scs-tag">
            {{ gitSyncConfig.autoMerge ? 'PR 检查通过自动合入' : 'PR 需手动合入' }}
          </span>
        </div>
      </div>

      <div class="scs-sync-panel__toolbar">
        <label :for="statusSelectId" class="scs-visually-hidden">按同步状态筛选</label>
        <select
          :id="statusSelectId"
          class="scs-select scs-sync-panel__status-select"
          :value="statusFilter"
          @change="handleSelectStatusChange"
        >
          <option v-for="opt in STATUS_FILTER_OPTIONS" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>

        <button
          type="button"
          class="scs-btn scs-btn--secondary"
          :disabled="loading"
          @click="loadJobs"
        >
          刷新列表
        </button>

        <AsyncButton
          v-if="isAdmin"
          type="button"
          kind="primary"
          :pending="runningBatch"
          :disabled="gitSyncConfig !== null && !gitSyncConfig.enabled"
          :cooldown="runCooldown"
          @click="handleRunNextBatch"
        >
          立即发布下一批次
        </AsyncButton>
      </div>
    </div>

    <p v-if="statusNotice" role="status" class="scs-sync-panel__banner scs-sync-panel__banner--ok">
      {{ statusNotice }}
    </p>
    <p v-if="actionError" role="alert" class="scs-sync-panel__banner scs-sync-panel__banner--err">
      {{ actionError }}
    </p>

    <!-- Conflict Resolution Sub-panel -->
    <div v-if="activeConflictJob" class="scs-sync-panel__conflict">
      <div class="scs-sync-panel__conflict-head">
        <div>
          <span class="scs-tag scs-tag--warning">base_conflict 合并冲突处理</span>
          <strong class="scs-sync-panel__conflict-title">{{ activeConflictJob.title }}</strong>
          <span v-if="activeConflictData" class="scs-mono scs-sync-panel__conflict-sha">
            main SHA-256: {{ activeConflictData.currentSha256.slice(0, 14) }}…
          </span>
        </div>
        <button
          type="button"
          class="scs-btn scs-btn--secondary"
          :disabled="resolving"
          @click="closeConflictResolver"
        >
          关闭冲突面板
        </button>
      </div>

      <DiffView
        v-if="activeConflictData"
        mode="auto"
        :before="activeConflictData.currentBody"
        :after="activeConflictData.proposedBody"
        before-title="当前线上主分支版本 (main)"
        after-title="待同步投稿正文 (proposedBody)"
        label="Git 同步版本冲突对比"
      />
      <p v-else class="scs-sync-panel__desc">
        该任务暂无文本对比快照，可切换至“精确文本替换”或点击“重试同步”。
      </p>

      <form
        class="scs-sync-panel__resolve-form"
        novalidate
        @submit.prevent="submitConflictResolution"
      >
        <div class="scs-sync-panel__resolve-bar">
          <div class="scs-segmented" role="group" aria-label="冲突解决方式">
            <button
              type="button"
              class="scs-segmented__item"
              :class="{ 'is-active': resolveMode === 'body' }"
              :aria-pressed="resolveMode === 'body'"
              @click="resolveMode = 'body'"
            >
              合并完整正文
            </button>
            <button
              type="button"
              class="scs-segmented__item"
              :class="{ 'is-active': resolveMode === 'quote' }"
              :aria-pressed="resolveMode === 'quote'"
              @click="resolveMode = 'quote'"
            >
              精确片段替换
            </button>
          </div>

          <div v-if="resolveMode === 'body' && activeConflictData" class="scs-sync-panel__presets">
            <button
              type="button"
              class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
              @click="applyConflictTemplate('proposed')"
            >
              采用投稿版
            </button>
            <button
              type="button"
              class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
              @click="applyConflictTemplate('main')"
            >
              采用主分支版
            </button>
            <button
              type="button"
              class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
              @click="applyConflictTemplate('merged')"
            >
              拼接两版正文
            </button>
          </div>
        </div>

        <template v-if="resolveMode === 'body'">
          <label :for="resolveBodyId" class="scs-sync-panel__field-label">
            编辑合并后的最终 Markdown 正文（不含 YAML Front Matter） *
          </label>
          <textarea
            :id="resolveBodyId"
            ref="resolveTextareaEl"
            v-model="resolvedBody"
            rows="9"
            class="scs-textarea scs-mono"
            :aria-invalid="resolveIssues.length > 0 ? 'true' : undefined"
            placeholder="请编辑确认合并后的完整正文…"
          />
          <ul v-if="resolveIssues.length > 0" class="scs-decision-form__md-issues" role="list">
            <li v-for="(issue, idx) in resolveIssues" :key="`${issue.rule}-${idx}`">
              <span class="scs-mono">第 {{ issue.line }} 行</span>：{{ issue.message }}
            </li>
          </ul>
        </template>

        <div v-else class="scs-decision-form__quote-grid">
          <div class="scs-decision-form__quote-col">
            <label :for="resolveQuoteId" class="scs-sync-panel__field-label">
              主分支待替换原文（resolvedQuote） *
            </label>
            <textarea
              :id="resolveQuoteId"
              v-model="resolvedQuote"
              rows="3"
              maxlength="500"
              class="scs-textarea scs-mono"
            />
          </div>
          <div class="scs-decision-form__quote-col">
            <label :for="resolveReplaceId" class="scs-sync-panel__field-label">
              替换为（resolvedReplacement） *
            </label>
            <textarea
              :id="resolveReplaceId"
              v-model="resolvedReplacement"
              rows="3"
              maxlength="500"
              class="scs-textarea scs-mono"
            />
          </div>
        </div>

        <p
          v-if="resolveError"
          role="alert"
          class="scs-sync-panel__banner scs-sync-panel__banner--err"
        >
          {{ resolveError }}
        </p>

        <div class="scs-sync-panel__resolve-actions">
          <button
            type="button"
            class="scs-btn scs-btn--secondary"
            :disabled="resolving"
            @click="closeConflictResolver"
          >
            取消
          </button>
          <AsyncButton type="submit" kind="primary" :pending="resolving">
            确认合并并恢复等待发布
          </AsyncButton>
        </div>
      </form>
    </div>

    <!-- Queue States -->
    <StateBlock
      v-if="loading && jobs.length === 0"
      state="loading"
      title="正在载入 Git 同步队列…"
    />
    <StateBlock v-else-if="loadError" state="error" :text="loadError" @retry="loadJobs" />
    <StateBlock
      v-else-if="jobs.length === 0"
      state="empty"
      title="当前没有匹配的 Git 同步任务"
      text="过审后的投稿会自动写入同步队列，由后台 Worker 合入 Git 仓库。"
    />

    <!-- Jobs List -->
    <ul v-else class="scs-sync-panel__list" role="list">
      <li v-for="job in jobs" :key="job.id" class="scs-sync-panel__job">
        <div class="scs-sync-panel__job-main">
          <div class="scs-sync-panel__job-top">
            <span class="scs-mono scs-sync-panel__code">{{
              formatTicketCode(job.submissionId)
            }}</span>

            <span class="scs-tag" :class="gitSyncStatusTagClass(job.status)">
              <span class="scs-status-dot" aria-hidden="true" />
              <span>{{ GIT_SYNC_STATUS_LABELS[job.status] }}</span>
            </span>

            <span v-if="job.status === 'synced'" class="scs-sync-panel__synced-hint">
              已发布，网站更新可能需要几分钟
            </span>
          </div>

          <div class="scs-sync-panel__job-title-row">
            <a
              :href="withSiteBase(`/review/item?id=${encodeURIComponent(job.submissionId)}`)"
              class="scs-sync-panel__job-title"
            >
              {{ job.title }}
            </a>
          </div>

          <div class="scs-sync-panel__job-meta">
            <span>
              分支：<code class="scs-mono">{{ job.branch ?? '待分配批次分支' }}</code>
            </span>
            <template v-if="job.prNumber !== null">
              <span>·</span>
              <span>
                PR：
                <a
                  v-if="job.prUrl && isExternalHttpHref(job.prUrl)"
                  :href="job.prUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="scs-mono scs-sync-panel__pr-link"
                >
                  #{{ job.prNumber }}
                </a>
                <span v-else class="scs-mono">#{{ job.prNumber }}</span>
              </span>
            </template>
            <span>·</span>
            <span class="scs-tabular">尝试 {{ job.attempts }} 次</span>
            <span>·</span>
            <span class="scs-tabular">更新于 {{ formatDateTime(job.updatedAt) }}</span>
          </div>

          <div v-if="job.lastErrorCode || job.lastErrorMessage" class="scs-sync-panel__job-err">
            <code v-if="job.lastErrorCode" class="scs-mono">[{{ job.lastErrorCode }}]</code>
            <span>{{ job.lastErrorMessage ?? '同步遇到异常，请检查或重试。' }}</span>
          </div>
        </div>

        <div class="scs-sync-panel__job-actions">
          <AsyncButton
            v-if="job.lastErrorCode === 'base_conflict'"
            type="button"
            kind="primary"
            :pending="loadingConflictId === job.id"
            @click="openConflictResolver(job)"
          >
            处理合并冲突
          </AsyncButton>

          <AsyncButton
            v-if="canRetry(job)"
            type="button"
            kind="secondary"
            :pending="retryingJobId === job.id"
            :cooldown="retryCooldowns[job.id] ?? 0"
            @click="handleRetryJob(job)"
          >
            重试同步
          </AsyncButton>
        </div>
      </li>
    </ul>
  </section>
</template>

<style>
.scs-sync-panel {
  padding: 18px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.scs-sync-panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--scs-line);
}

.scs-sync-panel__title-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-sync-panel__title {
  margin: 0 !important;
  font-size: 17px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
  color: var(--scs-text-primary) !important;
}

.scs-sync-panel__desc {
  margin: 0 !important;
  font-size: 13px !important;
  line-height: 1.5 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-sync-panel__runtime-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.scs-sync-panel__toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-sync-panel__status-select {
  width: auto;
  min-width: 150px;
}

.scs-sync-panel__banner {
  margin: 0 !important;
  padding: 8px 12px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  font-size: 13px;
  line-height: 1.5;
}

.scs-sync-panel__banner--ok {
  background: var(--scs-success-bg);
  border-color: var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-sync-panel__banner--err {
  background: var(--scs-danger-bg);
  border-color: var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-sync-panel__conflict {
  padding: 14px 16px;
  border: 1px solid var(--scs-warning-border);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.scs-sync-panel__conflict-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-sync-panel__conflict-head > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-sync-panel__conflict-title {
  font-size: 14.5px;
  color: var(--scs-text-primary);
}

.scs-sync-panel__conflict-sha {
  font-size: 12px;
  color: var(--scs-text-secondary);
}

.scs-sync-panel__resolve-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-sync-panel__resolve-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-sync-panel__presets {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-sync-panel__field-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--scs-text-primary);
}

.scs-sync-panel__resolve-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-sync-panel__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-page);
}

.scs-sync-panel__job {
  margin: 0 !important;
  padding: 12px 16px !important;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
}

.scs-sync-panel__job + .scs-sync-panel__job {
  border-top: 1px solid var(--scs-line);
}

.scs-sync-panel__job::marker {
  content: '';
}

.scs-sync-panel__job-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 320px;
}

.scs-sync-panel__job-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-sync-panel__code {
  font-size: 12px;
  color: var(--scs-text-subtle);
}

.scs-sync-panel__synced-hint {
  font-size: 12px;
  color: var(--scs-text-secondary);
}

.scs-sync-panel__job-title {
  color: var(--scs-text-primary) !important;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  text-decoration: none !important;
  overflow-wrap: anywhere;
}

.scs-sync-panel__job-title:hover {
  color: var(--scs-brand) !important;
  text-decoration: underline !important;
}

.scs-sync-panel__job-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12.5px;
  color: var(--scs-text-secondary);
}

.scs-sync-panel__pr-link {
  color: var(--scs-brand) !important;
  font-weight: 600;
}

.scs-sync-panel__job-err {
  margin-top: 2px;
  padding: 6px 10px;
  border: 1px solid var(--scs-danger-border);
  border-radius: 2px !important;
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 12.5px;
  line-height: 1.45;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-sync-panel__job-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}

@media (max-width: 760px) {
  .scs-sync-panel {
    padding: 14px 12px 24px;
  }

  .scs-sync-panel__toolbar {
    width: 100%;
  }

  .scs-sync-panel__status-select {
    flex: 1 1 140px;
  }
}
</style>
