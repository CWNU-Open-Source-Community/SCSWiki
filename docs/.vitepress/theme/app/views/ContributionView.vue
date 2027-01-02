<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { Attachment, AttachmentRejectCode } from '@scswiki/shared/contracts/attachments';
import {
  submissionResponseSchema,
  type SubmissionDetail,
} from '@scswiki/shared/contracts/submission-endpoints';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { formatInternalHref, isExternalHttpHref, isInternalSiteHref } from '../../api/safe-links';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import { channelBadge } from '../ui/ReviewShell.vue';
import StateBlock from '../ui/StateBlock.vue';

type TimelineStepState = 'done' | 'current' | 'todo' | 'warn' | 'fail';

type TimelineStep = {
  key: string;
  title: string;
  detail: string;
  timestamp: string | null;
  state: TimelineStepState;
};

type PayloadSummaryField = {
  label: string;
  value: string;
  mono?: boolean;
  multiline?: boolean;
};

const session = useSession();
const query = useQueryParams(['id'] as const);

const navItems = [
  { key: 'account', label: '我的账号', href: '/account/' },
  { key: 'identities', label: '账号绑定', href: '/account/identities' },
  { key: 'qq', label: '绑定 QQ', href: '/account/qq' },
  { key: 'contributions', label: '我的贡献', href: '/account/contributions' },
] as const;

const loadingDetail = ref(false);
const loadError = ref('');
const notFound = ref(false);
const detail = ref<SubmissionDetail | null>(null);

const withdrawDialogOpen = ref(false);
const withdrawPending = ref(false);
const actionError = ref('');
const actionNotice = ref('');

let detailReqSeq = 0;

const submissionId = computed(() => query.values.value.id.trim());

const currentReturnTo = computed(() =>
  submissionId.value
    ? `/account/contribution?id=${encodeURIComponent(submissionId.value)}`
    : '/account/contributions',
);

const canContinueEdit = computed(() => {
  const st = detail.value?.status;
  return st === 'draft' || st === 'changes_requested';
});

const canWithdraw = computed(() => {
  const st = detail.value?.status;
  return st === 'draft' || st === 'submitted' || st === 'changes_requested';
});

const editHref = computed(() => {
  const sub = detail.value;
  if (!sub) return withSiteBase('/contribute/');
  const slugByType: Record<SubmissionDetail['type'], string> = {
    course_material: 'material',
    event_entry: 'event',
    page_revision: 'revise',
    faq_guide: 'faq',
    quick_fix: 'fix',
  };
  return withSiteBase(`/contribute/${slugByType[sub.type]}?draft=${encodeURIComponent(sub.id)}`);
});

const safeTargetPageHref = computed(() => {
  const path = detail.value?.pagePath;
  if (!path || !isInternalSiteHref(path)) return null;
  return formatInternalHref(path);
});

const statusBadge = computed(() => {
  const sub = detail.value;
  if (!sub) return { label: '', tagClass: '' };
  switch (sub.status) {
    case 'draft':
      return { label: '草稿', tagClass: '' };
    case 'submitted':
      return { label: '待审核', tagClass: 'scs-tag--brand' };
    case 'in_review':
      return { label: '审核中', tagClass: 'scs-tag--indigo' };
    case 'changes_requested':
      return { label: '待补充修改', tagClass: 'scs-tag--warning' };
    case 'rejected':
      return { label: '未通过审核', tagClass: 'scs-tag--danger' };
    case 'withdrawn':
      return { label: '已撤回', tagClass: '' };
    case 'approved':
      if (
        sub.gitSyncStatus === 'pr_open' ||
        sub.gitSyncStatus === 'syncing' ||
        sub.gitSyncStatus === 'pending'
      ) {
        return { label: '已通过，正在发布到网站', tagClass: 'scs-tag--success' };
      }
      if (sub.gitSyncStatus === 'synced') {
        return { label: '已发布，网站更新可能需要几分钟', tagClass: 'scs-tag--success' };
      }
      return { label: '已通过审核', tagClass: 'scs-tag--success' };
  }
});

const timelineSteps = computed<TimelineStep[]>(() => {
  const sub = detail.value;
  if (!sub) return [];

  const step1: TimelineStep = {
    key: 'draft',
    title: '保存草稿',
    detail: `当前修订版本 v${sub.currentRevisionNo}（锁版本 #${sub.lockVersion}）`,
    timestamp: sub.createdAt,
    state: sub.status === 'draft' ? 'current' : 'done',
  };

  const isSupersededWithdrawn =
    sub.status === 'withdrawn' &&
    sub.latestReview?.action === 'comment' &&
    Boolean(sub.latestReview.noteToAuthor);

  let step2State: TimelineStepState = 'todo';
  let step2Detail = '提交表单后将进入学院维护者审核队列。';
  if (isSupersededWithdrawn) {
    step2State = 'done';
    step2Detail = '曾提交进入维护者审核队列。';
  } else if (sub.status === 'withdrawn') {
    step2State = 'warn';
    step2Detail = '你已主动撤回该投稿，当前不再参与审核。';
  } else if (sub.status !== 'draft') {
    step2State = sub.status === 'submitted' ? 'current' : 'done';
    step2Detail = '已进入学院维护者审核队列，通常在 24 小时内处理。';
  }

  const step2: TimelineStep = {
    key: 'submit',
    title: sub.status === 'withdrawn' && !isSupersededWithdrawn ? '投稿已撤回' : '提交待审',
    detail: step2Detail,
    timestamp: sub.submittedAt,
    state: step2State,
  };

  let step3State: TimelineStepState = 'todo';
  let step3Title = '维护者审核';
  let step3Detail = '维护者将核对内容准确性、来源授权与附件安全扫描结果。';

  if (isSupersededWithdrawn) {
    step3State = 'done';
    step3Title = '已由新工单替代并关闭';
    step3Detail = '维护者已确认由新提交工单替代并归档关闭本单（不扣减贡献值，无需在原单重交）。';
  } else if (sub.status === 'in_review') {
    step3State = 'current';
    step3Detail = '维护者已认领该投稿，正在审阅内容与差异。';
  } else if (sub.status === 'changes_requested') {
    step3State = 'warn';
    step3Title = '维护者退回待修改';
    step3Detail = '请根据下方审核意见修改后重新提交。';
  } else if (sub.status === 'rejected') {
    step3State = 'fail';
    step3Title = '审核未通过';
    step3Detail = '该投稿未通过审核，请查看下方审核说明。';
  } else if (sub.status === 'approved') {
    step3State = 'done';
    step3Title = '审核已通过';
    step3Detail =
      sub.awardedPoints !== null && sub.awardedPoints > 0
        ? `维护者已审核通过，评定 +${sub.awardedPoints} 贡献值。`
        : '维护者已审核通过。';
  }

  const step3: TimelineStep = {
    key: 'review',
    title: step3Title,
    detail: step3Detail,
    timestamp:
      sub.decidedAt ??
      (sub.status === 'in_review' || isSupersededWithdrawn
        ? (sub.latestReview?.createdAt ?? null)
        : null),
    state: step3State,
  };

  let step4State: TimelineStepState = 'todo';
  let step4Detail = '过审后立即更新站内问答检索，并自动同步生成 Git 仓库提交。';
  if (sub.status === 'approved') {
    if (sub.gitSyncStatus === 'synced') {
      step4State = 'done';
      // Exact F5.8 copy
      step4Detail = '已发布，网站更新可能需要几分钟';
    } else if (
      sub.gitSyncStatus === 'pr_open' ||
      sub.gitSyncStatus === 'syncing' ||
      sub.gitSyncStatus === 'pending'
    ) {
      step4State = 'current';
      step4Detail = '知识库检索已实时生效 · 正在同步发布到网站（Git 归档进行中）。';
    } else if (
      sub.gitSyncStatus === 'failed_retryable' ||
      sub.gitSyncStatus === 'failed_terminal'
    ) {
      step4State = 'warn';
      step4Detail = '知识库检索已生效 · Git 仓库自动同步正在等待后台重试。';
    } else {
      step4State = 'done';
      step4Detail = '审核结果已生效。';
    }
  }

  const step4: TimelineStep = {
    key: 'publish',
    title: '知识库检索生效 & Git 同步发布',
    detail: step4Detail,
    timestamp: sub.status === 'approved' && sub.gitSyncStatus === 'synced' ? sub.updatedAt : null,
    state: step4State,
  };

  return [step1, step2, step3, step4];
});

const reviewCardMeta = computed(() => {
  const sub = detail.value;
  const rev = sub?.latestReview;
  if (!sub || !rev) return null;

  if (sub.status === 'withdrawn') {
    if (rev.action === 'comment' && rev.noteToAuthor) {
      return {
        heading: '工单关闭说明（已由新单替代）',
        boxClass: 'scs-review-note--info',
        note: rev.noteToAuthor,
        createdAt: rev.createdAt,
      };
    }
    if (rev.action === 'request_changes') {
      return {
        heading: '历史审核修改意见（该工单已撤回关闭，无需继续重交）',
        boxClass: 'scs-review-note--info',
        note: rev.noteToAuthor || '该工单已撤回关闭。',
        createdAt: rev.createdAt,
      };
    }
    return null;
  }

  if (rev.action === 'request_changes' || sub.status === 'changes_requested') {
    return {
      heading: '维护者修改建议（请按意见补充后重新提交）',
      boxClass: 'scs-review-note--warn',
      note: rev.noteToAuthor || '维护者请求补充或修正部分内容后再提交审核。',
      createdAt: rev.createdAt,
    };
  }
  if (rev.action === 'reject' || sub.status === 'rejected') {
    return {
      heading: '未通过审核说明',
      boxClass: 'scs-review-note--danger',
      note: rev.noteToAuthor || '该投稿未满足知识库收录规范。',
      createdAt: rev.createdAt,
    };
  }
  if (rev.action === 'approve' || sub.status === 'approved') {
    return {
      heading: '审核通过评语',
      boxClass: 'scs-review-note--success',
      note: rev.noteToAuthor || '内容核验通过，感谢参与知识库共建！',
      createdAt: rev.createdAt,
    };
  }
  if (rev.noteToAuthor) {
    return {
      heading: '审核进度备注',
      boxClass: 'scs-review-note--info',
      note: rev.noteToAuthor,
      createdAt: rev.createdAt,
    };
  }
  return null;
});

const payloadSummaryFields = computed<PayloadSummaryField[]>(() => {
  const sub = detail.value;
  if (!sub) return [];
  const p = sub.payload as Record<string, unknown>;
  const fields: PayloadSummaryField[] = [];

  const pushStr = (
    label: string,
    raw: unknown,
    opts?: { mono?: boolean; multiline?: boolean; maxLen?: number },
  ) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    const text = opts?.maxLen && raw.length > opts.maxLen ? `${raw.slice(0, opts.maxLen)}…` : raw;
    fields.push({ label, value: text, mono: opts?.mono, multiline: opts?.multiline });
  };

  if (sub.type === 'course_material') {
    pushStr('所属课程标识', p.courseKey, { mono: true });
    pushStr('资料分类', p.category);
    pushStr('学年学期', p.semester);
    pushStr('资料标题', p.title);
    pushStr('资料说明', p.description, { multiline: true });
    if (p.rights && typeof p.rights === 'object') {
      const rights = p.rights as Record<string, unknown>;
      const basisMap: Record<string, string> = {
        author: '本人原创整理',
        group: '团队/课程组授权共享',
        public_source: '公开合法来源整理',
      };
      if (typeof rights.basis === 'string') {
        pushStr('授权依据', basisMap[rights.basis] ?? rights.basis);
      }
      pushStr('授权与来源说明', rights.statement, { multiline: true });
      pushStr('公开来源名称', rights.sourceName);
      pushStr('公开来源链接', rights.sourceUrl, { mono: true });
    }
  } else if (sub.type === 'event_entry') {
    pushStr('活动/竞赛标题', p.title);
    pushStr('页面标识 (slug)', p.slug, { mono: true });
    pushStr('主办方', p.organizer);
    pushStr('一句话简介', p.description);
    if (p.event && typeof p.event === 'object') {
      const ev = p.event as Record<string, unknown>;
      pushStr('活动分类', ev.kind);
      pushStr('主题领域', ev.topic);
      pushStr('赛程/时间安排', ev.schedule);
      pushStr('官方网址', ev.officialUrl, { mono: true });
    }
    pushStr('正文内容摘要', p.body, { multiline: true, maxLen: 480 });
  } else if (sub.type === 'page_revision') {
    pushStr('修订目标页面', p.pagePath, { mono: true });
    pushStr('目标章节锚点', p.anchor);
    pushStr('修订摘要', p.summary);
    pushStr('修订原因与依据', p.reason, { multiline: true });
    pushStr('基准 Commit', p.baseCommit, { mono: true });
    pushStr('拟修订正文预览', p.proposedBody, { multiline: true, maxLen: 520 });
  } else if (sub.type === 'faq_guide') {
    const kindLabel = p.kind === 'guide' ? '专题导学页面' : '常见问答 (FAQ)';
    pushStr('内容形式', kindLabel);
    if (p.kind === 'faq') {
      pushStr('目标 FAQ 页', p.target, { mono: true });
      pushStr('问题标题', p.question);
      pushStr('回答正文', p.answer, { multiline: true, maxLen: 480 });
    } else {
      pushStr('所属栏目', p.section, { mono: true });
      pushStr('页面标识 (slug)', p.slug, { mono: true });
      pushStr('导学标题', p.title);
      pushStr('导学简介', p.description);
      pushStr('导学正文预览', p.body, { multiline: true, maxLen: 520 });
    }
    pushStr('内容来源性质', p.sourceType === 'official' ? '官方文件/通知核验' : '学生实操经验整理');
  } else if (sub.type === 'quick_fix') {
    const issueMap: Record<string, string> = {
      typo: '错别字或排版笔误',
      outdated: '信息过时需更新',
      broken_link: '链接失效',
      wrong_fact: '事实或数据有误',
      other: '其他问题',
    };
    pushStr('纠错目标页面', p.pagePath, { mono: true });
    pushStr('章节位置', p.anchor);
    if (typeof p.issue === 'string') {
      pushStr('问题类型', issueMap[p.issue] ?? p.issue);
    }
    pushStr('定位原文片段', p.quote, { multiline: true });
    pushStr('建议替换为', p.replacement, { multiline: true });
    pushStr('纠错补充说明', p.comment, { multiline: true });
    pushStr('参考来源链接', p.referenceUrl, { mono: true });
  }

  pushStr('致审核员备注', p.note, { multiline: true });
  return fields;
});

function formatSubmissionType(type: SubmissionDetail['type']): string {
  switch (type) {
    case 'course_material':
      return '补充课程资料';
    case 'event_entry':
      return '竞赛与活动';
    case 'page_revision':
      return '修订现有词条';
    case 'faq_guide':
      return '新建导学 / FAQ';
    case 'quick_fix':
      return '快速纠错';
  }
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRejectCode(code: AttachmentRejectCode | null): string {
  if (!code) return '';
  const map: Record<AttachmentRejectCode, string> = {
    type_mismatch: '文件真实类型与扩展名不符',
    hash_mismatch: '文件哈希校验不一致',
    archive_encrypted: '不支持加密压缩包',
    archive_too_many_entries: '压缩包内文件数量超出限制',
    archive_too_large: '压缩包解压后总体积超限',
    archive_ratio: '压缩比异常（疑似压缩炸弹）',
    archive_path: '压缩包内包含不安全路径',
    archive_forbidden_file: '压缩包内含不允许的可执行或脚本文件',
    archive_nested: '不支持多层嵌套压缩包',
    malware: '安全扫描拦截到风险内容',
    corrupt: '文件已损坏或无法解析',
  };
  return map[code];
}

function describeAttachmentStatus(att: Attachment): {
  label: string;
  tagClass: string;
} {
  switch (att.status) {
    case 'pending_upload':
      return { label: '待上传文件', tagClass: 'scs-tag--warning' };
    case 'uploaded':
      return { label: '已上传，等待扫描', tagClass: 'scs-tag--brand' };
    case 'scanning':
      return { label: '安全扫描中…', tagClass: 'scs-tag--brand' };
    case 'quarantined':
      return { label: '安全扫描通过 · 待过审发布', tagClass: 'scs-tag--success' };
    case 'promoting':
      return { label: '正在发布至公开存储…', tagClass: 'scs-tag--brand' };
    case 'public':
      return { label: '已公开归档', tagClass: 'scs-tag--success' };
    case 'rejected':
      return {
        label: att.rejectCode
          ? `校验未通过：${formatRejectCode(att.rejectCode)}`
          : '安全校验未通过',
        tagClass: 'scs-tag--danger',
      };
    case 'expired':
      return { label: '上传会话已过期', tagClass: 'scs-tag--warning' };
    case 'deleted':
      return { label: '已移除', tagClass: '' };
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

async function loadSubmissionDetail(): Promise<void> {
  const id = submissionId.value;
  if (!id) {
    detail.value = null;
    loadError.value = '';
    notFound.value = false;
    return;
  }

  const seq = ++detailReqSeq;
  loadingDetail.value = true;
  loadError.value = '';
  notFound.value = false;
  actionError.value = '';

  try {
    const res = await useApi().request(ROUTES.submission(id), {
      method: 'GET',
      schema: submissionResponseSchema,
    });
    if (seq !== detailReqSeq) return;
    detail.value = res;
  } catch (err) {
    if (seq !== detailReqSeq) return;
    detail.value = null;
    if (err instanceof ApiError && err.status === 404) {
      notFound.value = true;
    } else {
      loadError.value = err instanceof ApiError ? err.message : '载入投稿详情失败，请稍后重试。';
    }
  } finally {
    if (seq === detailReqSeq) {
      loadingDetail.value = false;
    }
  }
}

async function initContributionView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated') {
    await loadSubmissionDetail();
  }
}

async function handleConfirmWithdraw(): Promise<void> {
  const sub = detail.value;
  if (!sub || withdrawPending.value) return;

  withdrawPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    const res = await useApi().request(ROUTES.submissionWithdraw(sub.id), {
      method: 'POST',
      body: {},
      schema: submissionResponseSchema,
    });
    detail.value = res;
    withdrawDialogOpen.value = false;
    actionNotice.value = '该投稿已成功撤回。';
  } catch (err) {
    withdrawDialogOpen.value = false;
    actionError.value = err instanceof ApiError ? err.message : '撤回投稿失败，请稍后再试。';
  } finally {
    withdrawPending.value = false;
  }
}

watch(
  () => submissionId.value,
  () => {
    actionNotice.value = '';
    actionError.value = '';
    if (session.status.value === 'authenticated') {
      void loadSubmissionDetail();
    }
  },
);

watch(
  () => session.status.value,
  (nextStatus) => {
    if (nextStatus === 'authenticated' && !detail.value && !loadingDetail.value) {
      void loadSubmissionDetail();
    }
  },
);

onMounted(() => {
  void initContributionView();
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
      title="暂时无法载入投稿详情"
      text="无法连接投稿服务，请检查网络后重试。"
      @retry="initContributionView"
    />

    <StateBlock
      v-else-if="session.status.value !== 'authenticated' || !session.user.value"
      state="login"
      :return-to="currentReturnTo"
      text="登录后即可查看该投稿的审核进度、维护者反馈与同步状态。"
    />

    <template v-else>
      <!-- Shared Account Center Secondary Navigation + Back Link -->
      <div class="scs-contrib-detail-topbar">
        <nav class="scs-account-subnav" aria-label="个人中心导航">
          <div class="scs-segmented">
            <a
              v-for="item in navItems"
              :key="item.key"
              :href="withSiteBase(item.href)"
              class="scs-segmented__item"
              :class="{ 'is-active': item.key === 'contributions' }"
            >
              {{ item.label }}
            </a>
          </div>
        </nav>

        <a :href="withSiteBase('/account/contributions')" class="scs-btn scs-btn--secondary">
          ← 返回我的贡献
        </a>
      </div>

      <StateBlock
        v-if="!submissionId"
        state="empty"
        title="未指定投稿编号"
        text="请从「我的贡献」列表中选择一条投稿查看详情。"
        action-label="返回我的贡献"
        action-href="/account/contributions"
      />

      <StateBlock v-else-if="loadingDetail && !detail" state="loading" title="正在载入投稿详情…" />

      <StateBlock
        v-else-if="notFound"
        state="error"
        title="未找到该投稿"
        text="该投稿记录不存在，或不属于当前登录账号。"
        :retryable="false"
        action-label="返回我的贡献"
        action-href="/account/contributions"
      />

      <StateBlock
        v-else-if="loadError && !detail"
        state="error"
        :text="loadError"
        @retry="loadSubmissionDetail"
      />

      <template v-else-if="detail">
        <!-- 1. Submission Header & Actions Card -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-sub-detail-heading">
          <div class="scs-sub-detail-head">
            <div class="scs-sub-detail-head__main">
              <div class="scs-sub-row__badges">
                <span class="scs-tag scs-tag--indigo">{{ formatSubmissionType(detail.type) }}</span>
                <span
                  v-if="channelBadge(detail.submittedVia)"
                  class="scs-tag scs-tag--indigo scs-mono"
                  :title="channelBadge(detail.submittedVia)!.hint"
                >
                  {{ channelBadge(detail.submittedVia)!.label }}
                </span>
                <span class="scs-tag" :class="statusBadge.tagClass">{{ statusBadge.label }}</span>
                <span class="scs-tag scs-mono">#{{ detail.id.slice(0, 8) }}</span>
                <span class="scs-tag">
                  {{ detail.creditMode === 'anonymous' ? '匿名贡献' : '公开署名' }}
                </span>
                <span
                  v-if="detail.awardedPoints !== null && detail.awardedPoints > 0"
                  class="scs-tag scs-tag--brand scs-tabular"
                >
                  +{{ detail.awardedPoints }} 贡献值
                </span>
              </div>

              <h2 id="scs-sub-detail-heading" class="scs-sub-detail-head__title">
                {{ detail.title }}
              </h2>

              <div class="scs-sub-row__meta scs-tabular">
                <span v-if="detail.pagePath || detail.targetKey">
                  目标路径：
                  <a
                    v-if="safeTargetPageHref"
                    :href="safeTargetPageHref"
                    class="scs-mono scs-notif-link"
                  >
                    {{ detail.pagePath }}
                  </a>
                  <code v-else class="scs-mono">{{ detail.pagePath || detail.targetKey }}</code>
                </span>
                <span>创建于 {{ formatDateTime(detail.createdAt) }}</span>
                <span v-if="detail.submittedAt"
                  >提交于 {{ formatDateTime(detail.submittedAt) }}</span
                >
              </div>
            </div>

            <div v-if="canContinueEdit || canWithdraw" class="scs-sub-detail-head__actions">
              <a v-if="canContinueEdit" :href="editHref" class="scs-btn scs-btn--primary">
                继续编辑并重新提交
              </a>
              <button
                v-if="canWithdraw"
                type="button"
                class="scs-btn scs-btn--danger"
                @click="withdrawDialogOpen = true"
              >
                撤回投稿
              </button>
            </div>
          </div>

          <div
            v-if="detail.baseState === 'conflict'"
            class="scs-form-shell__banner scs-form-shell__banner--warning"
            role="status"
          >
            提示：目标知识库页面在投稿提交后发生了线上版本更新，维护者审阅时将协助核对或提示同步最新基准。
          </div>

          <p v-if="actionNotice" role="status" class="scs-account-ok-msg">
            {{ actionNotice }}
          </p>
          <p v-if="actionError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ actionError }}</span>
          </p>
        </section>

        <!-- 2. Reviewer Feedback Callout (Especially prominent for changes_requested / rejected) -->
        <section
          v-if="reviewCardMeta"
          class="scs-card scs-review-note"
          :class="reviewCardMeta.boxClass"
          aria-labelledby="scs-review-note-heading"
        >
          <div class="scs-review-note__head">
            <h2 id="scs-review-note-heading" class="scs-review-note__title">
              {{ reviewCardMeta.heading }}
            </h2>
            <span class="scs-text-muted scs-tabular">
              {{ formatDateTime(reviewCardMeta.createdAt) }}
            </span>
          </div>

          <p class="scs-review-note__body">{{ reviewCardMeta.note }}</p>

          <div v-if="detail.status === 'changes_requested'" class="scs-review-note__actions">
            <a :href="editHref" class="scs-btn scs-btn--primary">继续编辑并重新提交</a>
          </div>
        </section>

        <!-- 3. Progress Timeline (StatusTimeline) -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-timeline-heading">
          <div class="scs-account-section__head">
            <h2 id="scs-timeline-heading" class="scs-account-section__title">投稿处理进度</h2>
          </div>

          <ol class="scs-timeline" role="list">
            <li
              v-for="(step, idx) in timelineSteps"
              :key="step.key"
              class="scs-timeline__step"
              :class="`is-${step.state}`"
              :aria-current="step.state === 'current' ? 'step' : undefined"
            >
              <span class="scs-timeline__marker scs-tabular" aria-hidden="true">
                <template v-if="step.state === 'done'">✓</template>
                <template v-else-if="step.state === 'fail'">×</template>
                <template v-else-if="step.state === 'warn'">!</template>
                <template v-else>{{ idx + 1 }}</template>
              </span>

              <div class="scs-timeline__content">
                <div class="scs-timeline__title-row">
                  <strong class="scs-timeline__title">{{ step.title }}</strong>
                  <span v-if="step.timestamp" class="scs-text-muted scs-tabular">
                    {{ formatDateTime(step.timestamp) }}
                  </span>
                </div>
                <p class="scs-timeline__detail">{{ step.detail }}</p>
              </div>
            </li>
          </ol>
        </section>

        <!-- 4. Submission Payload Summary & Attachments -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-payload-heading">
          <div class="scs-account-section__head">
            <h2 id="scs-payload-heading" class="scs-account-section__title">投稿内容摘要</h2>
          </div>

          <p v-if="payloadSummaryFields.length === 0" class="scs-field-row__help">
            当前草稿尚未填写具体字段。
          </p>

          <dl v-else class="scs-payload-dl">
            <div
              v-for="field in payloadSummaryFields"
              :key="field.label"
              class="scs-payload-dl__row"
            >
              <dt>{{ field.label }}</dt>
              <dd :class="{ 'scs-mono': field.mono, 'is-multiline': field.multiline }">
                {{ field.value }}
              </dd>
            </div>
          </dl>

          <!-- Attachments Status List -->
          <div v-if="detail.attachments.length > 0" class="scs-attachments-block">
            <h3 class="scs-id-subhead">关联附件状态 ({{ detail.attachments.length }})</h3>
            <ul class="scs-att-list" role="list">
              <li
                v-for="att in detail.attachments"
                :key="att.id"
                class="scs-upload-item"
                :class="{
                  'is-ready': att.status === 'public' || att.status === 'quarantined',
                  'is-failed': att.status === 'rejected' || att.status === 'expired',
                }"
              >
                <div class="scs-att-item__info">
                  <strong>{{ att.fileName }}</strong>
                  <span class="scs-text-muted scs-tabular">{{
                    formatFileSize(att.sizeBytes)
                  }}</span>
                </div>

                <div class="scs-att-item__right">
                  <span class="scs-tag" :class="describeAttachmentStatus(att).tagClass">
                    {{ describeAttachmentStatus(att).label }}
                  </span>
                  <a
                    v-if="att.status === 'public' && att.url && isExternalHttpHref(att.url)"
                    :href="att.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="scs-notif-link"
                  >
                    打开公开文件 ↗
                  </a>
                </div>
              </li>
            </ul>
          </div>
        </section>

        <ConfirmDialog
          v-model:open="withdrawDialogOpen"
          title="确认撤回该投稿"
          description="撤回后该投稿将移出待审核队列，不再参与审核与发布。"
          confirm-text="确认撤回投稿"
          kind="danger"
          :pending="withdrawPending"
          @confirm="handleConfirmWithdraw"
        />
      </template>
    </template>
  </div>
</template>

<style>
.scs-contrib-detail-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.scs-sub-detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px 24px;
}

.scs-sub-detail-head__main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.scs-sub-detail-head__title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 21px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
  overflow-wrap: anywhere;
}

.scs-sub-detail-head__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.scs-review-note {
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-review-note--warn {
  border-color: var(--scs-warning-border);
  background: var(--scs-warning-bg);
}

.scs-review-note--danger {
  border-color: var(--scs-danger-border);
  background: var(--scs-danger-bg);
}

.scs-review-note--success {
  border-color: var(--scs-success-border);
  background: var(--scs-success-bg);
}

.scs-review-note--info {
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
}

.scs-review-note__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-review-note__title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  font-size: 16px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
}

.scs-review-note--warn .scs-review-note__title {
  color: var(--scs-warning-text) !important;
}

.scs-review-note--danger .scs-review-note__title {
  color: var(--scs-danger-text) !important;
}

.scs-review-note--success .scs-review-note__title {
  color: var(--scs-success-text) !important;
}

.scs-review-note--info .scs-review-note__title {
  color: var(--scs-info-text) !important;
}

.scs-review-note__body {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.scs-review-note__actions {
  margin-top: 4px;
}

.scs-timeline {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-timeline__step {
  margin: 0 !important;
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.scs-timeline__marker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  margin-top: 1px;
  border-radius: 9999px;
  border: 1.5px solid var(--scs-line-strong);
  background: var(--scs-bg-soft);
  color: var(--scs-text-subtle);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}

.scs-timeline__step.is-done .scs-timeline__marker {
  border-color: var(--scs-success);
  background: var(--scs-success-bg);
  color: var(--scs-success-text);
}

.scs-timeline__step.is-current .scs-timeline__marker {
  border-color: var(--scs-brand);
  background: var(--scs-brand);
  color: var(--scs-brand-contrast);
}

.scs-timeline__step.is-warn .scs-timeline__marker {
  border-color: var(--scs-warning-border);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text);
}

.scs-timeline__step.is-fail .scs-timeline__marker {
  border-color: var(--scs-danger);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
}

.scs-timeline__content {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.scs-timeline__title-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.scs-timeline__title {
  color: var(--scs-text-primary);
  font-size: 14.5px;
  font-weight: 620;
}

.scs-timeline__step.is-todo .scs-timeline__title {
  color: var(--scs-text-subtle);
}

.scs-timeline__detail {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.55 !important;
}

.scs-payload-dl {
  margin: 0 !important;
  display: grid;
  gap: 12px;
}

.scs-payload-dl__row {
  padding: 10px 14px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr);
  gap: 8px 16px;
  align-items: baseline;
}

.scs-payload-dl__row dt {
  color: var(--scs-text-secondary);
  font-size: 13px;
  font-weight: 600;
}

.scs-payload-dl__row dd {
  margin: 0;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.scs-payload-dl__row dd.is-multiline {
  white-space: pre-wrap;
}

.scs-attachments-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--scs-line);
}

.scs-att-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  gap: 8px;
}

.scs-att-item__info {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.scs-att-item__right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 640px) {
  .scs-payload-dl__row {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }

  .scs-review-note {
    padding: 16px;
  }
}
</style>
