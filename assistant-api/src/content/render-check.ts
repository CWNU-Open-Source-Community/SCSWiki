import type { MarkdownRenderer } from 'vitepress';

type SiteToken = ReturnType<MarkdownRenderer['parse']>[number] & { src?: unknown };
export type RenderIssue = { rule: string; excerpt: string };

const plainAttributes = new Set([
  'id',
  'class',
  'title',
  'alt',
  'start',
  'tabindex',
  'target',
  'rel',
  'aria-hidden',
  'aria-label',
  'dir',
]);
// Tags that the renderer itself writes; svg covers KaTeX and alert icons.
const plainTags = new Set(
  (
    'h1 h2 h3 h4 h5 h6 p a em strong s code pre div span ul ol li blockquote table thead tbody tr th td ' +
    'img br hr button details summary math semantics annotation svg path line'
  ).split(' '),
);
const imagePath = /^\/(?!\/)[a-z0-9/_-]+\.(?:png|jpe?g|webp|gif|svg)$/i;
const linkTarget = /^(?:https:\/\/[^\s/\\]|\/(?![/\\])|#)/i;

// Markdown-it percent-encodes a literal backslash. Reject authority prefixes before
// and after decoding so a downstream URL normalizer cannot turn them into '//host'.
function validLink(value: string) {
  if (!linkTarget.test(value)) return false;
  const decoded = value
    .replace(/%(?:25)*(2f|5c|0a|0d|09)/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/[\t\r\n]/g, '');
  return linkTarget.test(decoded);
}

function isPlainAttribute(tag: string, name: string, value: string) {
  if (plainAttributes.has(name)) return true;
  if (name === 'href') return tag === 'a' && validLink(value);
  if (name === 'src') return tag === 'img' && imagePath.test(value);
  if (name === 'style')
    return /^[\w\s:;.,#%()+-]*$/.test(value) && !/url|expression|position:\s*fixed/i.test(value);
  if (name === 'v-pre' || name === 'loading') return true;
  return (
    /^m[a-z]+$|^(?:math|svg|path|line|annotation)$/.test(tag) &&
    /^[a-z][a-z0-9-]*$/i.test(name) &&
    !/^(?:on|v-|xlink)/i.test(name)
  );
}

function inspectTokens(tokens: SiteToken[], add: (rule: string, excerpt: string) => void) {
  for (const token of tokens) {
    if (token.type === 'link_open') {
      const href = token.attrGet('href');
      if (href && !validLink(href)) add('link-target', href);
    }
    if (token.src !== undefined) add('snippet', JSON.stringify(token.src));
    const isEntity = /^&[#\w]+;$/.test(token.content); // the renderer adds &ZeroWidthSpace; to headings
    if (/^html_/.test(token.type) && !isEntity) add('html', token.content.trim());
    if (/^math/.test(token.type) && /[<>]|\{\{|\}\}/.test(token.content))
      add('math', token.content.trim());
    if (
      token.type === 'fence' &&
      /[<>{}'"=].*[a-z@:]|-vue\b/i.test(token.info.replace(/\{[0-9,-]+\}/, ''))
    )
      add('fence-info', token.info);
    if (!/^(?:fence|inline|html_)/.test(token.type) && /\{\{/.test(token.content))
      add('interpolation', token.content);
    if (token.children) inspectTokens(token.children as SiteToken[], add);
  }
}

// HTML is read as the Vue compiler reads it: a tag starts at '<' plus a letter, quotes hide '>'.
function inspectHtml(html: string, add: (rule: string, excerpt: string) => void) {
  const live = html.replace(/<pre[^<>]*\bv-pre\b[^<>]*>[\s\S]*?<\/pre>/g, '<pre></pre>');
  if (/\{\{/.test(live.replace(/<code v-pre>[\s\S]*?<\/code>/g, '')))
    add('interpolation', live.slice(live.indexOf('{{'), live.indexOf('{{') + 80));
  for (const match of live.matchAll(/<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>?/gi)) {
    const tag = match[1]!;
    if (!plainTags.has(tag) && !/^m[a-z]+$/.test(tag)) add('tag', match[0]);
    for (const part of match[2]!.matchAll(
      /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
    )) {
      const value = part[2] ?? part[3] ?? part[4] ?? '';
      if (!isPlainAttribute(tag, part[1]!, value)) add('attribute', `${tag} ${part[0]}`);
    }
  }
}

function collectRendered(md: MarkdownRenderer, markdown: string): RenderIssue[] {
  const issues: RenderIssue[] = [];
  const add = (rule: string, excerpt: string) => issues.push({ rule, excerpt });
  const env = {
    path: '/nowhere/page.md',
    realPath: '/nowhere/page.md',
    relativePath: 'page.md',
    cleanUrls: true,
    includes: [],
  };
  // Both are handled before the parser runs, so tokens cannot show them.
  for (const match of markdown.matchAll(/<!--\s*@include[^\n]*/gi)) add('include', match[0]);
  if (/^\uFEFF?\s*---/.test(markdown)) add('front-matter', markdown.trimStart().split('\n')[0]!);
  if (issues.length > 0) return issues;
  const tokens = md.parse(markdown, env) as SiteToken[];
  inspectTokens(tokens, add);
  // Rendering a snippet would read the file, so stop here.
  if (issues.some((issue) => issue.rule === 'snippet')) return issues;
  inspectHtml(md.renderer.render(tokens, md.options, env), add);
  return issues;
}

// Returns what the new text adds compared with the baseline. Anything that cannot be rendered is refused.
export function checkRendered(
  md: MarkdownRenderer,
  markdown: string,
  baseline = '',
): RenderIssue[] {
  try {
    const left = new Map<string, number>();
    const keyOf = (issue: RenderIssue) => `${issue.rule}\u0000${issue.excerpt}`;
    for (const issue of baseline ? collectRendered(md, baseline) : []) {
      left.set(keyOf(issue), (left.get(keyOf(issue)) ?? 0) + 1);
    }
    return collectRendered(md, markdown).filter((issue) => {
      const count = left.get(keyOf(issue)) ?? 0;
      if (count > 0) left.set(keyOf(issue), count - 1);
      return count === 0;
    });
  } catch (error) {
    return [{ rule: 'render-error', excerpt: error instanceof Error ? error.message : 'unknown' }];
  }
}
