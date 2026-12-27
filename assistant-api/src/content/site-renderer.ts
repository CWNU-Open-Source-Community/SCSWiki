import { resolve } from 'node:path';
import { createMarkdownRenderer } from 'vitepress';
import config from '../../../docs/.vitepress/config';

export function siteRenderer() {
  return createMarkdownRenderer(
    resolve('docs'),
    {
      ...config.markdown,
      highlight(code: string) {
        const escaped = code
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;');
        return '<pre v-pre><code>' + escaped + '</code></pre>';
      },
    },
    '/',
  );
}
