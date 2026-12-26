import { Worker } from 'node:worker_threads';
import { pagePathOf, type SubmissionPayload } from '@scswiki/shared';
import { fail } from '../http/errors';
import { splitPage } from './front-matter';

export type Check = { markdown: string; baseline: string; eventPage: boolean; levels?: string[] };
type Problem = { rule: string; line: number };

function spawnWorker() {
  return new Worker(new URL('./markdown-entry.mjs', import.meta.url), { execArgv: [] });
}

// Only one text at a time. A timeout kills the isolate, never the HTTP process.
// Startup includes VitePress initialization and has its own bounded watchdog.
export class MarkdownWorker {
  private worker?: Worker;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly spawn: () => Worker = spawnWorker) {}
  check(text: Check): Promise<Problem | null> {
    const next = this.queue.then(() => this.run(text));
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async run(text: Check): Promise<Problem | null> {
    try {
      if (!this.worker) {
        const worker = (this.worker = this.spawn());
        worker.once('exit', () => {
          if (this.worker === worker) this.worker = undefined;
        });
        worker.on('error', () => {
          if (this.worker === worker) this.worker = undefined;
        });
        await this.receive(worker, 12000);
      }
      const worker = this.worker;
      worker.ref();
      const reply = this.receive<Problem | null>(worker, 2000);
      worker.postMessage(text);
      return await reply;
    } catch (error) {
      await this.close();
      return { rule: error === 'timeout' ? 'timeout' : 'render-error', line: 1 };
    } finally {
      this.worker?.unref();
    }
  }
  private receive<T>(worker: Worker, ms: number) {
    return new Promise<T>((resolve, reject) => {
      function clean() {
        clearTimeout(timer);
        worker.off('message', accept);
        worker.off('error', stop);
        worker.off('exit', stop);
      }
      function stop(reason: unknown) {
        clean();
        reject(reason);
      }
      function accept(value: T) {
        clean();
        resolve(value);
      }
      const timer = setTimeout(() => stop('timeout'), ms);
      worker.once('message', accept);
      worker.once('error', stop);
      worker.once('exit', stop);
    });
  }
  async close() {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
  }
}

const renderer = new MarkdownWorker();
export async function assertMarkdown(
  markdown: string,
  baseline = '',
  eventPage = false,
  levels?: string[],
) {
  const issue = await renderer.check({ markdown, baseline, eventPage, levels });
  if (issue) fail('unsafe_markdown', '正文包含不允许的 Markdown 语法', issue);
}
export async function assertPayload(
  payload: SubmissionPayload,
  baseBody = '',
  resolution?: unknown,
) {
  const event = pagePathOf(payload).startsWith('/events/');
  switch (payload.type) {
    case 'event_entry':
      await assertMarkdown(payload.body, '', true, ['h2', 'h3']);
      break;
    case 'faq_guide':
      if (payload.kind === 'faq') await assertMarkdown(payload.answer, '', false, ['h3']);
      else await assertMarkdown(payload.body, '', false, ['h2', 'h3']);
      break;
    case 'page_revision':
      await assertMarkdown(payload.proposedBody, baseBody, event);
      break;
    case 'quick_fix':
      if (payload.replacement !== undefined) await assertMarkdown(payload.replacement, '', event);
      break;
  }
  if (resolution && typeof resolution === 'object') {
    if ('resolvedBody' in resolution && typeof resolution.resolvedBody === 'string') {
      const current =
        'againstBody' in resolution && typeof resolution.againstBody === 'string'
          ? resolution.againstBody
          : baseBody;
      await assertMarkdown(resolution.resolvedBody, current, event);
    }
    if ('resolvedReplacement' in resolution && typeof resolution.resolvedReplacement === 'string')
      await assertMarkdown(resolution.resolvedReplacement, '', event);
  }
}

export async function assertPage(source: string, baseSource: string | null, pagePath: string) {
  const event = pagePath.startsWith('/events/');
  const template = event
    ? '# 活动\n\n说明\n\n主办方：学校\n\n<EventDetails />\n\n介绍\n\n## 当届信息与资料核对\n\n核对\n\n## 参考资料名称\n\n- 名称\n\n<ContentMeta />'
    : '<ContentMeta />\n\n# 指南\n\n正文';
  await assertMarkdown(
    splitPage(source).body,
    baseSource ? splitPage(baseSource).body : template,
    event,
  );
}
