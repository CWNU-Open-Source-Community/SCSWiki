<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter, withBase } from 'vitepress';
import { resolveQuickCode, type QuickCode } from '@scswiki/shared/quick-codes';
import { useQueryParams } from '../composables/useQueryParams';

const router = useRouter();
const query = useQueryParams(['c'] as const);

const rawInput = ref('');
const manualCode = ref('');
const matched = ref<QuickCode | null>(null);
const checked = ref(false);

function sanitizeDisplayCode(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .replace(/^[#＃]+/, '')
    .toUpperCase()
    .slice(0, 48);
}

const displayCode = computed(() => sanitizeDisplayCode(rawInput.value));

function readEffectiveCode(): string {
  const fromQuery = query.values.value.c.trim();
  if (fromQuery) {
    return fromQuery;
  }
  if (typeof window !== 'undefined' && window.location.hash.length > 1) {
    const rawHash = window.location.hash.slice(1);
    try {
      return decodeURIComponent(rawHash).trim();
    } catch {
      return rawHash.trim();
    }
  }
  return '';
}

function isSafeRegistryPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\');
}

function processQuickCode(): void {
  if (typeof window === 'undefined') return;
  const candidate = readEffectiveCode();
  rawInput.value = candidate;

  if (!candidate) {
    matched.value = null;
    checked.value = true;
    return;
  }

  const hit = resolveQuickCode(candidate);
  if (hit && isSafeRegistryPath(hit.path)) {
    matched.value = hit;
    checked.value = true;
    const destination = withBase(hit.path);
    window.history.replaceState(window.history.state, '', destination);
    void router.go(destination);
    return;
  }

  matched.value = null;
  checked.value = true;
}

function handleManualSubmit(): void {
  const trimmed = manualCode.value.trim();
  if (!trimmed) return;
  const normalized = sanitizeDisplayCode(trimmed);
  query.set({ c: normalized });
  processQuickCode();
}

function openSiteSearch(): void {
  if (typeof document === 'undefined') return;
  const searchBtn = document.querySelector<HTMLButtonElement>('.air-find');
  if (searchBtn) {
    searchBtn.click();
  }
}

watch(
  () => query.values.value.c,
  () => {
    processQuickCode();
  },
);

onMounted(() => {
  processQuickCode();
  window.addEventListener('hashchange', processQuickCode);
});

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('hashchange', processQuickCode);
  }
});
</script>

<template>
  <section class="scs-go scs-card" aria-live="polite">
    <template v-if="matched">
      <div class="scs-go__head">
        <span class="scs-tag scs-tag--brand scs-mono">#{{ matched.code }}</span>
        <h2 class="scs-go__title">正在前往「{{ matched.title }}」…</h2>
      </div>
      <p class="scs-go__text">{{ matched.breadcrumb }}</p>
      <div class="scs-go__actions">
        <a :href="withBase(matched.path)" class="scs-btn scs-btn--primary">立即打开页面</a>
        <a :href="withBase('/')" class="scs-btn scs-btn--secondary">返回首页</a>
      </div>
    </template>

    <template v-else-if="checked && displayCode">
      <div class="scs-go__head">
        <span class="scs-tag scs-tag--warning">未找到口令</span>
        <h2 class="scs-go__title">没有找到口令 #{{ displayCode }}。请检查是否输入完整。</h2>
      </div>
      <p class="scs-go__text">
        站内资料口令形如 <code class="scs-mono">#M-OS</code>（课程资料）、<code class="scs-mono"
          >#E-LANQIAO</code
        >（竞赛活动）或 <code class="scs-mono">#P-START-SH</code>（指南词条）。
      </p>
      <div class="scs-go__actions">
        <button type="button" class="scs-btn scs-btn--primary" @click="openSiteSearch">
          打开全站搜索
        </button>
        <a :href="withBase('/')" class="scs-btn scs-btn--secondary">返回首页</a>
      </div>
    </template>

    <template v-else>
      <div class="scs-go__head">
        <span class="scs-tag scs-tag--brand">口令直达</span>
        <h2 class="scs-go__title">输入站内搜索口令直达页面</h2>
      </div>
      <p class="scs-go__text">
        输入从 QQ 群机器人或资料分享中获取的口令（如
        <code class="scs-mono">#M-OS</code>），立即前往对应词条。
      </p>
      <form class="scs-go__form" @submit.prevent="handleManualSubmit">
        <label for="scs-go-input" class="scs-visually-hidden">站内口令</label>
        <input
          id="scs-go-input"
          v-model="manualCode"
          type="text"
          class="scs-input scs-mono"
          placeholder="例如：#M-OS 或 M-CN"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
        />
        <button type="submit" class="scs-btn scs-btn--primary">前往页面</button>
      </form>
      <div class="scs-go__actions">
        <button type="button" class="scs-btn scs-btn--secondary" @click="openSiteSearch">
          打开全站搜索
        </button>
        <a :href="withBase('/')" class="scs-btn scs-btn--secondary">返回首页</a>
      </div>
    </template>
  </section>
</template>

<style scoped>
.scs-go {
  max-width: 640px;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.scs-go__head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.scs-go__title {
  margin: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 640 !important;
  line-height: 1.38 !important;
}

.scs-go__text {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
}

.scs-go__form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
}

.scs-go__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 2px;
}

@media (max-width: 560px) {
  .scs-go {
    padding: 18px 16px;
  }

  .scs-go__form {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
