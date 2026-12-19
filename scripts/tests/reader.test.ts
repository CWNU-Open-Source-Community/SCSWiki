import { readFileSync, readdirSync } from 'node:fs';
import { createMarkdownRenderer } from 'vitepress';
import { describe, expect, it } from 'vitest';
import { resolveInternalLink } from '../check-internal-links';

describe('faculty directories', () => {
  it('opens the right biography for both on-page and cross-page faculty cards', async () => {
    const md = await createMarkdownRenderer(process.cwd());
    const articles = new Map<string, string>();
    for (const file of readdirSync('docs/teacher').filter((name) => name.endsWith('.md'))) {
      const path = '/teacher/' + file.slice(0, -3);
      articles.set(path, readFileSync('docs' + path + '.md', 'utf8'));
    }

    const headings = new Map<string, string>();
    for (const [path, article] of articles) {
      headings.set(path, md.render((article.match(/^#{1,4} .+$/gm) ?? []).join('\n')));
    }

    let cards = 0;
    for (const [path, article] of articles) {
      for (const [tag, page, id] of article.matchAll(
        /<a class="teacher-card is-ready" href="([^"#]*)#([^"]+)"/g,
      )) {
        expect(headings.get(page || path), tag).toContain('id="' + id + '"');
        cards++;
      }
    }
    expect(cards).toBeGreaterThan(0);
  });

  it('keeps the role separated from the name in links with full-width parentheses', () => {
    const from = 'docs/teacher/ssds.md';
    expect(resolveInternalLink(from, '/teacher/jys#刘晓锋-主任').ok).toBe(true);
    expect(resolveInternalLink(from, '/teacher/jys#刘晓锋主任').ok).toBe(false);
  });
});
