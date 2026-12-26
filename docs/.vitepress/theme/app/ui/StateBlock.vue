<script setup lang="ts">
import { computed } from 'vue';
import { withSiteBase } from '../../api/base';
import { useSession } from '../composables/useSession';

export type StateBlockKind =
  | 'loading'
  | 'empty'
  | 'error'
  | 'offline'
  | 'disabled'
  | 'forbidden'
  | 'login';

const props = withDefaults(
  defineProps<{
    state: StateBlockKind;
    title?: string;
    text?: string;
    retryable?: boolean;
    actionLabel?: string;
    actionHref?: string;
    returnTo?: string;
  }>(),
  {
    retryable: undefined,
  },
);

const emit = defineEmits<{
  retry: [];
}>();

const session = useSession();

const defaultsByState: Record<StateBlockKind, { title: string; text: string; symbol: string }> = {
  loading: {
    title: '正在载入…',
    text: '',
    symbol: '…',
  },
  empty: {
    title: '暂无记录',
    text: '还没有投稿。可以从一处纠错开始。',
    symbol: '○',
  },
  error: {
    title: '暂时无法载入',
    text: '暂时无法载入，请稍后再试。',
    symbol: '!',
  },
  offline: {
    title: '网络不可用',
    text: '网络不可用。已填写的内容保存在本机。',
    symbol: '!',
  },
  disabled: {
    title: '投稿服务尚未开启',
    text: '投稿服务尚未开启。可以先通过 GitHub 表单或交流群反馈。',
    symbol: 'i',
  },
  forbidden: {
    title: '无法访问该页面',
    text: '当前账号没有审核权限。',
    symbol: '×',
  },
  login: {
    title: '需要登录',
    text: '登录后即可投稿，已填写的内容不会丢失。',
    symbol: '→',
  },
};

const resolvedTitle = computed(() => props.title ?? defaultsByState[props.state].title);
const resolvedText = computed(() => props.text ?? defaultsByState[props.state].text);
const badgeSymbol = computed(() => defaultsByState[props.state].symbol);

const showRetry = computed(() => {
  if (props.retryable !== undefined) return props.retryable;
  return props.state === 'error' || props.state === 'offline';
});

const defaultLink = computed<{ href: string; label: string; primary: boolean } | null>(() => {
  if (props.actionHref && props.actionLabel) {
    return {
      href: withSiteBase(props.actionHref),
      label: props.actionLabel,
      primary: props.state === 'login' || props.state === 'empty',
    };
  }
  if (props.state === 'login') {
    return {
      href: session.loginHref(props.returnTo),
      label: props.actionLabel ?? '登录',
      primary: true,
    };
  }
  if (props.state === 'disabled') {
    return {
      href: withSiteBase('/faq/content-correction'),
      label: props.actionLabel ?? '查看反馈与纠错说明',
      primary: false,
    };
  }
  if (props.state === 'forbidden') {
    return {
      href: withSiteBase('/'),
      label: props.actionLabel ?? '返回首页',
      primary: false,
    };
  }
  if (props.state === 'empty' && props.actionLabel) {
    return {
      href: withSiteBase(props.actionHref ?? '/contribute/'),
      label: props.actionLabel,
      primary: true,
    };
  }
  return null;
});
</script>

<template>
  <section
    class="scs-state-block"
    :class="`scs-state-block--${state}`"
    :role="state === 'error' || state === 'offline' ? 'alert' : 'status'"
    :aria-busy="state === 'loading' ? 'true' : undefined"
  >
    <div class="scs-state-block__head">
      <span class="scs-state-block__badge" aria-hidden="true">{{ badgeSymbol }}</span>
      <h2 class="scs-state-block__title">{{ resolvedTitle }}</h2>
    </div>

    <div v-if="state === 'loading'" class="scs-skeleton-lines" aria-hidden="true">
      <div class="scs-skeleton-bar" />
      <div class="scs-skeleton-bar scs-skeleton-bar--short" />
    </div>
    <p v-else-if="resolvedText" class="scs-state-block__text">
      {{ resolvedText }}
    </p>

    <slot />

    <div v-if="showRetry || defaultLink || $slots.actions" class="scs-state-block__actions">
      <slot name="actions">
        <button
          v-if="showRetry"
          type="button"
          class="scs-btn scs-btn--secondary"
          @click="emit('retry')"
        >
          重试
        </button>
        <a
          v-if="defaultLink"
          :href="defaultLink.href"
          class="scs-btn"
          :class="defaultLink.primary ? 'scs-btn--primary' : 'scs-btn--secondary'"
        >
          {{ defaultLink.label }}
        </a>
      </slot>
    </div>
  </section>
</template>
