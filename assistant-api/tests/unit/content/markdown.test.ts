import { readFile } from 'node:fs/promises';
import fg from 'fast-glob';
import { beforeAll, expect, it } from 'vitest';
import { checkCommunityMarkdown } from '@scswiki/shared';
import { randomSource } from '../../../../packages/shared/test/random';
import { splitPage } from '../../../src/content/front-matter';
import { siteRenderer } from '../../../src/content/site-renderer';
import { checkRendered } from '../../../src/content/render-check';

let md: Awaited<ReturnType<typeof siteRenderer>>;
beforeAll(async () => {
  md = await siteRenderer();
});
it.each([
  '[x](/\\host)',
  '[x](/%5chost)',
  '[x](/%5Chost)',
  '[x](/%2fhost)',
  '[x](/%255chost)',
  '![x](/../private.png?raw)',
  '![x](//host/x.jpg)',
  '![x](https://example.org/image.png)',
  '<script>1</script>',
  '{{ value }}',
  '[x](/a){onclick="alert(1)"}',
  '# 标题 {v-html="x"}',
  '<<< ./private',
  '<!-- @include: ./private -->',
  '<Foo />',
  '---js\n1\n---',
  '# 同名 {#a}\n# 重复 {#a}',
])('rejects unsafe render %s', (value) => expect(checkRendered(md, value)).not.toEqual([]));

it('accepts safe Markdown, math and existing components only within the baseline', () => {
  for (const value of [
    '![图](/img/demo.png)',
    '[站内链接](/start/faq)',
    '[链接](https://example.org/a)',
    '## 正文\n\n$x_{1}$',
    '~~~js\nvalue < 1\n~~~',
    '::: tip\n正文\n:::',
  ]) {
    expect(checkRendered(md, value), value).toEqual([]);
  }
  const base = '<ContentMeta />\n\n# 原文';
  expect(checkRendered(md, base + '修订', base)).toEqual([]);
  expect(checkRendered(md, base + '\n\n<ContentMeta />', base)).not.toEqual([]);
});
it('checks every existing page with its own baseline', async () => {
  const files = await fg(['docs/**/*.md', '!docs/public/**']);
  expect(files.length).toBeGreaterThan(100);
  for (const file of files) {
    const { body } = splitPage(await readFile(file, 'utf8'));
    expect(checkRendered(md, body, body), file).toEqual([]);
  }
}, 30000);

it('fuzzes 40,000 deterministic combinations through the site parser', () => {
  const { text } = randomSource(2026122602);
  const tokens = [
    ...' a\n"\x60$~!<>{}[]()\\',
    '正文',
    '## 标题\n',
    '::: tip\n',
    '\n:::\n',
    '\n$$\n',
    '$x$',
    '~~~js\n',
    '\n~~~\n',
    '\n' + '\x60'.repeat(3) + '\n',
    '\n> ',
    '\n- ',
    '[a](/x)',
    '[a](/%5chost)',
    '{{',
    '}}',
    '<Foo/>',
    '<img src=x onerror=1>',
    '{onclick="x"}',
    '{v-html="x"}',
    '![](/a.png)',
    '![](/a.png?raw)',
    '![](/../a.png)',
    '<<< ./never',
    '<!-- @include: x -->',
  ];
  let accepted = 0;
  for (let i = 0; i < 40000; i++) {
    const input = text(tokens, 15);
    const problems = checkRendered(md, input);
    if (problems.length || checkCommunityMarkdown(input).length) continue;
    accepted++;
    const env = {
      path: '/nowhere/a.md',
      realPath: '/nowhere/a.md',
      relativePath: 'a.md',
      cleanUrls: true,
    };
    const parsed = md.parse(input, env);
    if (parsed.some((token) => 'src' in token)) throw Error(input);
    const html = md.renderer
      .render(parsed, md.options, env)
      .replace(/<pre[^<>]*\bv-pre\b[^<>]*>[\s\S]*?<\/pre>/g, '')
      .replace(/<code v-pre>[\s\S]*?<\/code>/g, '');
    if (/\{\{|<(?:script|style|iframe|Foo|template)\b|href="\/[/\\]/i.test(html))
      throw Error(input);
    for (const tag of html.matchAll(/<[a-z][^\s/>]*((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
      if (/\s(?:on\w+|v-(?!pre\b)[\w:-]+|[:@][\w-]+)\s*=/i.test(tag[1].replace(/"[^"]*"/g, '""')))
        throw Error(input);
      if (
        /^<img\b/.test(tag[0]) &&
        !/\bsrc="\/(?!\/)[a-z0-9/_-]+\.(?:png|jpe?g|webp|gif|svg)"/i.test(tag[1])
      )
        throw Error(input);
    }
  }
  expect(accepted).toBeGreaterThan(2000);
}, 60000);
