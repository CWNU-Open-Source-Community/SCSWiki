<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import type { z } from 'zod';
import {
  createBindCodeResponseSchema,
  deleteQqBindingResponseSchema,
  qqBindingsResponseSchema,
  updateProfileResponseSchema,
} from '@scswiki/shared/contracts/profile';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import StateBlock from '../ui/StateBlock.vue';

type BindCodeResult = z.infer<typeof createBindCodeResponseSchema>;
type QqBindingItem = z.infer<typeof qqBindingsResponseSchema>['items'][number];

const session = useSession();
const uid = useId();
const qqNotifySwitchId = `scs-qq-notify-switch-${uid}`;
const qqNotifyDescId = `scs-qq-notify-desc-${uid}`;

const qqGroupNotifyEnabled = ref(true);
const savingNotifyPref = ref(false);
const notifyPrefMessage = ref('');
const notifyPrefError = ref('');

const navItems = [
  { key: 'account', label: '我的账号', href: '/account/' },
  { key: 'identities', label: '账号绑定', href: '/account/identities' },
  { key: 'qq', label: '绑定 QQ', href: '/account/qq' },
  { key: 'contributions', label: '我的贡献', href: '/account/contributions' },
] as const;

const bindCodeData = ref<BindCodeResult | null>(null);
const generatingCode = ref(false);
const generateCooldown = ref(0);
const codeError = ref('');
const copyMessage = ref('');
const remainingSeconds = ref(0);
let expiryTimer: ReturnType<typeof setInterval> | null = null;
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

const bindings = ref<QqBindingItem[]>([]);
const loadingBindings = ref(false);
const bindingsError = ref('');
const bindingsNotice = ref('');

const unbindTarget = ref<QqBindingItem | null>(null);
const unbindDialogOpen = ref(false);
const unbindPending = ref(false);

const formattedCountdown = computed(() => {
  const total = Math.max(0, remainingSeconds.value);
  const mins = String(Math.floor(total / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${mins}:${secs}`;
});

const isCodeActive = computed(() => Boolean(bindCodeData.value && remainingSeconds.value > 0));

const isMaintainer = computed(() => {
  const role = session.user.value?.role;
  return role === 'reviewer' || role === 'admin';
});

const hasGroupChannel = computed(() =>
  bindings.value.some((item) => {
    if (item.externalIdKind === 'member_openid' || item.externalIdKind === 'qq_number') {
      return true;
    }
    return item.externalIdKind === undefined && item.platform !== 'custom';
  }),
);

const hasDirectChannel = computed(() =>
  bindings.value.some(
    (item) => item.externalIdKind === 'user_openid' || item.externalIdKind === 'qq_number',
  ),
);

function clearExpiryTimer(): void {
  if (expiryTimer) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
}

function clearCopyTimer(): void {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
}

function startExpiryCountdown(expiresAtIso: string): void {
  clearExpiryTimer();
  const targetMs = Date.parse(expiresAtIso);
  const fallbackMs = Date.now() + 10 * 60 * 1000;
  const endMs = Number.isNaN(targetMs) ? fallbackMs : targetMs;

  const tick = () => {
    const delta = Math.max(0, Math.ceil((endMs - Date.now()) / 1000));
    remainingSeconds.value = delta;
    if (delta <= 0) {
      clearExpiryTimer();
    }
  };

  tick();
  if (remainingSeconds.value > 0 && typeof window !== 'undefined') {
    expiryTimer = setInterval(tick, 1_000);
  }
}

function formatPlatform(platform: QqBindingItem['platform']): string {
  if (platform === 'qq_official') return 'QQ 官方机器人';
  if (platform === 'onebot') return 'OneBot';
  return '自定义机器人';
}

function formatChannelBadge(item: QqBindingItem): { label: string; tagClass: string } {
  if (item.externalIdKind === 'user_openid') {
    return { label: '单聊私信通道', tagClass: 'scs-tag--success' };
  }
  if (item.externalIdKind === 'member_openid') {
    return { label: '群聊身份', tagClass: '' };
  }
  if (item.externalIdKind === 'qq_number') {
    return { label: '群聊 + 私聊通用', tagClass: 'scs-tag--success' };
  }
  return { label: '群聊身份', tagClass: '' };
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

async function loadBindings(): Promise<void> {
  loadingBindings.value = true;
  bindingsError.value = '';
  try {
    const res = await useApi().request(ROUTES.meQqBindings, {
      method: 'GET',
      schema: qqBindingsResponseSchema,
    });
    bindings.value = res.items;
  } catch (err) {
    bindingsError.value = err instanceof ApiError ? err.message : '载入已绑定 QQ 列表失败。';
  } finally {
    loadingBindings.value = false;
  }
}

async function initQqView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated') {
    qqGroupNotifyEnabled.value = session.user.value?.qqGroupNotifyEnabled ?? true;
    await loadBindings();
  }
}

async function handleToggleQqGroupNotify(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const nextChecked = input.checked;
  const previous = qqGroupNotifyEnabled.value;
  if (savingNotifyPref.value || session.isReviewOnly.value) {
    input.checked = previous;
    return;
  }

  qqGroupNotifyEnabled.value = nextChecked;
  savingNotifyPref.value = true;
  notifyPrefError.value = '';
  notifyPrefMessage.value = '';

  try {
    const res = await useApi().request(ROUTES.meProfile, {
      method: 'PATCH',
      body: { qqGroupNotifyEnabled: nextChecked },
      schema: updateProfileResponseSchema,
    });
    qqGroupNotifyEnabled.value = res.user.qqGroupNotifyEnabled ?? nextChecked;
    await session.refresh();
    notifyPrefMessage.value = qqGroupNotifyEnabled.value
      ? '已开启群内 @提醒（过审将发送群喜报，退回修改仅轻量 @提醒且不公开具体原因）。'
      : '已关闭群内 @提醒（后续投稿不会在交流群公开点名 @你，仅保留站内通知）。';
  } catch (err) {
    qqGroupNotifyEnabled.value = previous;
    input.checked = previous;
    notifyPrefError.value =
      err instanceof ApiError ? err.message : '保存群内 @提醒偏好失败，请稍后重试。';
  } finally {
    savingNotifyPref.value = false;
  }
}

async function handleGenerateBindCode(): Promise<void> {
  if (generatingCode.value) return;
  generatingCode.value = true;
  codeError.value = '';
  copyMessage.value = '';

  try {
    const res = await useApi().request(ROUTES.meQqBindCode, {
      method: 'POST',
      body: {},
      schema: createBindCodeResponseSchema,
    });
    bindCodeData.value = res;
    startExpiryCountdown(res.expiresAt);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        generateCooldown.value = err.retryAfterSeconds;
      }
      codeError.value = err.message;
    } else {
      codeError.value = '生成 6 位绑定码失败，请稍后重试。';
    }
  } finally {
    generatingCode.value = false;
  }
}

async function copyText(value: string, label: string): Promise<void> {
  clearCopyTimer();
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else if (typeof document !== 'undefined') {
      const helper = document.createElement('textarea');
      helper.value = value;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      document.body.removeChild(helper);
    }
    copyMessage.value = `已复制${label}：${value}`;
    copyResetTimer = setTimeout(() => {
      copyMessage.value = '';
    }, 3_000);
  } catch {
    copyMessage.value = '浏览器限制了自动复制，请手动选中上方指令复制。';
  }
}

function promptUnbind(item: QqBindingItem): void {
  unbindTarget.value = item;
  unbindDialogOpen.value = true;
}

async function handleConfirmUnbind(): Promise<void> {
  const target = unbindTarget.value;
  if (!target || unbindPending.value) return;
  unbindPending.value = true;
  bindingsError.value = '';
  bindingsNotice.value = '';

  try {
    await useApi().request(ROUTES.meQqBinding(target.id), {
      method: 'DELETE',
      schema: deleteQqBindingResponseSchema,
    });
    bindings.value = bindings.value.filter((item) => item.id !== target.id);
    unbindDialogOpen.value = false;
    unbindTarget.value = null;
    bindingsNotice.value = `已解除绑定：${target.botName}（${target.externalUserMasked}）`;
  } catch (err) {
    unbindDialogOpen.value = false;
    bindingsError.value = err instanceof ApiError ? err.message : '解除 QQ 绑定失败，请稍后重试。';
  } finally {
    unbindPending.value = false;
  }
}

watch(
  () => session.status.value,
  (nextStatus) => {
    if (nextStatus === 'authenticated') {
      qqGroupNotifyEnabled.value = session.user.value?.qqGroupNotifyEnabled ?? true;
      if (bindings.value.length === 0 && !loadingBindings.value) {
        void loadBindings();
      }
    }
  },
);

onMounted(() => {
  void initQqView();
});

onBeforeUnmount(() => {
  clearExpiryTimer();
  clearCopyTimer();
});
</script>

<template>
  <div class="scs-app-page scs-account-center">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock
      v-else-if="
        (session.status.value === 'unknown' || session.status.value === 'loading') &&
        !session.user.value
      "
      state="loading"
    />

    <StateBlock
      v-else-if="session.status.value === 'unavailable'"
      state="error"
      title="暂时无法载入 QQ 绑定设置"
      text="无法连接个人中心服务，请检查网络后重试。"
      @retry="initQqView"
    />

    <StateBlock
      v-else-if="session.status.value !== 'authenticated' || !session.user.value"
      state="login"
      return-to="/account/qq"
      text="登录后即可生成 6 位一次性绑定码关联社区交流群 QQ 机器人。"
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
            :class="{ 'is-active': item.key === 'qq' }"
            :aria-current="item.key === 'qq' ? 'page' : undefined"
          >
            {{ item.label }}
          </a>
        </div>
      </nav>

      <!-- 1. Generate 6-Char Bind Code Card -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-qq-code-heading">
        <div class="scs-account-section__head scs-account-section__head--split">
          <div>
            <h2 id="scs-qq-code-heading" class="scs-account-section__title">
              生成 QQ 群机器人 6 位绑定码
            </h2>
            <p class="scs-account-section__sub">
              绑定后可在学院交流 QQ 群内
              <code>@机器人</code>
              查询积分与排名、检索课程资料，并在投稿过审后自动接收喜报提醒；私聊机器人发送绑定码还可额外开通
              QQ 单聊私信通知（不会在公开网页展示你的 QQ 号）。
            </p>
          </div>

          <AsyncButton
            type="button"
            kind="primary"
            :pending="generatingCode"
            :cooldown="generateCooldown"
            @click="handleGenerateBindCode"
          >
            {{ bindCodeData ? '重新获取 6 位绑定码' : '获取 6 位绑定码' }}
          </AsyncButton>
        </div>

        <p v-if="codeError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ codeError }}</span>
        </p>

        <div v-if="bindCodeData" class="scs-qq-code-card" :class="{ 'is-expired': !isCodeActive }">
          <div class="scs-qq-code-card__top">
            <div class="scs-qq-code-card__token-group">
              <span class="scs-qq-code-card__label">一次性 6 位绑定码</span>
              <strong class="scs-qq-code-card__code scs-mono">{{ bindCodeData.code }}</strong>
            </div>

            <div class="scs-qq-code-card__timer">
              <span v-if="isCodeActive" class="scs-tag scs-tag--brand scs-tabular">
                有效期剩余 {{ formattedCountdown }}
              </span>
              <span v-else class="scs-tag scs-tag--danger">绑定码已过期，请重新获取</span>
            </div>
          </div>

          <div class="scs-qq-code-card__cmd-row">
            <div class="scs-qq-code-card__cmd-box">
              <span class="scs-qq-code-card__cmd-label">群聊或私聊发送完整指令：</span>
              <code class="scs-qq-code-card__cmd scs-mono">{{ bindCodeData.command }}</code>
            </div>

            <div class="scs-qq-code-card__cmd-actions">
              <button
                type="button"
                class="scs-btn scs-btn--primary"
                :disabled="!isCodeActive"
                @click="copyText(bindCodeData.command, '绑定指令')"
              >
                一键复制指令
              </button>
              <button
                type="button"
                class="scs-btn scs-btn--secondary"
                :disabled="!isCodeActive"
                @click="copyText(bindCodeData.code, '6 位绑定码')"
              >
                仅复制绑定码
              </button>
            </div>
          </div>

          <p v-if="copyMessage" role="status" class="scs-account-ok-msg">
            {{ copyMessage }}
          </p>

          <ol class="scs-qq-steps">
            <li>
              点击上方「一键复制指令」复制 <code>{{ bindCodeData.command }}</code
              >。
            </li>
            <li>
              <strong>关联群聊身份</strong>：在学院知识库交流 QQ 群内
              <strong>@机器人</strong> 并粘贴发送该指令。
            </li>
            <li>
              <strong>开通单聊私信通道</strong
              >：点击机器人头像进入<strong>私聊（单聊）</strong>窗口发送绑定指令（注意：每枚绑定码单次有效，若需同时绑定群聊与单聊，请再点一次「重新获取
              6 位绑定码」）。
            </li>
          </ol>
        </div>

        <div v-else class="scs-qq-placeholder">
          点击右上角「获取 6 位绑定码」生成有效期 10 分钟的一次性验证码（已自动排除易混淆字符 0 / O
          / 1 / I / L）。
        </div>
      </section>

      <!-- 2. Dual Channel Status (Group Identity vs C2C Direct Message Channel) -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-qq-channels-heading">
        <div class="scs-account-section__head">
          <div>
            <h2 id="scs-qq-channels-heading" class="scs-account-section__title">
              QQ 双通道状态与单聊私信开通指引
            </h2>
            <p class="scs-account-section__sub">
              受腾讯官方机器人平台隔离策略限制，「群聊身份」与「单聊私信通道」相互独立，可同时并存绑定（官方机器人主动推送上限为单群
              1000 条/天、单用户 1000 条/天）；系统也会自动向你已验证的真实邮箱发送邮件通知兜底。
            </p>
          </div>
        </div>

        <div
          v-if="isMaintainer && !hasDirectChannel && !loadingBindings"
          class="scs-qq-maintainer-tip"
        >
          <strong>维护者 / 审核员提示：</strong>
          <span>
            检测到你尚未开通「单聊私信通道」。点击上方生成 6 位绑定码后，直接<strong
              >私聊 QQ 机器人</strong
            >发送 <code>/bind 6位码</code>（或
            <code>绑定 6位码</code>），即可在收到新投稿或退回重交时第一时间接收 QQ 私聊待审提醒。
          </span>
        </div>

        <div class="scs-qq-channel-grid">
          <div class="scs-qq-channel-card" data-channel="group">
            <div class="scs-qq-channel-card__head">
              <strong class="scs-qq-channel-card__title">群聊身份</strong>
              <span
                class="scs-tag"
                :class="hasGroupChannel ? 'scs-tag--success' : 'scs-tag--warning'"
              >
                {{ hasGroupChannel ? '已绑定' : '未绑定' }}
              </span>
            </div>
            <p class="scs-qq-channel-card__desc">
              用于交流群内
              <code>@机器人</code> 查询个人贡献名片，以及公开署名投稿通过/退回修改时的群内轻量提醒。
            </p>
            <p class="scs-qq-channel-card__how">
              <strong>开通方式：</strong>在学院交流 QQ 群内发送 <code>@机器人 /bind 6位码</code>
            </p>
          </div>

          <div class="scs-qq-channel-card" data-channel="c2c">
            <div class="scs-qq-channel-card__head">
              <strong class="scs-qq-channel-card__title">单聊私信通道</strong>
              <span
                class="scs-tag"
                :class="hasDirectChannel ? 'scs-tag--success' : 'scs-tag--warning'"
              >
                {{ hasDirectChannel ? '已开通' : '未开通' }}
              </span>
            </div>
            <p class="scs-qq-channel-card__desc">
              用于接收不适合发往公开群的私密引导（维护者新投稿待审提醒、投稿未通过时的中性私聊通知）。
            </p>
            <p class="scs-qq-channel-card__how">
              <strong>开通方式：</strong
              >在群成员列表点击机器人头像打开<strong>私聊</strong>，直接发送
              <code>/bind 6位码</code> 或 <code>绑定 6位码</code>
            </p>
          </div>
        </div>
      </section>

      <!-- 3. Submission Status QQ Group @ Reminder & Privacy Policy -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-qq-notify-heading">
        <div class="scs-account-section__head">
          <div>
            <h2 id="scs-qq-notify-heading" class="scs-account-section__title">
              投稿审核状态群内 @提醒与隐私保护
            </h2>
            <p :id="qqNotifyDescId" class="scs-account-section__sub">
              默认对已绑定 QQ
              的同学开启：过审发群喜报、退回仅群内轻量提醒不公开原因、驳回绝不发大群。
            </p>
          </div>
        </div>

        <div class="scs-qq-notify-toggle-row">
          <input
            :id="qqNotifySwitchId"
            type="checkbox"
            name="qqGroupNotifyEnabled"
            v-bind="{ switch: '' } as Record<string, unknown>"
            :checked="qqGroupNotifyEnabled"
            :disabled="savingNotifyPref || session.isReviewOnly.value"
            :aria-describedby="qqNotifyDescId"
            @change="handleToggleQqGroupNotify"
          />
          <label :for="qqNotifySwitchId" class="scs-qq-notify-toggle-label">
            <strong>允许在已开启播报的交流群内 @我 提醒投稿审核进度</strong>
            <span class="scs-qq-notify-toggle-hint">
              关闭后不会在群内公开点名或暴露你的 QQ
              身份；选择「匿名署名」的投稿也将始终自动隐藏身份。
            </span>
          </label>
        </div>

        <p v-if="notifyPrefMessage" role="status" class="scs-account-ok-msg">
          {{ notifyPrefMessage }}
        </p>
        <p v-if="notifyPrefError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ notifyPrefError }}</span>
        </p>

        <ul class="scs-qq-policy-list" role="list">
          <li class="scs-qq-policy-item">
            <span class="scs-tag scs-tag--success">审核通过</span>
            <span>
              向开启播报的交流群发送公开喜报（展示投稿标题、类型、本次获得贡献值与上线页面链接）；公开署名且开启上方开关时将
              <code>@你</code>，匿名投稿或关闭开关时不公开点名。
            </span>
          </li>
          <li class="scs-qq-policy-item">
            <span class="scs-tag scs-tag--warning">退回修改</span>
            <span>
              仅在群内向公开署名且开启提醒的本人发送轻量
              <code>@提醒</code>
              引导前往站内「我的贡献」查看，<strong>绝不在群公屏公开任何具体退回修改原因</strong>。
            </span>
          </li>
          <li class="scs-qq-policy-item">
            <span class="scs-tag scs-tag--danger">直接驳回</span>
            <span>
              <strong>严禁发送到任何公开 QQ 群</strong
              >；若已开通「单聊私信通道」将发送中性私聊引导，同时通过站内通知与已验证邮箱私密送达。
            </span>
          </li>
        </ul>
      </section>

      <!-- 4. Active QQ Bindings List -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-qq-list-heading">
        <div class="scs-account-section__head scs-account-section__head--split">
          <div>
            <h2 id="scs-qq-list-heading" class="scs-account-section__title">已绑定 QQ 列表</h2>
            <p class="scs-account-section__sub">
              管理当前知识库账号已关联的 QQ
              机器人通道身份（支持群聊身份与单聊私信通道并存），可随时单独解除绑定。
            </p>
          </div>

          <AsyncButton
            type="button"
            kind="secondary"
            :pending="loadingBindings"
            @click="loadBindings"
          >
            刷新列表
          </AsyncButton>
        </div>

        <p v-if="bindingsNotice" role="status" class="scs-account-ok-msg">
          {{ bindingsNotice }}
        </p>
        <p v-if="bindingsError" role="alert" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ bindingsError }}</span>
        </p>

        <div v-if="loadingBindings && bindings.length === 0" class="scs-skeleton-lines">
          <div class="scs-skeleton-bar" />
          <div class="scs-skeleton-bar scs-skeleton-bar--short" />
        </div>

        <p v-else-if="bindings.length === 0" class="scs-field-row__help">
          当前尚未绑定任何 QQ 通道。生成上方 6 位绑定码并在群内或私聊发送给机器人即可完成关联。
        </p>

        <ul v-else class="scs-session-list" role="list">
          <li v-for="item in bindings" :key="item.id" class="scs-session-item">
            <div class="scs-session-item__main">
              <div class="scs-session-item__title">
                <strong>{{ item.botName }}</strong>
                <span class="scs-tag scs-tag--brand">{{ formatPlatform(item.platform) }}</span>
                <span class="scs-tag" :class="formatChannelBadge(item).tagClass">
                  {{ formatChannelBadge(item).label }}
                </span>
                <span class="scs-tag scs-mono">{{ item.externalUserMasked }}</span>
              </div>
              <p class="scs-session-item__meta scs-tabular">
                绑定时间：{{ formatDateTime(item.boundAt) }}
              </p>
            </div>

            <button
              type="button"
              class="scs-btn scs-btn--danger"
              :aria-label="`解除绑定 ${item.botName}（${formatChannelBadge(item).label} ${item.externalUserMasked}）`"
              @click="promptUnbind(item)"
            >
              解除绑定
            </button>
          </li>
        </ul>
      </section>

      <ConfirmDialog
        v-model:open="unbindDialogOpen"
        title="确认解除 QQ 机器人绑定"
        :description="
          unbindTarget
            ? `解除后，${unbindTarget.externalUserMasked}（${formatChannelBadge(unbindTarget).label}）将不再关联当前知识库账号。`
            : undefined
        "
        confirm-text="确认解除绑定"
        kind="danger"
        :pending="unbindPending"
        @confirm="handleConfirmUnbind"
      />
    </template>
  </div>
</template>

<style>
.scs-qq-code-card {
  padding: 20px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 10px;
  background: var(--scs-brand-soft);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.scs-qq-code-card.is-expired {
  border-color: var(--scs-line);
  background: var(--scs-bg-soft);
  opacity: 0.86;
}

.scs-qq-code-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.scs-qq-code-card__token-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.scs-qq-code-card__label {
  color: var(--scs-info-text);
  font-size: 12.5px;
  font-weight: 600;
}

.scs-qq-code-card__code {
  color: var(--scs-brand);
  font-size: 32px;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: 0.16em;
  user-select: all;
}

.scs-qq-code-card__cmd-row {
  padding: 12px 14px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-page);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.scs-qq-code-card__cmd-box {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-qq-code-card__cmd-label {
  color: var(--scs-text-secondary);
  font-size: 13px;
}

.scs-qq-code-card__cmd {
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--scs-bg-soft);
  color: var(--scs-text-primary);
  font-size: 15px;
  font-weight: 650;
  user-select: all;
}

.scs-qq-code-card__cmd-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-qq-steps {
  margin: 0 !important;
  padding-inline-start: 1.35em !important;
  display: grid;
  gap: 6px;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.55;
}

.scs-qq-placeholder {
  padding: 16px;
  border: 1px dashed var(--scs-line-strong);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  color: var(--scs-text-secondary);
  font-size: 13.5px;
  line-height: 1.6;
}

.scs-qq-maintainer-tip {
  padding: 12px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 8px;
  background: var(--scs-brand-soft);
  color: var(--scs-text-primary);
  font-size: 13px;
  line-height: 1.6;
}

.scs-qq-channel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: 12px;
}

.scs-qq-channel-card {
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.scs-qq-channel-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-qq-channel-card__title {
  color: var(--scs-text-primary);
  font-size: 14px;
  font-weight: 650;
}

.scs-qq-channel-card__desc,
.scs-qq-channel-card__how {
  margin: 0 !important;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.scs-qq-notify-toggle-row {
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.scs-qq-notify-toggle-row input[type='checkbox'] {
  accent-color: var(--scs-brand);
  width: 24px;
  height: 24px;
  margin: 0;
  flex: none;
  cursor: pointer;
}

.scs-qq-notify-toggle-row input[type='checkbox']:focus-visible {
  outline: 3px solid var(--scs-brand);
  outline-offset: 3px;
}

.scs-qq-notify-toggle-row input[type='checkbox']:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.scs-qq-notify-toggle-label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--scs-text-primary);
  font-size: 14px;
  line-height: 1.5;
  cursor: pointer;
}

.scs-qq-notify-toggle-hint {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  line-height: 1.55;
}

.scs-qq-policy-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  gap: 10px;
}

.scs-qq-policy-item {
  margin: 0 !important;
  padding: 10px 12px !important;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-page);
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 10px;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.scs-qq-policy-item::marker {
  content: '';
}
</style>
