<script lang="ts">
export type DiffMetaRow = {
  before: string;
  after: string;
  changed?: boolean;
};

export type DiffOp = {
  kind: 'equal' | 'remove' | 'add';
  text: string;
  beforeNo: number | null;
  afterNo: number | null;
};

export type SplitDiffRow = {
  key: string;
  leftNo: number | null;
  leftText: string;
  leftKind: 'equal' | 'remove' | 'empty';
  rightNo: number | null;
  rightText: string;
  rightKind: 'equal' | 'add' | 'empty';
};

const MAX_EXACT_LCS_CELLS = 250_000;

function splitLines(input: string): string[] {
  if (!input) return [];
  return input.replace(/\r\n?/g, '\n').split('\n');
}

/**
 * Self-contained ~50-line line-level LCS diff algorithm (zero external dependencies).
 * Trims unchanged prefix/suffix lines first for sub-millisecond performance on large files.
 */
export function computeLineDiff(
  before: string,
  after: string,
): {
  ops: DiffOp[];
  splitRows: SplitDiffRow[];
  hasChanges: boolean;
} {
  const a = splitLines(before);
  const b = splitLines(after);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: 'equal', text: a[i]!, beforeNo: i + 1, afterNo: i + 1 });
  }

  const midA = a.slice(prefix, aEnd);
  const midB = b.slice(prefix, bEnd);
  const n = midA.length;
  const m = midB.length;

  if (n > 0 || m > 0) {
    if (n * m <= MAX_EXACT_LCS_CELLS) {
      const cols = m + 1;
      const dp = new Int32Array((n + 1) * cols);
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          dp[i * cols + j] =
            midA[i] === midB[j]
              ? (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1
              : Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + (j + 1)] ?? 0);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (midA[i] === midB[j]) {
          ops.push({
            kind: 'equal',
            text: midA[i]!,
            beforeNo: prefix + i + 1,
            afterNo: prefix + j + 1,
          });
          i += 1;
          j += 1;
        } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
          ops.push({
            kind: 'remove',
            text: midA[i]!,
            beforeNo: prefix + i + 1,
            afterNo: null,
          });
          i += 1;
        } else {
          ops.push({
            kind: 'add',
            text: midB[j]!,
            beforeNo: null,
            afterNo: prefix + j + 1,
          });
          j += 1;
        }
      }
      while (i < n) {
        ops.push({ kind: 'remove', text: midA[i]!, beforeNo: prefix + i + 1, afterNo: null });
        i += 1;
      }
      while (j < m) {
        ops.push({ kind: 'add', text: midB[j]!, beforeNo: null, afterNo: prefix + j + 1 });
        j += 1;
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        ops.push({ kind: 'remove', text: midA[i]!, beforeNo: prefix + i + 1, afterNo: null });
      }
      for (let j = 0; j < m; j += 1) {
        ops.push({ kind: 'add', text: midB[j]!, beforeNo: null, afterNo: prefix + j + 1 });
      }
    }
  }

  const suffixCount = a.length - aEnd;
  for (let k = 0; k < suffixCount; k += 1) {
    ops.push({
      kind: 'equal',
      text: a[aEnd + k]!,
      beforeNo: aEnd + k + 1,
      afterNo: bEnd + k + 1,
    });
  }

  // Pair contiguous remove & add blocks into aligned 50% / 50% side-by-side rows.
  const splitRows: SplitDiffRow[] = [];
  let idx = 0;
  let hasChanges = false;

  while (idx < ops.length) {
    const current = ops[idx]!;
    if (current.kind === 'equal') {
      splitRows.push({
        key: `eq-${current.beforeNo}-${current.afterNo}`,
        leftNo: current.beforeNo,
        leftText: current.text,
        leftKind: 'equal',
        rightNo: current.afterNo,
        rightText: current.text,
        rightKind: 'equal',
      });
      idx += 1;
      continue;
    }

    hasChanges = true;
    const removes: DiffOp[] = [];
    const adds: DiffOp[] = [];
    while (idx < ops.length && ops[idx]!.kind !== 'equal') {
      const item = ops[idx]!;
      if (item.kind === 'remove') removes.push(item);
      else adds.push(item);
      idx += 1;
    }

    const pairLen = Math.max(removes.length, adds.length);
    for (let p = 0; p < pairLen; p += 1) {
      const rem = removes[p];
      const add = adds[p];
      splitRows.push({
        key: `chg-${splitRows.length}-${rem?.beforeNo ?? 'x'}-${add?.afterNo ?? 'x'}`,
        leftNo: rem ? rem.beforeNo : null,
        leftText: rem ? rem.text : '',
        leftKind: rem ? 'remove' : 'empty',
        rightNo: add ? add.afterNo : null,
        rightText: add ? add.text : '',
        rightKind: add ? 'add' : 'empty',
      });
    }
  }

  return { ops, splitRows, hasChanges };
}
</script>

<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    before: string;
    after: string;
    label: string;
    beforeTitle?: string;
    afterTitle?: string;
    metaRows?: DiffMetaRow[];
    mode?: 'auto' | 'split' | 'unified';
  }>(),
  {
    beforeTitle: '当前线上版本',
    afterTitle: '用户提交新增 / 修改',
    mode: 'auto',
  },
);

const diffResult = computed(() => computeLineDiff(props.before, props.after));
</script>

<template>
  <section class="scs-diff" :class="`scs-diff--${mode}`" :aria-label="label">
    <div class="scs-diff__split-head">
      <div class="scs-diff__col-title scs-diff__col-title--before">
        {{ beforeTitle }}
      </div>
      <div class="scs-diff__col-title scs-diff__col-title--after">
        {{ afterTitle }}
      </div>
    </div>

    <div class="scs-diff__unified-head">{{ label }}（{{ beforeTitle }} → {{ afterTitle }}）</div>

    <template v-if="metaRows && metaRows.length > 0">
      <div v-for="(meta, mIdx) in metaRows" :key="`meta-${mIdx}`" class="scs-diff__meta-row">
        <div class="scs-diff__meta-cell scs-diff__meta-cell--before">
          {{ meta.before }}
        </div>
        <div
          class="scs-diff__meta-cell"
          :class="{
            'scs-diff__meta-cell--changed': meta.changed !== false && meta.before !== meta.after,
          }"
        >
          {{ meta.after }}
        </div>
      </div>
    </template>

    <div v-if="diffResult.ops.length === 0" class="scs-diff__empty">暂无文本内容对比</div>

    <template v-else>
      <div class="scs-diff__split-body">
        <div v-for="row in diffResult.splitRows" :key="row.key" class="scs-diff__split-row">
          <div
            class="scs-diff__cell scs-diff__cell--left"
            :class="{
              'scs-diff__cell--remove': row.leftKind === 'remove',
              'scs-diff__cell--empty': row.leftKind === 'empty',
            }"
          >
            <span class="scs-diff__no">{{ row.leftNo ?? '' }}</span>
            <span class="scs-diff__sign" aria-hidden="true">{{
              row.leftKind === 'remove' ? '-' : ''
            }}</span>
            <span class="scs-diff__code">{{ row.leftText }}</span>
          </div>

          <div
            class="scs-diff__cell scs-diff__cell--right"
            :class="{
              'scs-diff__cell--add': row.rightKind === 'add',
              'scs-diff__cell--empty': row.rightKind === 'empty',
            }"
          >
            <span class="scs-diff__no">{{ row.rightNo ?? '' }}</span>
            <span class="scs-diff__sign" aria-hidden="true">{{
              row.rightKind === 'add' ? '+' : ''
            }}</span>
            <span class="scs-diff__code">{{ row.rightText }}</span>
          </div>
        </div>
      </div>

      <div class="scs-diff__unified-body">
        <div
          v-for="(op, opIdx) in diffResult.ops"
          :key="`uni-${opIdx}-${op.beforeNo ?? 'x'}-${op.afterNo ?? 'x'}`"
          class="scs-diff__unified-row"
          :class="{
            'scs-diff__unified-row--remove': op.kind === 'remove',
            'scs-diff__unified-row--add': op.kind === 'add',
          }"
        >
          <span class="scs-diff__no">{{ op.beforeNo ?? '' }}</span>
          <span class="scs-diff__no">{{ op.afterNo ?? '' }}</span>
          <span class="scs-diff__sign" aria-hidden="true">{{
            op.kind === 'remove' ? '-' : op.kind === 'add' ? '+' : ''
          }}</span>
          <span class="scs-diff__code">{{ op.text }}</span>
        </div>
      </div>
    </template>
  </section>
</template>
