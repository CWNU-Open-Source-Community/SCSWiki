<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from 'vue';
import { apiAvailable, withSiteBase } from '../api/base';
import { useSession } from '../app/composables/useSession';

const AuthModalDialog = defineAsyncComponent(() => import('../app/ui/AuthModalDialog.vue'));
const StepUpDialog = defineAsyncComponent(() => import('../app/ui/StepUpDialog.vue'));

const session = useSession();
const uid = useId();
const panelId = `scs-account-panel-${uid}`;

const mounted = ref(false);
const panelOpen = ref(false);
const loggingOut = ref(false);
const hasOpenedAuthModal = ref(false);
const hasOpenedStepUp = ref(false);
const currentPath = ref('/account/');

const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);

const isAuthenticated = computed(
  () => mounted.value && session.status.value === 'authenticated' && session.user.value !== null,
);

const currentUser = computed(() => (isAuthenticated.value ? session.user.value : null));
const isReviewOnly = computed(() => session.isReviewOnly.value);

const avatarInitial = computed(() => {
  if (isReviewOnly.value) return '管';
  const name = currentUser.value?.displayName?.trim() ?? '';
  if (!name) return '学';
  const [first] = [...name];
  return (first ?? '学').toUpperCase();
});

const loginHref = computed(() => {
  if (!mounted.value) {
    return withSiteBase('/account/login');
  }
  return session.loginHref(currentPath.value);
});

const shouldMountAuthModal = computed(
  () => mounted.value && (session.authModalOpen.value || hasOpenedAuthModal.value),
);

const shouldMountStepUp = computed(
  () =>
    mounted.value &&
    (session.status.value === 'authenticated' || session.stepUpOpen.value || hasOpenedStepUp.value),
);

function syncCurrentPath(): void {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  if (pathname.endsWith('/account/login')) {
    const existing = new URLSearchParams(search).get('returnTo');
    currentPath.value = session.sanitizeReturnTo(existing);
    return;
  }
  currentPath.value = session.sanitizeReturnTo(`${pathname}${search}${hash}`);
}

function handleLoginClick(event: MouseEvent): void {
  if (
    !apiAvailable ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  syncCurrentPath();
  session.openAuthModal(currentPath.value);
}

function closePanel(restoreFocus = false): void {
  if (!panelOpen.value) return;
  panelOpen.value = false;
  if (restoreFocus) {
    void nextTick(() => {
      triggerEl.value?.focus();
    });
  }
}

function togglePanel(): void {
  panelOpen.value = !panelOpen.value;
}

function handleFocusOut(event: FocusEvent): void {
  if (!panelOpen.value || !rootEl.value) return;
  const nextTarget = event.relatedTarget as Node | null;
  if (nextTarget && !rootEl.value.contains(nextTarget)) {
    panelOpen.value = false;
  }
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (!panelOpen.value || !rootEl.value) return;
  const target = event.target as Node | null;
  if (target && !rootEl.value.contains(target)) {
    panelOpen.value = false;
  }
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (!panelOpen.value || event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape') {
    if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
  }
}

function handleRouteSync(): void {
  panelOpen.value = false;
  syncCurrentPath();
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await session.logout();
    panelOpen.value = false;
  } finally {
    loggingOut.value = false;
  }
}

watch(
  () => session.authModalOpen.value,
  (isOpen) => {
    if (isOpen) {
      hasOpenedAuthModal.value = true;
      panelOpen.value = false;
    }
  },
);

watch(
  () => session.stepUpOpen.value,
  (isOpen) => {
    if (isOpen) {
      hasOpenedStepUp.value = true;
      panelOpen.value = false;
    }
  },
);

onMounted(() => {
  mounted.value = true;
  syncCurrentPath();
  // F3.4 strict rule: never request /api/v1/auth/session unless scs:session-hint === '1'
  if (session.hasSessionHint()) {
    void session.ensure();
  }
  document.addEventListener('pointerdown', handleDocumentPointerDown);
  window.addEventListener('keydown', handleWindowKeydown, true);
  window.addEventListener('popstate', handleRouteSync);
  window.addEventListener('hashchange', handleRouteSync);
});

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', handleDocumentPointerDown);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown, true);
    window.removeEventListener('popstate', handleRouteSync);
    window.removeEventListener('hashchange', handleRouteSync);
  }
});
</script>

<template>
  <div ref="rootEl" class="scs-account-menu" @focusout="handleFocusOut">
    <a
      v-if="!currentUser"
      :href="loginHref"
      class="scs-account-login vp-raw"
      @click="handleLoginClick"
    >
      登录
    </a>

    <template v-else>
      <button
        ref="triggerEl"
        type="button"
        class="scs-account-trigger"
        :aria-expanded="panelOpen ? 'true' : 'false'"
        :aria-controls="panelId"
        @click="togglePanel"
      >
        <span class="scs-account-avatar" aria-hidden="true">
          <img
            v-if="currentUser.avatarUrl"
            :src="currentUser.avatarUrl"
            alt=""
            loading="lazy"
            decoding="async"
          />
          <span v-else>{{ avatarInitial }}</span>
        </span>
        <span class="scs-account-trigger__name">{{ currentUser.displayName }}</span>
        <span class="scs-account-trigger__points">
          {{ isReviewOnly ? '专职审核' : `${currentUser.totalPoints} 贡献值` }}
        </span>
      </button>

      <div :id="panelId" class="scs-account-panel" :hidden="!panelOpen">
        <div class="scs-account-panel__summary">
          <span class="scs-account-panel__user">{{ currentUser.displayName }}</span>
          <span class="scs-account-panel__meta">
            @{{ currentUser.handle }} ·
            {{ isReviewOnly ? '专职审核 · 不参与贡献' : `${currentUser.totalPoints} 贡献值` }}
          </span>
        </div>

        <ul class="scs-account-list" role="list">
          <li>
            <a :href="withSiteBase('/contribute/')" class="scs-account-item" @click="closePanel()">
              参与共建
            </a>
          </li>
          <li>
            <a
              :href="withSiteBase('/account/contributions')"
              class="scs-account-item"
              @click="closePanel()"
            >
              我的贡献
            </a>
          </li>
          <li>
            <a :href="withSiteBase('/account/')" class="scs-account-item" @click="closePanel()">
              我的账号
            </a>
          </li>
          <li>
            <a
              :href="withSiteBase('/account/identities')"
              class="scs-account-item"
              @click="closePanel()"
            >
              账号绑定与历史认领
            </a>
          </li>
          <li>
            <a :href="withSiteBase('/account/qq')" class="scs-account-item" @click="closePanel()">
              绑定 QQ 机器人
            </a>
          </li>
          <li v-if="session.isReviewer.value">
            <a
              :href="withSiteBase('/review/')"
              class="scs-account-item scs-account-item--reviewer"
              @click="closePanel()"
            >
              内容审核台
            </a>
          </li>
          <li class="scs-account-list__divider">
            <button
              type="button"
              class="scs-account-item scs-account-item--logout"
              :disabled="loggingOut"
              @click="handleLogout"
            >
              {{ loggingOut ? '正在退出…' : '退出登录' }}
            </button>
          </li>
        </ul>
      </div>
    </template>

    <Teleport v-if="mounted" to="body">
      <AuthModalDialog v-if="shouldMountAuthModal" />
      <StepUpDialog v-if="shouldMountStepUp" />
    </Teleport>
  </div>
</template>

<style>
.scs-account-menu {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  margin-inline: 2px;
}

.scs-account-login,
#scs-air .scs-account-login {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  padding: 0 14px;
  border: 1px solid var(--rule, #dedee2);
  border-radius: 8px;
  background: color-mix(in srgb, var(--white, #ffffff) 88%, transparent);
  color: var(--jet, #161619);
  font-size: 13.5px;
  font-weight: 560;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  transition:
    border-color 140ms ease,
    color 140ms ease,
    background-color 140ms ease;
}

.scs-account-login:hover,
#scs-air .scs-account-login:hover {
  border-color: var(--link, #0066c6);
  color: var(--link, #0066c6);
  background: color-mix(in srgb, var(--link, #0066c6) 7%, var(--white, #ffffff));
}

.scs-account-login:focus-visible,
#scs-air .scs-account-login:focus-visible,
.scs-account-trigger:focus-visible,
#scs-air .scs-account-trigger:focus-visible {
  outline: 2px solid var(--link, #0066c6);
  outline-offset: 2px;
}

.scs-account-trigger,
#scs-air .scs-account-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 36px;
  padding: 3px 12px 3px 4px;
  border: 1px solid var(--rule, #dedee2);
  border-radius: 9999px;
  background: color-mix(in srgb, var(--white, #ffffff) 90%, transparent);
  color: var(--jet, #161619);
  font-size: 13.5px;
  font-weight: 550;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 140ms ease,
    background-color 140ms ease;
}

.scs-account-trigger:hover,
#scs-air .scs-account-trigger:hover,
.scs-account-trigger[aria-expanded='true'],
#scs-air .scs-account-trigger[aria-expanded='true'] {
  border-color: var(--link, #0066c6);
  background: color-mix(in srgb, var(--jet, #161619) 4%, var(--white, #ffffff));
}

.scs-account-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--link, #0066c6) 14%, var(--pale, #f5f5f7));
  border: 1px solid color-mix(in srgb, var(--link, #0066c6) 28%, var(--rule, #dedee2));
  color: var(--link, #0066c6);
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1;
  overflow: hidden;
  user-select: none;
}

.scs-account-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.scs-account-trigger__name {
  max-width: 8.5em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jet, #161619);
  font-weight: 600;
}

.scs-account-trigger__points {
  color: var(--link, #0066c6);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.scs-account-panel {
  position: absolute;
  top: calc(100% + 8px);
  inset-inline-end: 0;
  z-index: 60;
  width: 232px;
  max-width: calc(100vw - 24px);
  padding: 6px;
  border: 1px solid var(--rule, #dedee2);
  border-radius: 12px;
  background: var(--white, #ffffff);
  color: var(--jet, #161619);
  box-shadow:
    0 10px 28px rgba(15, 23, 42, 0.14),
    0 2px 6px rgba(15, 23, 42, 0.06);
}

.scs-account-panel[hidden] {
  display: none !important;
}

.scs-account-panel__summary {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 9px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--rule, #dedee2);
}

.scs-account-panel__user {
  color: var(--jet, #161619);
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scs-account-panel__meta {
  color: var(--muted, #636368);
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scs-account-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.scs-account-list__divider {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--rule, #dedee2);
}

.scs-account-item,
#scs-air .scs-account-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 7px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--jet, #161619);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.35;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.scs-account-item:hover,
#scs-air .scs-account-item:hover {
  background: color-mix(in srgb, var(--jet, #161619) 6%, var(--white, #ffffff));
  color: var(--link, #0066c6);
}

.scs-account-item:focus-visible,
#scs-air .scs-account-item:focus-visible {
  outline: 2px solid var(--link, #0066c6);
  outline-offset: -2px;
}

.scs-account-item--reviewer,
#scs-air .scs-account-item--reviewer {
  color: var(--link, #0066c6);
  font-weight: 600;
}

.scs-account-item--logout,
#scs-air .scs-account-item--logout {
  color: var(--muted, #636368);
}

.scs-account-item--logout:hover,
#scs-air .scs-account-item--logout:hover {
  background: rgba(185, 28, 28, 0.08);
  color: #b91c1c;
}

/* Allow room for the full topic list when it replaces the mobile menu above 920px. */
@container air (width <= 560px) or (920px < width <= 1220px) {
  .scs-account-trigger__points {
    display: none;
  }

  .scs-account-trigger,
  #scs-air .scs-account-trigger {
    padding-inline-end: 10px;
  }
}

@media (max-width: 380px) {
  .scs-account-trigger__name {
    max-width: 4.5em;
  }

  .scs-account-login,
  #scs-air .scs-account-login {
    padding: 0 10px;
    font-size: 13px;
  }
}

@media (max-width: 350px) {
  .scs-account-trigger__name {
    position: absolute !important;
    clip-path: inset(50%) !important;
    overflow: hidden !important;
    width: 1px !important;
    height: 1px !important;
    margin: -1px !important;
    padding: 0 !important;
    border: 0 !important;
    white-space: nowrap !important;
  }

  .scs-account-trigger,
  #scs-air .scs-account-trigger {
    padding: 3px;
    gap: 0;
  }
}
</style>
