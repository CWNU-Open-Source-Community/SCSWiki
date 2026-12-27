import type { MarkdownIssue, MarkdownRule } from '@scswiki/shared/community-markdown';
import type { MarkdownWorkerRequest, MarkdownWorkerResponse } from './markdown-check.worker';

export type ExtendedMarkdownRule = MarkdownRule | 'timeout' | 'too-long';

export type ExplainedMarkdownIssue = {
  rule: string;
  line: number;
  excerpt: string;
  message: string;
};

const MAX_MARKDOWN_LENGTH = 100_000;

const RULE_EXPLANATIONS: Record<ExtendedMarkdownRule, string> = {
  include: '不支持 VitePress 文件引入指令（<!-- @include -->）',
  snippet: '不支持外部代码片段引入语法（<<< 文件路径）',
  html: '不支持原生 HTML 标签或组件，请使用标准 Markdown 语法',
  interpolation: '不支持 Vue 模板插值语法（{{ ... }}），请将其放进行内代码或代码块中',
  braces: '花括号请放进行内代码或公式中',
  'fence-info': '代码块语言标识不合法（不支持 -vue 等可执行修饰符）',
  container: '仅支持标准提示容器（::: tip / info / warning / danger / details）',
  'math-block': '公式块（$$）未正确闭合、包含空行或存在嵌套，请检查公式格式',
  'fence-boundary': '代码块内部请勿以 ::: 或 $$ 开头，以免干扰页面解析',
  'ambiguous-code': '含特殊符号（<、{、}）的行内代码请保持在同一行，并确保前序公式 $ 已闭合',
  'link-target': '链接或图片地址不安全：外链仅支持 https://，站内路径请以单个 / 开头',
  'front-matter': '正文中请勿包含 YAML Front Matter（开头的 --- 分隔块）',
  'control-chars': '包含不可见的控制字符或双向文本控制符，请删除后再试',
  nesting: '引用或列表嵌套层级不能超过 12 层，请精简排版结构',
  'raw-url': '活动介绍正文中请勿直接粘贴网址，外部链接请填写在“官方网站”或“核验链接”字段',
  timeout: '内容嵌套过于复杂，校验超时（超过 2 秒），请精简格式后再试',
  'too-long': '正文内容超出最大长度限制（最多 100,000 个字符），请精简后再试',
};

export function explainMarkdownRule(rule: MarkdownRule | 'timeout' | 'too-long' | string): string {
  if (Object.hasOwn(RULE_EXPLANATIONS, rule)) {
    return RULE_EXPLANATIONS[rule as ExtendedMarkdownRule];
  }
  return 'Markdown 格式不符合安全规范，请检查并修改该处内容';
}

function mapIssues(issues: MarkdownIssue[]): ExplainedMarkdownIssue[] {
  return issues.map((issue) => ({
    rule: issue.rule,
    line: issue.line,
    excerpt: issue.excerpt,
    message: explainMarkdownRule(issue.rule),
  }));
}

async function runDirectCheck(
  markdown: string,
  baseline: string,
  eventPage?: boolean,
): Promise<ExplainedMarkdownIssue[]> {
  const { checkCommunityMarkdown } = await import('@scswiki/shared/community-markdown');
  const issues = checkCommunityMarkdown(markdown, baseline, { eventPage });
  return mapIssues(issues);
}

let sharedWorker: Worker | null = null;
let workerUnsupported = false;
let nextRequestId = 1;
const pendingWorkerCalls = new Map<
  number,
  {
    resolve: (issues: ExplainedMarkdownIssue[]) => void;
    fallback: () => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function teardownWorker(fallbackAll: boolean): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  if (fallbackAll) {
    const entries = [...pendingWorkerCalls.values()];
    pendingWorkerCalls.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.fallback();
    }
  }
}

function ensureWorker(): Worker | null {
  if (workerUnsupported || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (sharedWorker) {
    return sharedWorker;
  }
  try {
    const worker = new Worker(new URL('./markdown-check.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', (event: MessageEvent<MarkdownWorkerResponse>) => {
      const pending = pendingWorkerCalls.get(event.data.id);
      if (!pending) return;
      pendingWorkerCalls.delete(event.data.id);
      clearTimeout(pending.timer);
      pending.resolve(mapIssues(event.data.issues));
    });
    worker.addEventListener('error', () => {
      workerUnsupported = true;
      teardownWorker(true);
    });
    sharedWorker = worker;
    return worker;
  } catch {
    workerUnsupported = true;
    return null;
  }
}

export async function validateCommunityMarkdownAsync(
  markdown: string,
  baseline = '',
  options?: { eventPage?: boolean; timeoutMs?: number },
): Promise<ExplainedMarkdownIssue[]> {
  if (markdown.length > MAX_MARKDOWN_LENGTH) {
    return [
      {
        rule: 'too-long',
        line: 1,
        excerpt: markdown.slice(0, 60),
        message: explainMarkdownRule('too-long'),
      },
    ];
  }

  const worker = ensureWorker();
  if (!worker) {
    return runDirectCheck(markdown, baseline, options?.eventPage);
  }

  const timeoutMs = options?.timeoutMs ?? 2_000;
  const id = nextRequestId++;

  return new Promise<ExplainedMarkdownIssue[]>((resolve) => {
    const timer = setTimeout(() => {
      pendingWorkerCalls.delete(id);
      // Terminate stuck worker so main thread stays responsive and next call spawns a fresh worker.
      if (sharedWorker === worker) {
        sharedWorker.terminate();
        sharedWorker = null;
      }
      // Fail any other concurrent calls on the terminated worker via timeout as well.
      for (const [otherId, other] of pendingWorkerCalls.entries()) {
        pendingWorkerCalls.delete(otherId);
        clearTimeout(other.timer);
        other.resolve([
          {
            rule: 'timeout',
            line: 1,
            excerpt: '',
            message: explainMarkdownRule('timeout'),
          },
        ]);
      }
      resolve([
        {
          rule: 'timeout',
          line: 1,
          excerpt: '',
          message: explainMarkdownRule('timeout'),
        },
      ]);
    }, timeoutMs);

    pendingWorkerCalls.set(id, {
      resolve,
      timer,
      fallback: () => {
        void runDirectCheck(markdown, baseline, options?.eventPage).then(resolve);
      },
    });

    const payload: MarkdownWorkerRequest = {
      id,
      markdown,
      baseline,
      options: { eventPage: options?.eventPage },
    };
    try {
      worker.postMessage(payload);
    } catch {
      pendingWorkerCalls.delete(id);
      clearTimeout(timer);
      workerUnsupported = true;
      teardownWorker(false);
      void runDirectCheck(markdown, baseline, options?.eventPage).then(resolve);
    }
  });
}
