import { parentPort } from 'node:worker_threads';
import { checkCommunityMarkdown } from '@scswiki/shared';
import { siteRenderer } from './site-renderer';
import { checkRendered } from './render-check';
import type { Check } from './markdown-worker';

const port = parentPort!;
const md = await siteRenderer();
function inspect({ markdown, baseline, eventPage, levels }: Check) {
  const shared = checkCommunityMarkdown(markdown, baseline, { eventPage })[0];
  if (shared) return { rule: shared.rule, line: shared.line };
  const rendered = checkRendered(md, markdown, baseline)[0];
  if (rendered)
    return {
      rule: rendered.rule,
      line: Math.max(
        1,
        markdown.slice(0, Math.max(0, markdown.indexOf(rendered.excerpt))).split('\n').length,
      ),
    };
  if (levels) {
    const bad = md
      .parse(markdown, {})
      .find((token) => token.type === 'heading_open' && !levels.includes(token.tag));
    if (bad) return { rule: 'heading', line: (bad.map?.[0] ?? 0) + 1 };
  }
  return null;
}
port.on('message', (check: Check) => {
  try {
    port.postMessage(inspect(check));
  } catch {
    port.postMessage({ rule: 'render-error', line: 1 });
  }
});
port.postMessage('ready');
