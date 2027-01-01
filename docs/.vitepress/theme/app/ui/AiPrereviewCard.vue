<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import {
  adminAiPrereviewTriggerResponseSchema,
  type AiPrereviewFinding,
  type AiPrereviewFindingCategory,
  type AiPrereviewFindingSeverity,
  type AiPrereviewRiskLevel,
  type AiPrereviewState,
} from '@scswiki/shared/contracts/admin';
import { ROUTES } from '@scswiki/shared/routes';
import { ApiError, useApi } from '../../api/client';
import AsyncButton from './AsyncButton.vue';
import { formatDateTime } from './ReviewShell.vue';

const props = defineProps<{
  submissionId: string;
  revisionNo: number;
  aiPrereview?: AiPrereviewState;
}>();

const emit = defineEmits<{
  updated: [state: AiPrereviewState];
}>();

const uid = useId();
const headingId = `scs-ai-prereview-heading-${uid}`;

const RISK_LABELS: Record<AiPrereviewRiskLevel, string> = {
  low: '低风险 · 初筛未见异常',
  medium: '中风险 · 建议重点核对',
  high: '高风险 · 请严密人工复核',
};

const RISK_TAG_CLASS: Record<AiPrereviewRiskLevel, string> = {
  low: 'scs-tag--success',
  medium: 'scs-tag--warning',
  high: 'scs-tag--danger',
};

const SEVERITY_LABELS: Record<AiPrereviewFindingSeverity, string> = {
  high: '高危',
  medium: '中风险',
  low: '低风险提示',
};

const SEVERITY_GROUP_TITLES: Record<AiPrereviewFindingSeverity, string> = {
  high: '高危核查项',
  medium: '中风险核查项',
  low: '低风险提示项',
};

const SEVERITY_TAG_CLASS: Record<AiPrereviewFindingSeverity, string> = {
  high: 'scs-tag--danger',
  medium: 'scs-tag--warning',
  low: '',
};

const CATEGORY_LABELS: Record<AiPrereviewFindingCategory, string> = {
  privacy: '隐私边界',
  copyright_portrait: '版权与肖像',
  compliance: '合规与防注入',
  broken_link: '失效死链',
  factual_accuracy: '事实与来源',
  packaging: '打包与结构',
  other: '其他建议',
};

const SENSITIVE_KIND_LABELS: Record<string, string> = {
  phone_number: '疑似手机号',
  id_number: '疑似身份证号',
  student_number: '疑似学号',
  qq_or_group: '疑似群号/社交账号',
  internal_url: '疑似内网/非公开链接',
};

const triggerPending = ref(false);
const cooldownSeconds = ref(0);
const triggerError = ref('');

watch(
  () => `${props.submissionId}:${props.revisionNo}`,
  () => {
    triggerError.value = '';
  },
);

const isDisabledAndEmpty = computed(() => {
  if (!props.aiPrereview) return true;
  return !props.aiPrereview.enabled && props.aiPrereview.status === 'disabled';
});

const isRunning = computed(() => {
  const st = props.aiPrereview?.status;
  return st === 'pending' || st === 'running';
});

const groupedFindings = computed<
  Array<{ severity: AiPrereviewFindingSeverity; title: string; items: AiPrereviewFinding[] }>
>(() => {
  const list = props.aiPrereview?.report?.findings ?? [];
  const order: AiPrereviewFindingSeverity[] = ['high', 'medium', 'low'];
  return order
    .map((sev) => ({
      severity: sev,
      title: SEVERITY_GROUP_TITLES[sev],
      items: list.filter((f) => f.severity === sev),
    }))
    .filter((group) => group.items.length > 0);
});

const staticChecks = computed(() => props.aiPrereview?.staticChecks ?? null);

const hasStaticClues = computed(() => {
  const sc = staticChecks.value;
  if (!sc) return false;
  return (
    sc.archiveEntries > 0 ||
    sc.brokenRelativeLinks.length > 0 ||
    sc.nonReservedEmails.length > 0 ||
    sc.sensitivePatterns.length > 0 ||
    sc.imageCount > 0 ||
    sc.externalDomains.length > 0 ||
    sc.promptInjectionSuspected
  );
});

async function handleTriggerPrereview(): Promise<void> {
  if (triggerPending.value || isRunning.value || !props.aiPrereview?.enabled) return;
  triggerPending.value = true;
  triggerError.value = '';

  try {
    const res = await useApi().request(ROUTES.adminSubmissionAiPrereview(props.submissionId), {
      method: 'POST',
      body: {},
      schema: adminAiPrereviewTriggerResponseSchema,
    });
    cooldownSeconds.value = 15;
    emit('updated', res.aiPrereview);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        cooldownSeconds.value = err.retryAfterSeconds;
      } else if (err.code === 'rate_limited') {
        cooldownSeconds.value = 15;
      }
      if (err.code === 'provider_not_configured') {
        triggerError.value = '当前未启用 AI 智能预审服务（SCS_AI_PREREVIEW_ENABLED=false）。';
      } else {
        triggerError.value = err.message;
      }
    } else {
      triggerError.value = '触发 AI 重新预审失败，请稍后重试。';
    }
  } finally {
    triggerPending.value = false;
  }
}
</script>

<template>
  <!-- Compact unobtrusive notice when AI prereview is disabled -->
  <section
    v-if="isDisabledAndEmpty"
    class="scs-ai-prereview scs-ai-prereview--disabled"
    :aria-labelledby="headingId"
  >
    <div class="scs-ai-prereview__disabled-row">
      <h3 :id="headingId" class="scs-ai-prereview__title">AI 智能预审清单</h3>
      <span class="scs-tag">未开启</span>
      <span class="scs-ai-prereview__muted">
        当前环境未启用异步 AI 辅助预审，请直接依据下方差异与附件完成人工核验。
      </span>
    </div>
  </section>

  <!-- Full Read-Only AI Prereview Checklist Card -->
  <section v-else-if="aiPrereview" class="scs-ai-prereview" :aria-labelledby="headingId">
    <div class="scs-ai-prereview__head">
      <div class="scs-ai-prereview__head-left">
        <h3 :id="headingId" class="scs-ai-prereview__title">AI 智能预审清单</h3>

        <span
          v-if="aiPrereview.status === 'completed' && aiPrereview.report"
          class="scs-tag"
          :class="RISK_TAG_CLASS[aiPrereview.report.riskLevel]"
        >
          {{ RISK_LABELS[aiPrereview.report.riskLevel] }}
        </span>
        <span v-else-if="isRunning" class="scs-tag scs-tag--brand"> 正在异步预审分析… </span>
        <span v-else-if="aiPrereview.status === 'failed'" class="scs-tag scs-tag--warning">
          AI 预审暂不可用
        </span>
        <span v-else class="scs-tag">尚未运行预审</span>

        <span class="scs-ai-prereview__meta scs-tabular">
          <template v-if="aiPrereview.model">
            <code class="scs-mono">{{ aiPrereview.model }}</code>
            <span>·</span>
          </template>
          <span>第 {{ aiPrereview.revisionNo || revisionNo }} 版</span>
          <template v-if="aiPrereview.generatedAt">
            <span>·</span>
            <span>{{ formatDateTime(aiPrereview.generatedAt) }}</span>
          </template>
        </span>
      </div>

      <AsyncButton
        v-if="aiPrereview.enabled"
        type="button"
        kind="secondary"
        class="scs-ai-prereview__rerun-btn"
        :pending="triggerPending || isRunning"
        :cooldown="cooldownSeconds"
        @click="handleTriggerPrereview"
      >
        {{ aiPrereview.status === 'not_run' ? '开始 AI 预审' : '重新预审' }}
      </AsyncButton>
    </div>

    <!-- Completed Report -->
    <div
      v-if="aiPrereview.status === 'completed' && aiPrereview.report"
      class="scs-ai-prereview__body"
    >
      <p class="scs-ai-prereview__summary">
        {{ aiPrereview.report.summary }}
      </p>

      <div v-if="groupedFindings.length > 0" class="scs-ai-prereview__groups">
        <div v-for="group in groupedFindings" :key="group.severity" class="scs-ai-prereview__group">
          <h4 class="scs-ai-prereview__group-title scs-tabular">
            {{ group.title }}（{{ group.items.length }}）
          </h4>

          <ul class="scs-ai-prereview__list" role="list">
            <li
              v-for="(item, idx) in group.items"
              :key="`${group.severity}-${item.category}-${idx}`"
              class="scs-ai-prereview__finding"
              :class="`is-${item.severity}`"
            >
              <div class="scs-ai-prereview__finding-head">
                <span class="scs-tag" :class="SEVERITY_TAG_CLASS[item.severity]">
                  {{ SEVERITY_LABELS[item.severity] }}
                </span>
                <span class="scs-tag scs-tag--indigo">
                  {{ CATEGORY_LABELS[item.category] }}
                </span>
                <code class="scs-mono scs-ai-prereview__location">{{ item.location }}</code>
              </div>
              <p class="scs-ai-prereview__detail">{{ item.detail }}</p>
              <p class="scs-ai-prereview__suggestion">
                <strong>核验建议：</strong>{{ item.suggestion }}
              </p>
            </li>
          </ul>
        </div>
      </div>

      <p v-else class="scs-ai-prereview__clean-note">
        未检出具体违规或死链风险项，仍请结合下方源码差异与附件内容完成常规人工复核。
      </p>
    </div>

    <!-- Pending / Running -->
    <div v-else-if="isRunning" class="scs-ai-prereview__body">
      <p class="scs-ai-prereview__muted">
        正在后台只读扫描文本、静态链接与抽检图片，不会阻塞当前人工审阅与审核操作，完成后自动刷新。
      </p>
    </div>

    <!-- Failed / Degraded -->
    <div v-else-if="aiPrereview.status === 'failed'" class="scs-ai-prereview__body">
      <p class="scs-ai-prereview__failed-note">
        {{ aiPrereview.error || 'AI 预审调用暂时失败，不影响正常人工审核，可稍后点击重新预审。' }}
      </p>
    </div>

    <!-- Not run yet (legacy ticket before feature was turned on) -->
    <div v-else class="scs-ai-prereview__body">
      <p class="scs-ai-prereview__muted">
        该工单当前版本尚未生成 AI 预审记录，可点击右上角「开始 AI 预审」按需生成核查清单。
      </p>
    </div>

    <!-- Deterministic Static Precheck Clues Disclosure -->
    <details v-if="hasStaticClues && staticChecks" class="scs-ai-prereview__static">
      <summary class="scs-ai-prereview__static-summary">
        查看服务端确定性静态预检线索（零 Token 客观核查）
      </summary>
      <div class="scs-ai-prereview__static-body">
        <div class="scs-ai-prereview__static-pills scs-tabular">
          <span v-if="staticChecks.archiveEntries > 0" class="scs-tag">
            ZIP 条目 {{ staticChecks.archiveEntries }}（HTML {{ staticChecks.htmlPages }} / MD
            {{ staticChecks.markdownFiles }}）
          </span>
          <span
            class="scs-tag"
            :class="
              staticChecks.brokenRelativeLinks.length > 0 ? 'scs-tag--danger' : 'scs-tag--success'
            "
          >
            相对死链 {{ staticChecks.brokenRelativeLinks.length }} 处
          </span>
          <span
            class="scs-tag"
            :class="staticChecks.nonReservedEmails.length > 0 ? 'scs-tag--warning' : ''"
          >
            非保留邮箱 {{ staticChecks.nonReservedEmails.length }} 处
          </span>
          <span
            v-if="staticChecks.imageCount > 0"
            class="scs-tag"
            :class="staticChecks.gpsImageCount > 0 ? 'scs-tag--danger' : ''"
          >
            图片 {{ staticChecks.imageCount }} 张（EXIF {{ staticChecks.exifImageCount }} / GPS
            {{ staticChecks.gpsImageCount }} / 抽检 {{ staticChecks.sampledImages }}）
          </span>
          <span v-if="staticChecks.promptInjectionSuspected" class="scs-tag scs-tag--danger">
            检测到疑似提示词注入特征
          </span>
        </div>

        <p v-if="staticChecks.pageCountMismatch" class="scs-ai-prereview__static-alert">
          {{ staticChecks.pageCountMismatch }}
        </p>

        <div
          v-if="staticChecks.brokenRelativeLinks.length > 0"
          class="scs-ai-prereview__static-block"
        >
          <strong>内部相对路径死链：</strong>
          <code
            v-for="(lk, lIdx) in staticChecks.brokenRelativeLinks.slice(0, 8)"
            :key="lIdx"
            class="scs-mono scs-ai-prereview__inline-code"
          >
            {{ lk.sourceFile }} → {{ lk.target }}
          </code>
        </div>

        <div
          v-if="staticChecks.nonReservedEmails.length > 0"
          class="scs-ai-prereview__static-block"
        >
          <strong>非保留占位域名邮箱：</strong>
          <code
            v-for="(em, eIdx) in staticChecks.nonReservedEmails.slice(0, 8)"
            :key="eIdx"
            class="scs-mono scs-ai-prereview__inline-code"
          >
            {{ em.location }} ({{ em.maskedEmail }})
          </code>
        </div>

        <div
          v-if="staticChecks.sensitivePatterns.length > 0"
          class="scs-ai-prereview__static-block"
        >
          <strong>敏感数字/内网模式命中：</strong>
          <span
            v-for="(sp, sIdx) in staticChecks.sensitivePatterns.slice(0, 6)"
            :key="sIdx"
            class="scs-ai-prereview__inline-code"
          >
            {{ SENSITIVE_KIND_LABELS[sp.kind] ?? sp.kind }} @
            <code class="scs-mono">{{ sp.location }}</code>
          </span>
        </div>

        <div v-if="staticChecks.externalDomains.length > 0" class="scs-ai-prereview__static-block">
          <strong>外链域名清单：</strong>
          <code
            v-for="dom in staticChecks.externalDomains.slice(0, 10)"
            :key="dom.domain"
            class="scs-mono scs-ai-prereview__inline-code"
          >
            {{ dom.domain }} ({{ dom.count }})
          </code>
        </div>
      </div>
    </details>

    <p v-if="triggerError" role="alert" class="scs-ai-prereview__error">
      {{ triggerError }}
    </p>

    <div class="scs-ai-prereview__foot">
      <span>AI 辅助预审仅供参考，最终请由维护者人工核验</span>
    </div>
  </section>
</template>

<style>
.scs-ai-prereview {
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-page);
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.scs-ai-prereview--disabled {
  background: var(--scs-bg-alt);
  padding: 8px 12px;
}

.scs-ai-prereview__disabled-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-ai-prereview__head {
  padding: 9px 12px;
  border-bottom: 1px solid var(--scs-line);
  background: var(--scs-bg-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-ai-prereview__head-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.scs-ai-prereview__title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 13px !important;
  font-weight: 650 !important;
  line-height: 1.4 !important;
  color: var(--scs-text-primary) !important;
}

.scs-ai-prereview__meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: var(--scs-text-subtle);
}

.scs-admin-console .scs-ai-prereview__rerun-btn {
  min-height: 28px !important;
  padding: 2px 10px !important;
  font-size: 12px !important;
}

.scs-ai-prereview__body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-ai-prereview__summary {
  margin: 0 !important;
  font-size: 13px !important;
  line-height: 1.58 !important;
  color: var(--scs-text-primary) !important;
}

.scs-ai-prereview__groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-ai-prereview__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-ai-prereview__group-title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 12px !important;
  font-weight: 640 !important;
  line-height: 1.4 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-ai-prereview__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-ai-prereview__finding {
  margin: 0 !important;
  padding: 8px 10px !important;
  border: 1px solid var(--scs-line);
  border-left-width: 3px;
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.scs-ai-prereview__finding::marker {
  content: '';
}

.scs-ai-prereview__finding.is-high {
  border-left-color: var(--scs-danger);
}

.scs-ai-prereview__finding.is-medium {
  border-left-color: var(--scs-warning-border);
}

.scs-ai-prereview__finding.is-low {
  border-left-color: var(--scs-brand);
}

.scs-ai-prereview__finding-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-ai-prereview__location {
  font-size: 11.5px;
  padding: 1px 5px;
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  overflow-wrap: anywhere;
}

.scs-ai-prereview__detail {
  margin: 0 !important;
  font-size: 12.5px !important;
  line-height: 1.5 !important;
  color: var(--scs-text-primary) !important;
}

.scs-ai-prereview__suggestion {
  margin: 0 !important;
  font-size: 12px !important;
  line-height: 1.5 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-ai-prereview__clean-note,
.scs-ai-prereview__muted {
  margin: 0 !important;
  font-size: 12.5px !important;
  line-height: 1.5 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-ai-prereview__failed-note {
  margin: 0 !important;
  font-size: 12.5px !important;
  line-height: 1.5 !important;
  color: var(--scs-warning-text) !important;
}

.scs-ai-prereview__static {
  border-top: 1px solid var(--scs-line);
  padding: 6px 12px;
  background: var(--scs-bg-alt);
  font-size: 12px;
}

.scs-ai-prereview__static-summary {
  cursor: pointer;
  color: var(--scs-text-secondary);
  font-weight: 560;
  padding: 2px 0;
}

.scs-ai-prereview__static-body {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-ai-prereview__static-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-ai-prereview__static-alert {
  margin: 0 !important;
  font-size: 12px !important;
  color: var(--scs-warning-text) !important;
  font-weight: 550;
}

.scs-ai-prereview__static-block {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--scs-text-secondary);
  line-height: 1.5;
}

.scs-ai-prereview__inline-code {
  font-size: 11.5px;
  padding: 1px 5px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-page);
  overflow-wrap: anywhere;
}

.scs-ai-prereview__error {
  margin: 0 12px 8px !important;
  padding: 6px 10px;
  border: 1px solid var(--scs-danger-border);
  border-radius: 2px !important;
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 12px;
  line-height: 1.45;
}

.scs-ai-prereview__foot {
  padding: 6px 12px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-soft);
  color: var(--scs-text-subtle);
  font-size: 11.5px;
  line-height: 1.4;
}
</style>
