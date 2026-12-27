import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

export type MarkdownRule =
  | 'include' // <!-- @include: file -->
  | 'snippet' // <<< file
  | 'html' // raw HTML, comments, Vue components, or text that VitePress could parse as a tag
  | 'interpolation' // {{ … }}
  | 'braces' // attribute syntax {…} outside code and plain math
  | 'fence-info'
  | 'container'
  | 'math-block' // $$ block that is unclosed, nested, has a blank line, or holds a fence
  | 'fence-boundary' // fence holding a line that starts with ::: or $$
  | 'ambiguous-code' // code span with <, { or } that another parser could split
  | 'link-target'
  | 'front-matter'
  | 'control-chars'
  | 'nesting' // more than 12 quote or list levels
  | 'raw-url'; // event pages only
export type MarkdownIssue = { rule: MarkdownRule; line: number; excerpt: string };

const parser = new MarkdownIt({ html: true, linkify: true });
parser.linkify.set({ fuzzyLink: false });
parser.validateLink = () => true; // unsafe targets must become tokens, so that they are reported

// Plugins can make any line the start of a block, so <<< is refused after any mix of quote, list and
// indent markers, inside fences too: a container or math block can end a fence early for the site build.
const maxRiskySpans = 50; // per paragraph with line breaks; keeps the check linear
const snippetLine = /^[\s>*+\-\d.)]*<<</;
// VitePress lets a component or tag at the start of a line interrupt a paragraph, even inside a code span.
const tagLine = /^[\s>*+\-\d.)]*<(?!https:\/\/)[a-z/!?]/i;
const includePattern = /<!--\s*@include[^\n]*/gi;
const tagLike = /<[a-z/!?$]/i; // '<$x$b' could join to a tag once the math is removed
const fenceInfo = /^(?!\S*-vue\b)[a-z0-9+#-]{0,20}(?: ?\{[0-9,-]+\})?$/i; // '-vue' fences are interpolated
const containerLine = /^[\s>*+-]*:{3,}[ \t]*(.*)$/;
const controlChars =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const headingId = /\s*\{#[\p{L}\p{N}_-]+\}\s*$/u;
const math = /\$\$[^$\uFFFC]+\$\$|\$(?!\s)[^$\n\uFFFC]*[^\s$\uFFFC]\$(?!\d)/g;
const simpleMath = /(?<!\$)\$(?![\s$])[^$\n\uFFFC]*[^\s$\uFFFC]\$(?![\d$])/g;
const unsafeMath =
  /["'`<>@]|\{\s*[.#:]|\{\{|\}\}|(?:^|[\s{])(?:on\w+|v-[\w:.-]+|style|src\w*|href|is|ref|key|slot)\s*=/i;

function isSafeTarget(href: string, image: boolean) {
  // Vite resolves image paths at build time: '/../x?raw' would inline a file.
  if (image) return /^\/(?!\/)[a-z0-9/_-]+\.(?:png|jpe?g|webp|gif|svg)$/i.test(href);
  if (/^\/(?![/\\])/.test(href)) return true;
  return href.startsWith('#') || /^https:\/\/[^\s/\\]/i.test(href);
}

function isBalanced(text: string) {
  let depth = 0;
  for (const char of text) {
    if (char === '{') depth += 1;
    if (char === '}' && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

// Text of an inline token without code spans. Links and images become a barrier character, so a brace
// group next to them can never be mistaken for math.
function proseOf(children: Token[]) {
  return children
    .map((token) => {
      if (token.type === 'softbreak' || token.type === 'hardbreak') return '\n';
      if (/^(?:em|strong|s)_(?:open|close)$/.test(token.type)) return '';
      return token.type === 'text' || token.type === 'text_special' ? token.content : '\uFFFC';
    })
    .join('');
}

function collect(markdown: string, options: { eventPage?: boolean }): MarkdownIssue[] {
  const source = markdown.replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const issues: MarkdownIssue[] = [];
  const add = (rule: MarkdownRule, line: number, excerpt: string) =>
    issues.push({ rule, line: line + 1, excerpt: excerpt.trim() });
  const lineAt = (offset: number) => source.slice(0, offset).split('\n').length - 1;

  // VitePress expands includes before parsing, so fences give no protection.
  for (const match of source.matchAll(includePattern))
    add('include', lineAt(match.index), match[0]);
  for (const match of source.matchAll(controlChars)) {
    add('control-chars', lineAt(match.index), `U+${match[0].charCodeAt(0).toString(16)}`);
  }
  // gray-matter also accepts '---js' and would evaluate the block.
  if (/^\uFEFF?\s*---/.test(source))
    add('front-matter', 0, lines.find((text) => text.trim()) ?? '');

  // Deep nesting makes any Markdown parser slow; refuse it before parsing.
  const deep = lines.findIndex(
    (text) => (/^[\s>*+\-\d.)]*/.exec(text)![0].match(/>|[-*+]\s|\d[.)]\s/g)?.length ?? 0) > 12,
  );
  if (deep >= 0) {
    add('nesting', deep, lines[deep]!.slice(0, 80));
    return issues;
  }

  const fencedLines = scan(source, lines, add);
  // The KaTeX plugin reads from a leading $$ to the next line ending in $$, across fences and blank
  // lines. Only blocks that both parsers delimit the same way are accepted.
  for (let line = 0; line < lines.length; line += 1) {
    const opening = fencedLines.has(line)
      ? null
      : /^[\s>*+-]*(?:\d+[.)]\s+)?[\s>*+-]*\$\$(.*)$/.exec(lines[line]!);
    if (!opening) continue;
    if (!/^ {0,3}\$\$/.test(lines[line]!)) add('math-block', line, lines[line]!);
    if (opening[1]!.trim().endsWith('$$')) continue;
    const first = line;
    do line += 1;
    while (
      line < lines.length &&
      lines[line]!.trim() &&
      !/`{3}|~{3}/.test(lines[line]!) &&
      !lines[line]!.trim().endsWith('$$')
    );
    if (!lines[line]?.trim().endsWith('$$')) add('math-block', first, lines[first]!);
  }
  lines.forEach((text, line) => {
    if (snippetLine.test(text)) add('snippet', line, text);
    if (fencedLines.has(line)) {
      if (/^[\s>*+\-\d.)]*(?::{3}|\$\$)/.test(text)) add('fence-boundary', line, text);
      return;
    }
    if (tagLine.test(text)) add('html', line, text);
    const container = containerLine.exec(text);
    if (
      container &&
      !/^(?:(?:tip|info|warning|danger|details)(?:[ \t]+[^<>{}[\]`]*)?)?$/.test(
        container[1]!.trim(),
      )
    ) {
      add('container', line, text);
    }
    if (options.eventPage && /https?:\/\/|\bwww\./i.test(text)) add('raw-url', line, text);
  });
  return issues;
}

function scan(
  source: string,
  lines: string[],
  add: (rule: MarkdownRule, line: number, excerpt: string) => void,
) {
  const tokens = parser.parse(source, {});
  const fenced = new Set<number>();
  for (const token of tokens) {
    if (token.type === 'fence' && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) fenced.add(line);
    }
  }
  lines.forEach((text, line) => {
    if (fenced.has(line)) return;
    if (/\{\{|\}\}/.test(text)) add('interpolation', line, text);
  });

  tokens.forEach((token, index) => {
    const line = token.map?.[0] ?? 0;
    if (token.type === 'html_block') add('html', line, token.content);
    if (token.type === 'fence' && !fenceInfo.test(token.info.trim()))
      add('fence-info', line, token.info);
    if (token.type !== 'inline') return;
    const children = token.children ?? [];
    for (const child of children) {
      if (child.type === 'html_inline') add('html', line, child.content);
      const target = child.attrGet('href') ?? child.attrGet('src');
      if (target !== null && !isSafeTarget(target, child.type === 'image'))
        add('link-target', line, target);
      if (child.type === 'image' && /[<>{}]/.test(child.content)) add('html', line, child.content);
    }
    // markdown-it-katex prints math it cannot parse without escaping it, an open $ wins over a later
    // backtick, and a $$ line ends a paragraph. A risky code span must therefore stay on one line and
    // may only follow complete $…$ pairs.
    const risky = new Map<string, number>();
    let lastRisky = -1;
    children.forEach((child, at) => {
      if (child.type !== 'code_inline' || !/[<{}]/.test(child.content)) return;
      risky.set(child.content, (risky.get(child.content) ?? 0) + 1);
      lastRisky = at;
    });
    if (lastRisky >= 0) {
      const isOpen = proseOf(children.slice(0, lastRisky)).replace(simpleMath, '').includes('$');
      const isSplit =
        token.content.includes('\n') && risky.size > maxRiskySpans
          ? true
          : token.content.includes('\n') &&
            [...risky].some(([code, count]) => {
              const found = token.content
                .split('\n')
                .reduce((sum, row) => sum + row.split(code).length - 1, 0);
              return found < count;
            });
      if (isOpen || isSplit) add('ambiguous-code', line, token.content);
    }
    const isHeading = tokens[index - 1]?.type === 'heading_open';
    const prose = isHeading ? proseOf(children).replace(headingId, '') : proseOf(children);
    // Excerpts are the whole paragraph: with a baseline, any change inside it is reported.
    if (tagLike.test(prose)) add('html', line, token.content);
    if (/\{\{|\}\}/.test(prose)) add('interpolation', line, token.content);
    const withoutMath = prose.replace(math, (part) =>
      unsafeMath.test(part) || !isBalanced(part) ? part : ' ',
    );
    if (/[{}]/.test(withoutMath)) add('braces', line, token.content);
  });
  return fenced;
}

// With a baseline, constructs that already exist in it may stay or be removed, never added or changed.
export function checkCommunityMarkdown(
  markdown: string,
  baseline = '',
  options: { eventPage?: boolean } = {},
): MarkdownIssue[] {
  const keyOf = (issue: MarkdownIssue) => `${issue.rule}\u0000${issue.excerpt}`;
  const allowed = new Map<string, number>();
  for (const issue of baseline ? collect(baseline, options) : []) {
    allowed.set(keyOf(issue), (allowed.get(keyOf(issue)) ?? 0) + 1);
  }
  return collect(markdown, options).filter((issue) => {
    const left = allowed.get(keyOf(issue)) ?? 0;
    if (left > 0) allowed.set(keyOf(issue), left - 1);
    return left === 0;
  });
}

// Every mutator uses this for a plain field placed in Markdown. line() in B3.3 already rejects
// line breaks, angle brackets, braces and backticks; escaping them again keeps the two layers independent.
export function mdInline(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>{}|~$&!]/g, '\\$&')
    .replace(/^(\d+)([.)])(?=\s)/, '$1\\$2')
    .replace(/^([#+=:-])/, '\\$1');
}
