import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import katex from 'markdown-it-katex';
import { createMarkdownRenderer, type MarkdownRenderer } from 'vitepress';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkCommunityMarkdown,
  mdInline,
  type MarkdownIssue,
  type MarkdownRule,
} from '../src/community-markdown';
import { randomSource } from './random';

const rulesOf = (issues: MarkdownIssue[]) => [...new Set(issues.map(({ rule }) => rule))];
const check = (text: string) => rulesOf(checkCommunityMarkdown(text));

const attacks: Array<[MarkdownRule, string[]]> = [
  [
    'include',
    [
      '<!-- @include: ../../.env -->',
      '<!--@include:./secret.md-->',
      '<!--   @INCLUDE: /etc/passwd{1,2} -->',
      '```md\n<!-- @include: ../../.env -->\n```',
      '正文 `<!-- @include: x -->` 正文',
      '<!-- @include: x',
    ],
  ],
  [
    'snippet',
    [
      '<<< ./secret.env',
      '<<< @/../.env{1,3}',
      '  <<< /etc/passwd',
      '> <<< ./a',
      '- <<< ./a',
      '1. > * <<< ./a',
      '```\n<<< ./a\n```',
      '    <<< ./a',
      '\t<<<./a',
    ],
  ],
  [
    'html',
    [
      '<script>alert(1)</script>',
      '<script setup>\nimport x from "/x"\n</script>',
      '<style>body{display:none}</style>',
      '<img src=x onerror=alert(1)>',
      '文字 <b onclick="alert(1)">粗体</b>',
      '<iframe src="https://example.com"></iframe>',
      '<svg/onload=alert(1)>',
      '<EventDetails />',
      '<component :is="x" />',
      '<div\nv-html="x">',
      '<!-- 注释 -->',
      '<?php echo 1 ?>',
      '<!DOCTYPE html>',
      '</div>',
      '`一段代码\n<Foo />`',
      '文字 \\<script>alert(1)</script>',
      '&lt;b> 与 &#60;img src=x onerror=alert(1)>',
      '![a<b>c](/a.png)',
    ],
  ],
  [
    'interpolation',
    [
      '{{ 1 + 1 }}',
      '文字 {{constructor.constructor("alert(1)")()}}',
      '# {{ x }}',
      '| a |\n| - |\n| {{ x }} |',
      '&#123;&#123; x }}',
      '`{{ x }}`',
    ],
  ],
  [
    'braces',
    [
      '[x](/a){onclick="alert(1)"}',
      '# 标题 {v-html="x"}',
      '# 标题 {.cls}',
      '**粗体**{style="position:fixed"}',
      '![图](/a.png){onload=alert(1)}',
      '- 列表 {#id onclick=x}',
      '段落\n{.cls}',
      '$x${onclick=1}',
      '集合 {1, 2}',
      '$a$ } 与 { $b$',
    ],
  ],
  [
    'fence-info',
    [
      '```js {v-html="x"}\n1\n```',
      '```vue-vue\n1\n```',
      '```html-vue\n<b/>\n```',
      '```js [<img src=x onerror=1>]\n1\n```',
      '~~~js onclick=1\n1\n~~~',
    ],
  ],
  [
    'container',
    [
      '::: v-pre\n正文\n:::',
      '::: raw\n正文\n:::',
      '::: code-group\n正文\n:::',
      '::: tip <b>标题</b>\n正文\n:::',
      '::: tip {onclick=1}\n正文\n:::',
      '> ::: raw\n> 正文',
    ],
  ],
  ['math-block', ['$$\nx\n\ny\n$$', '$$\nx', '> $$\n> x\n> $$', '$$\n```\nx\n```\n$$']],
  ['fence-boundary', ['```\n:::\n```', '```\n$$\n```', '~~~\n> ::: tip\n~~~']],
  ['ambiguous-code', ['价格 $5 与 `<b>`', '`a\n{b}`', '$ `{x}` $']],
  [
    'link-target',
    [
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](&#106;avascript:alert(1))',
      '[x](java&Tab;script:alert(1))',
      '[x](data:text/html,<b>)',
      '[x](vbscript:msgbox)',
      '[x](http://example.com)',
      '[x](//evil.example)',
      '[x](../secret)',
      '[x](file:///etc/passwd)',
      '[x][r]\n\n[r]: javascript:alert(1)',
      '<javascript:alert(1)>',
      '![x](https://evil.example/a.png)',
      '![x](/../../.env?raw)',
      '![x](/a.png?raw)',
      '![x](//evil.example/a.png)',
      '![x](data:image/svg+xml,x)',
      '![x](./a.png)',
      'http://example.com',
    ],
  ],
  [
    'front-matter',
    [
      '---\nlayout: page\n---\n',
      '---js\n{ a: 1 }\n---',
      '\n\n---\na: 1\n---',
      '\ufeff---\na: 1\n---',
    ],
  ],
  [
    'control-chars',
    ['文字\u202e反转', '零\u0000', '\u2066隔离\u2069', '\u200e', '\u001b[31m', '```\n\u202e\n```'],
  ],
  ['nesting', [`${'>'.repeat(13)} 深`, `${'- '.repeat(13)}深`, `${'> 1. '.repeat(7)}深`]],
];

const harmless = [
  '# 标题\n\n普通段落，包含 **粗体**、*斜体* 和 `代码`。',
  '## 小节 {#custom-id}\n\n正文',
  '- 一\n- 二\n  - 三\n\n1. 甲\n2. 乙',
  '> 引用\n>\n> 第二段',
  '| 列一 | 列二 |\n| --- | --- |\n| 1 | 2 |',
  '[站内](/start/faq#校历) 与 [站外](https://example.com/a?b=1&c=2) 与 [锚点](#top)',
  '<https://example.com/a>',
  '自动链接 https://example.com/a 结束',
  '![截图](/images/a-1.png)',
  '```cpp\nint main() { return a < b ? 1 : 0; }\n```',
  '```js {1,3-4}\nconst a = { b: 1 };\n```',
  '~~~html\n<script>alert(1)</script>\n{{ x }}\n~~~',
  '行内 `{ a: 1 }` 和 `vector<int>` 可以写',
  '行内公式 $a_{1} + \\frac{x}{y}$ 正常',
  '$$\n\\sum_{i=1}^{n} x_{i}\n$$',
  '$$ x^{2} $$',
  '::: tip 提示\n正文\n:::',
  '::: details\n正文\n:::',
  '不等式 a < b，且 c > d',
  '价格是 5 元，& 符号和 100% 都可以',
  '文件名 main.py、版本 3.5',
  '第一段\n\n---\n\n第二段',
  '',
];

describe('checkCommunityMarkdown', () => {
  const cases = attacks.flatMap(([rule, texts]) => texts.map((text) => ({ rule, text })));

  it.each(cases)('$rule: $text', ({ rule, text }) => {
    expect(check(text)).toContain(rule);
    // The same attack in the middle of ordinary text and with Windows line ends.
    if (rule !== 'front-matter') expect(check(`前文\n\n${text}\n\n后文`)).toContain(rule);
    if (rule !== 'front-matter') expect(check(text.replace(/\n/g, '\r\n'))).toContain(rule);
  });

  it.each(harmless)('accepts %j', (text) => expect(checkCommunityMarkdown(text)).toEqual([]));

  it('reports the line and the text of a problem', () => {
    expect(checkCommunityMarkdown('第一行\n\n第三行 {{ x }}')).toContainEqual({
      rule: 'interpolation',
      line: 3,
      excerpt: '第三行 {{ x }}',
    });
  });

  it('forbids raw addresses only on event pages', () => {
    for (const text of [
      '见 https://example.com',
      '见 www.example.com',
      '[官网](https://example.com)',
    ]) {
      expect(check(text)).not.toContain('raw-url');
      expect(rulesOf(checkCommunityMarkdown(text, '', { eventPage: true }))).toContain('raw-url');
    }
  });
});

describe('baseline', () => {
  const baseline = '# 标题\n\n<EventDetails />\n\n正文\n\n<ContentMeta />\n';
  it('lets existing constructs stay, move or go', () => {
    expect(checkCommunityMarkdown(baseline)).not.toEqual([]);
    expect(checkCommunityMarkdown(baseline, baseline)).toEqual([]);
    expect(checkCommunityMarkdown(`${baseline}\n新的一段\n`, baseline)).toEqual([]);
    expect(checkCommunityMarkdown('# 标题\n\n<ContentMeta />\n\n正文\n', baseline)).toEqual([]);
  });
  it('refuses a copy, a change and an addition', () => {
    for (const text of [
      `${baseline}\n<ContentMeta />\n`,
      baseline.replace('<EventDetails />', '<EventDetails onclick="x" />'),
      `${baseline}\n<script>alert(1)</script>\n`,
    ])
      expect(checkCommunityMarkdown(text, baseline)).not.toEqual([]);
  });
});

describe('existing pages', () => {
  const docs = fileURLToPath(new URL('../../../docs/', import.meta.url));
  const pages = readdirSync(docs, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md') && !/^(?:\.vitepress|public|node_modules)\//.test(file))
    .map((file) => ({
      file,
      eventPage: file.startsWith('events/'),
      body: matter(readFileSync(docs + file, 'utf8')).content,
    }));

  it('pass with themselves as baseline, also after a harmless addition', () => {
    expect(pages.length).toBeGreaterThan(130);
    const failed = pages.filter(
      ({ body, eventPage }) =>
        checkCommunityMarkdown(body, body, { eventPage }).length > 0 ||
        checkCommunityMarkdown(`${body}\n\n新增一段普通说明。\n`, body, { eventPage }).length > 0,
    );
    expect(failed.map(({ file }) => file)).toEqual([]);
  });

  it('do not hide an attack that is added to them', () => {
    const missed = pages.filter(
      ({ body, eventPage }) =>
        !rulesOf(
          checkCommunityMarkdown(`${body}\n\n[x](/a){onclick="alert(1)"}\n`, body, { eventPage }),
        ).includes('braces'),
    );
    expect(missed.map(({ file }) => file)).toEqual([]);
  });
});

// Processor time, so that other suites competing for the machine do not count.
function cpuMilliseconds(work: () => unknown) {
  const started = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(started);
  return (user + system) / 1_000;
}

describe('hostile input', () => {
  it.each([
    ['backticks', '`'.repeat(100_000)],
    ['quotes', '> '.repeat(50_000)],
    ['brackets', '['.repeat(100_000)],
    ['emphasis', '*a '.repeat(33_000)],
    ['open math', '$a'.repeat(50_000)],
    ['risky spans', Array.from({ length: 12_000 }, (_, i) => `\`{${i}`).join('\n')],
    ['includes', '<!-- @include'.repeat(7_000)],
    ['closing braces', '}'.repeat(100_000)],
  ])('100,000 characters of %s finish quickly', (_name, text) => {
    expect(cpuMilliseconds(() => checkCommunityMarkdown(text))).toBeLessThan(2_000);
  });
});

// These inputs take quadratic time in some expressions of the check (about 6 s and more at 100,000
// characters), which is why the server runs it under a time limit (F4.6). 10,000 must stay fast.
describe('hostile input with quadratic cost', () => {
  it.each([
    ['spaces in a heading', `# a${' '.repeat(10_000)}{`],
    ['leading spaces', `${' '.repeat(10_000)}x`],
    ['list markers', `${'+-'.repeat(5_000)}x`],
    ['spaces after a container', `::: tip${' '.repeat(10_000)}<`],
    ['control characters', '\u200e\n'.repeat(5_000)],
  ])('10,000 characters of %s finish quickly', (_name, text) => {
    expect(cpuMilliseconds(() => checkCommunityMarkdown(text))).toBeLessThan(2_000);
  });
});

// Accepted random text is rendered by the site's own parser. The deciding check with a complete
// attribute list is checkRendered on the server; this one guards the rules of the shared check.
// One known gap is left to checkRendered: '[x](/\\host)' passes here, because this parser encodes the
// backslash, while the renderer of VitePress decodes it again.
describe('random text', () => {
  let md: MarkdownRenderer;
  beforeAll(async () => {
    md = await createMarkdownRenderer(
      '/nowhere',
      {
        config: (parser) => void parser.use(katex, { throwOnError: false }),
        highlight: (code) => `<pre v-pre><code>${parser(code)}</code></pre>`,
      },
      '/',
    );
    function parser(code: string) {
      return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
  });

  const dangerous = (text: string) => {
    const env = {
      path: '/nowhere/a.md',
      realPath: '/nowhere/a.md',
      relativePath: 'a.md',
      cleanUrls: true,
    };
    const tokens = md.parse(text, env);
    if (tokens.some((token) => 'src' in token && token.src)) return 'file';
    const html = md.renderer
      .render(tokens, md.options, env)
      .replace(/<pre[^<>]*\bv-pre\b[^<>]*>[\s\S]*?<\/pre>/g, '')
      .replace(/<code v-pre>[\s\S]*?<\/code>/g, '');
    if (html.includes('{{')) return 'interpolation';
    if (/<(?:script|style|iframe|img(?![^>]*\ssrc="\/[a-z])|b[\s>]|Foo|template)/i.test(html))
      return 'tag';
    const open = [...html.matchAll(/<[a-z][^\s/>]*((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)];
    if (
      open.some(([, list]) =>
        /\s(?:on\w+|v-(?!pre\b)[\w:-]+|[:@][\w-]+)\s*=/i.test(list!.replace(/"[^"]*"/g, '""')),
      )
    )
      return 'attribute';
    return /href="\s*(?:javascript|data|vbscript):|href="\/[/\\]/i.test(html) ? 'link' : null;
  };

  it('recognises danger in unchecked text', () => {
    expect(dangerous('<<< ./secret')).toBe('file');
    expect(dangerous('{{ x }}')).toBe('interpolation');
    expect(dangerous('<script>1</script>')).toBe('tag');
    expect(dangerous('[x](/a){onclick="x"}')).toBe('attribute');
    expect(dangerous('[x](/\\evil.example)')).toBe('link');
    expect(dangerous('普通 `{ x }` 文字与 [链接](/start/faq)')).toBeNull();
  });

  it('is never dangerous once accepted, and is its own baseline', () => {
    const { text } = randomSource(6);
    const pieces = [
      ...'a1 \n`$*_~#>-|[]()!{}<:="\\&'.split(''),
      ...['\n\n', '{{', '}}', '```', '~~~', '$$', ':::', '<<< ', '<b>', '<Foo/>', '<!--', '-->'],
      ...[
        '](/a)',
        '![',
        '](/a.png)',
        '{onclick=1}',
        '{.a}',
        '`{x}`',
        '$x$',
        '$x_{1}$',
        '\n- ',
        '\n> ',
      ],
      ...[
        '::: tip\n',
        '\n:::\n',
        '\n```\n',
        '\n```js\n',
        '&lt;',
        '&#123;',
        '正文',
        ' 正文 ',
        '\n# ',
        '\n    ',
      ],
    ];
    let accepted = 0;
    for (let round = 0; round < 6_000; round += 1) {
      const input = text(pieces, 12);
      const issues = checkCommunityMarkdown(input);
      const lines = input.split('\n').length;
      expect(
        issues.every(({ line }) => line >= 1 && line <= lines),
        JSON.stringify(input),
      ).toBe(true);
      expect(checkCommunityMarkdown(input, input), JSON.stringify(input)).toEqual([]);
      if (issues.length > 0) continue;
      accepted += 1;
      expect(dangerous(input), JSON.stringify(input)).toBeNull();
    }
    expect(accepted).toBeGreaterThan(500);
  });
});

describe('mdInline', () => {
  it('escapes everything that could start markup and joins lines', () => {
    expect(mdInline('  a\n b ')).toBe('a b');
    expect(mdInline('[x](y) <b> {c} `d` *e* _f_ $g$ &h; !i |j| ~k~ \\')).toBe(
      '\\[x\\](y) \\<b\\> \\{c\\} \\`d\\` \\*e\\* \\_f\\_ \\$g\\$ \\&h; \\!i \\|j\\| \\~k\\~ \\\\',
    );
    expect(mdInline('1. 开头')).toBe('1\\. 开头');
    expect(mdInline('# 标题')).toBe('\\# 标题');
    expect(mdInline('--- 分隔')).toBe('\\--- 分隔');
    expect(mdInline('::: tip')).toBe('\\::: tip');
    expect(mdInline('Web 前端 3.5 版')).toBe('Web 前端 3.5 版');
  });

  it('gives text that the check accepts, whatever the field contains', () => {
    const { text } = randomSource(7);
    const pieces = 'a1 #+-=:.)(![]*_`$~|\\<>{}&"\'正文'.split('');
    for (let round = 0; round < 3_000; round += 1) {
      const input = text(pieces, 16);
      const issues = checkCommunityMarkdown(`- ${mdInline(input)}`);
      const unexpected = issues.filter(
        ({ rule }) => !['braces', 'interpolation', 'html'].includes(rule),
      );
      expect(unexpected, JSON.stringify(input)).toEqual([]);
    }
  });
});
