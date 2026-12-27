const latexTextMacroPattern =
  /\\(?:text|textbf|textit|textrm|texttt|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\s*\{([^{}]*)\}/g;

const latexSymbolRules: ReadonlyArray<readonly [RegExp, string]> = [
  [/[ \t]*\\(?:sim|approx)(?![a-zA-Z])[ \t]*/g, '~'],
  [/(?<=\S)\\times(?![a-zA-Z])[ \t]?|\\times(?![a-zA-Z])/g, '×'],
  [/(?<=\S)\\div(?![a-zA-Z])[ \t]?|\\div(?![a-zA-Z])/g, '÷'],
  [/(?<=\S)\\(?:leq|le)(?![a-zA-Z])[ \t]?|\\(?:leq|le)(?![a-zA-Z])/g, '≤'],
  [/(?<=\S)\\(?:geq|ge)(?![a-zA-Z])[ \t]?|\\(?:geq|ge)(?![a-zA-Z])/g, '≥'],
  [/(?<=\S)\\(?:neq|ne)(?![a-zA-Z])[ \t]?|\\(?:neq|ne)(?![a-zA-Z])/g, '≠'],
  [/(?<=\S)\\pm(?![a-zA-Z])[ \t]?|\\pm(?![a-zA-Z])/g, '±'],
  [/(?<=\S)\\(?:rightarrow|to)(?![a-zA-Z])[ \t]?|\\(?:rightarrow|to)(?![a-zA-Z])/g, '→'],
  [/(?<=\S)\\leftarrow(?![a-zA-Z])[ \t]?|\\leftarrow(?![a-zA-Z])/g, '←'],
  [/(?<=\S)\\Rightarrow(?![a-zA-Z])[ \t]?|\\Rightarrow(?![a-zA-Z])/g, '⇒'],
  [/(?<=\S)\\(?:Leftrightarrow|iff)(?![a-zA-Z])[ \t]?|\\(?:Leftrightarrow|iff)(?![a-zA-Z])/g, '⇔'],
  [/(?<=\S)\\lt(?![a-zA-Z])[ \t]?|\\lt(?![a-zA-Z])/g, '<'],
  [/(?<=\S)\\gt(?![a-zA-Z])[ \t]?|\\gt(?![a-zA-Z])/g, '>'],
  [/\\%/g, '%'],
  [/\\cdot(?![a-zA-Z])[ \t]?/g, '·'],
  [/\\(?:cdots|ldots|dots)(?![a-zA-Z])[ \t]?/g, '…'],
  [/\\infty(?![a-zA-Z])[ \t]?/g, '∞'],
  [/(?<=\S)\\in(?![a-zA-Z])[ \t]?|\\in(?![a-zA-Z])/g, '∈'],
  [/(?<=\S)\\notin(?![a-zA-Z])[ \t]?|\\notin(?![a-zA-Z])/g, '∉'],
  [/(?<=\S)\\subseteq(?![a-zA-Z])[ \t]?|\\subseteq(?![a-zA-Z])/g, '⊆'],
  [/(?<=\S)\\subset(?![a-zA-Z])[ \t]?|\\subset(?![a-zA-Z])/g, '⊂'],
  [/(?<=\S)\\cup(?![a-zA-Z])[ \t]?|\\cup(?![a-zA-Z])/g, '∪'],
  [/(?<=\S)\\cap(?![a-zA-Z])[ \t]?|\\cap(?![a-zA-Z])/g, '∩'],
  [/\\forall(?![a-zA-Z])[ \t]?/g, '∀'],
  [/\\exists(?![a-zA-Z])[ \t]?/g, '∃'],
  [/\\(log|ln|sin|cos|tan|max|min|lim|sum|prod)(?![a-zA-Z])/g, '$1'],
  [/\\(?:quad|qquad|,|;)(?![a-zA-Z])/g, ' '],
  [/\\!(?![a-zA-Z])/g, ''],
  [/\\\{/g, '{'],
  [/\\\}/g, '}'],
];

function replaceLatexCommands(input: string): string {
  let text = input;

  for (let pass = 0; pass < 3; pass += 1) {
    const next = text
      .replace(latexTextMacroPattern, '$1')
      .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_m, inner: string) => {
        const trimmed = inner.trim();
        return /^[A-Za-z0-9]+$/.test(trimmed) ? `√${trimmed}` : `√(${trimmed})`;
      });
    if (next === text) break;
    text = next;
  }

  text = text.replace(/\\(?:left|right)(?![a-zA-Z])\s*([()[\]|.])/g, (_m, delim: string) =>
    delim === '.' ? '' : delim,
  );

  for (const [pattern, replacement] of latexSymbolRules) {
    text = text.replace(pattern, replacement);
  }

  text = text.replace(/([_^])\{([^{}\n]+)\}/g, '$1$2');
  return text;
}

function stripMathDelimiters(input: string): string {
  return (
    input
      .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => inner.trim())
      .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => inner.trim())
      .replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => inner.trim())
      // Strip paired inline $...$ while preserving single currency ($100) and multi-currency lines ($100，B套餐$200)
      .replace(/(?<!\$)\$([^\s$](?:[^\n$，。；！？]*?[^\s$])?)\$(?!\$)/g, '$1')
  );
}

/**
 * Sanitizes LLM output and raw Markdown/KaTeX excerpts into crisp, multi-line QQ plain text:
 * - Converts LaTeX commands (\sim -> ~, \times -> ×, \le -> ≤, \text{...} -> ..., etc.)
 * - Strips inline $...$ and display $$...$$ delimiters without breaking currency ($100)
 * - Strips residual Markdown headings, bold/italic, code ticks, links, and raw URLs
 * - Preserves intentional line breaks and normalizes `- ` / `* ` lists into `• ` bullet lines
 */
export function cleanQqPlainText(raw: string): string {
  if (!raw) return '';

  let text = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .replace(/\r\n?/g, '\n');

  // Unwrap fenced code blocks while keeping inner lines
  text = text.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1');

  // Convert HTML <br> to newline, strip autolinks and valid HTML tags (without touching `a < b > c`)
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<https?:\/\/[^>\s]+>/gi, '')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^>\n]*)?>/g, '');

  // Strip Markdown images and links
  text = text
    .replace(/!\[([^\]]*)\]\(\s*[^)\s]+(?:\s+["'][^"']*["'])?\s*\)/g, (_m, alt: string) => {
      const trimmed = alt.trim();
      return !trimmed || /^https?:\/\//i.test(trimmed) ? '' : trimmed;
    })
    .replace(/\[([^\]]+)\]\([^)\n]*\)/g, '$1');

  // Strip bare URLs (and any adjacent conjunction like `与 https://...` or `https://... 与 `) without eating Chinese text
  const bareUrl = String.raw`(?:https?:\/\/|www\.)[^\s<>"')\]\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+`;
  text = text
    .replace(
      new RegExp(
        String.raw`[ \t]*(?:与|和|及)[ \t]+${bareUrl}(?=[，。、；：！？)\]}）》】]|\s|$)`,
        'gi',
      ),
      '',
    )
    .replace(new RegExp(String.raw`${bareUrl}[ \t]*(?:与|和|及)[ \t]+`, 'gi'), '')
    .replace(new RegExp(bareUrl, 'gi'), '')
    .replace(/\(\s*\)|（\s*）/g, '');

  // Convert LaTeX commands first, then strip math delimiters (and run once more if delimiters exposed macros)
  text = stripMathDelimiters(replaceLatexCommands(text));

  // Unwrap inline code spans, bold, and paired strikethrough (preserving single `~`!)
  text = text
    .replace(/``([^`\n]+)``|`([^`\n]+)`/g, (_m, doubleTick?: string, singleTick?: string) =>
      (doubleTick ?? singleTick ?? '').trim(),
    )
    .replace(/\*\*([^\n*]+?)\*\*/g, '$1')
    .replace(/\*\*([^\n*]+?)\*\*/g, '$1')
    .replace(/__([^\n_]+?)__/g, '$1')
    .replace(/~~([^\n~]+?)~~/g, '$1');

  const tableSeparatorPattern = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
  const horizontalRulePattern = /^\s*(?:---+|\*\*\*+|___+)\s*$/;

  const cleanedLines: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (tableSeparatorPattern.test(rawLine) || horizontalRulePattern.test(rawLine)) {
      continue;
    }

    let line = rawLine.replace(/^\s*(?:>\s*)+/, '').replace(/^\s*#{1,6}\s+/, '');

    // Convert Markdown unordered list items (`- `, `* `, `+ `) or bullet variants into `• `
    const bulletMatch = /^\s*(?:[-*+]\s+|[•·▪▸]\s*)(.+)$/.exec(line);
    if (bulletMatch) {
      line = '• ' + bulletMatch[1]!;
    } else {
      // Normalize numbered list prefixes (`1.xxx`, `1、xxx`, `1) xxx`) to `1. xxx`
      line = line.replace(/^\s*(\d+)[.)、]\s*(?=[^\d\s])/, '$1. ');
    }

    // Format Markdown table rows cleanly (`| 门禁 | 周日—周四 | 06:00—22:30 |` -> `门禁 · 周日—周四 · 06:00—22:30`)
    if (/^\s*\|.+\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean);
      line = cells.join(' · ');
    }

    // Strip remaining single `*italic*` and word-bounded `_italic_` without touching snake_case
    line = line
      .replace(/(?<!\*)\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?!\*)/g, '$1')
      .replace(/(?<![A-Za-z0-9_])_([^\s_](?:[^\n_]*?[^\s_])?)_(?![A-Za-z0-9_])/g, '$1')
      .replace(/[ \t]+/g, ' ')
      .replace(/[ \t]+(?=[，。、；：！？）》】])/g, '')
      .trim();

    cleanedLines.push(line);
  }

  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
