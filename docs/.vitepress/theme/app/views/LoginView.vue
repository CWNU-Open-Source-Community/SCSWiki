<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue';
import { apiAvailable, withSiteBase } from '../../api/base';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import AuthLoginPanel from '../ui/AuthLoginPanel.vue';
import StateBlock from '../ui/StateBlock.vue';

const session = useSession();
const query = useQueryParams(['returnTo'] as const);
const uid = useId();
const titleId = `scs-login-view-title-${uid}`;

const switchingAccount = ref(false);

const safeReturnTo = computed(() => session.sanitizeReturnTo(query.values.value.returnTo));
const safeReturnHref = computed(() => withSiteBase(safeReturnTo.value));

const avatarInitial = computed(() => {
  const name = session.user.value?.displayName?.trim() ?? '';
  if (!name) return '学';
  const [first] = [...name];
  return (first ?? '学').toUpperCase();
});

function handleAuthenticated(): void {
  if (typeof window !== 'undefined') {
    window.location.assign(safeReturnHref.value);
  }
}

async function handleSwitchAccount(): Promise<void> {
  if (switchingAccount.value) return;
  switchingAccount.value = true;
  try {
    await session.logout();
  } finally {
    switchingAccount.value = false;
  }
}

onMounted(() => {
  if (apiAvailable && session.hasSessionHint()) {
    void session.ensure();
  }
});
</script>

<template>
  <div class="scs-app-page scs-login-view">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock v-else-if="session.status.value === 'loading'" state="loading" />

    <section
      v-else-if="session.status.value === 'authenticated' && session.user.value"
      class="scs-card scs-login-view__signed"
      aria-labelledby="scs-login-already-title"
    >
      <div class="scs-login-view__user-row">
        <span class="scs-avatar scs-login-view__avatar" aria-hidden="true">
          <img v-if="session.user.value.avatarUrl" :src="session.user.value.avatarUrl" alt="" />
          <span v-else>{{ avatarInitial }}</span>
        </span>
        <div class="scs-login-view__user-meta">
          <h2 id="scs-login-already-title" class="scs-login-view__signed-title">
            当前已登录为 {{ session.user.value.displayName }}
          </h2>
          <p class="scs-login-view__signed-sub">
            @{{ session.user.value.handle }} · 累计
            <strong class="scs-tabular">{{ session.user.value.totalPoints }}</strong> 贡献值
          </p>
        </div>
      </div>

      <div class="scs-login-view__signed-actions">
        <a :href="safeReturnHref" class="scs-btn scs-btn--primary">
          {{ safeReturnTo === '/account/' ? '进入我的账号' : '继续前往目标页面' }}
        </a>
        <a
          v-if="safeReturnTo !== '/account/'"
          :href="withSiteBase('/account/')"
          class="scs-btn scs-btn--secondary"
        >
          进入我的账号
        </a>
        <button
          type="button"
          class="scs-btn scs-btn--secondary"
          :disabled="switchingAccount"
          @click="handleSwitchAccount"
        >
          {{ switchingAccount ? '正在退出…' : '切换其他账号' }}
        </button>
      </div>
    </section>

    <div v-else class="scs-card scs-login-view__card">
      <AuthLoginPanel
        :title-id="titleId"
        heading-tag="h2"
        :return-to="safeReturnTo"
        :closable="false"
        @authenticated="handleAuthenticated"
      />
    </div>
  </div>
</template>

<style>
.scs-login-view {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-block: 16px 36px;
}

.scs-login-view > .scs-state-block {
  width: 100%;
  max-width: 520px;
}

.scs-login-view__card {
  width: 100%;
  max-width: 440px;
  padding: 28px;
}

.scs-login-view__signed {
  width: 100%;
  max-width: 480px;
  padding: 24px 26px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.scs-login-view__user-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.scs-login-view__avatar {
  width: 44px;
  height: 44px;
  font-size: 16px;
}

.scs-login-view__user-meta {
  min-width: 0;
}

.scs-login-view__signed-title {
  margin: 0 !important;
  border: 0 !important;
  padding: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 18px !important;
  font-weight: 640 !important;
  line-height: 1.35 !important;
}

.scs-login-view__signed-sub {
  margin: 4px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13.5px !important;
  line-height: 1.5 !important;
}

.scs-login-view__signed-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 480px) {
  .scs-login-view__card,
  .scs-login-view__signed {
    padding: 22px 18px;
  }
}
</style>
