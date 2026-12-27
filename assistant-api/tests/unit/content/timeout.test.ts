import { Worker } from 'node:worker_threads';
import { it, expect } from 'vitest';
import { MarkdownWorker, assertMarkdown } from '../../../src/content/markdown-worker';

it('terminates a stuck parser at two seconds, then starts a fresh site renderer for the next text', async () => {
  let spawned = 0;
  let stalled: Worker | undefined;
  const checker = new MarkdownWorker(() => {
    if (++spawned === 1) {
      stalled = new Worker(
        "const {parentPort}=require('node:worker_threads');parentPort.on('message',()=>{for(;;){}});parentPort.postMessage('ready');",
        { eval: true },
      );
      return stalled;
    }
    return new Worker(new URL('../../../src/content/markdown-entry.mjs', import.meta.url), {
      execArgv: [],
    });
  });
  try {
    const input = { markdown: '普通正文', baseline: '', eventPage: false };
    const start = performance.now();
    expect(await checker.check(input)).toEqual({ rule: 'timeout', line: 1 });
    expect(performance.now() - start).toBeGreaterThanOrEqual(1950);
    expect(stalled?.threadId).toBe(-1);
    expect(await checker.check(input)).toBeNull();
    expect(spawned).toBe(2);
    expect(await checker.check({ ...input, markdown: '[x](/%5chost)' })).toBeTruthy();
  } finally {
    await checker.close();
  }
}, 20000);
it.each(['[x](/\\host)', '[x](/%5chost)'])(
  'refuses %s across the worker boundary',
  async (text) => {
    await expect(assertMarkdown(text)).rejects.toMatchObject({ code: 'unsafe_markdown' });
  },
  15000,
);
