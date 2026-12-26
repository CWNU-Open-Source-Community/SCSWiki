export type QqUnsafeKind = 'scheme' | 'www' | 'email' | 'ipv4' | 'domain';
export type QqUnsafeHit = { kind: QqUnsafeKind; start: number; end: number };

export class QqUnsafeError extends Error {
  readonly code = 'qq_unsafe_output';
  constructor(
    readonly path: string,
    readonly kinds: QqUnsafeKind[],
  ) {
    super(`Unsafe QQ output at ${path}: ${kinds.join(', ')}`); // never include the content
    this.name = 'QqUnsafeError';
  }
}

const ignorable = /\p{Default_Ignorable_Code_Point}/u;
const stopLike = /[\u3002\uFF0E\uFF61]/u;
const cjkPunctuation = /[\u3001\u3002\u300A-\u3011\uFF01\uFF08\uFF09\uFF0C\uFF1B\uFF1F]/u; // sentence punctuation only

// Shadow = per-code-point NFKC without invisible characters; owner[i] is the index of the
// original code point that produced shadow UTF-16 unit i.
function buildShadow(points: string[]) {
  let shadow = '';
  const owner: number[] = [];
  points.forEach((point, index) => {
    if (ignorable.test(point)) return;
    const normalized = stopLike.test(point) ? '.' : point.normalize('NFKC');
    shadow += normalized;
    for (let unit = 0; unit < normalized.length; unit += 1) owner.push(index);
  });
  return { shadow, owner };
}

const patterns: Array<{ kind: QqUnsafeKind; pattern: RegExp }> = [
  {
    kind: 'scheme',
    pattern: /[a-z][a-z0-9+.-]*:\/\/[!-~]*|\b(?:mailto|javascript|data|tel):[!-~]+/gi,
  },
  { kind: 'email', pattern: /[a-z0-9._%+-]+@[a-z0-9_-]+(?:\.[a-z0-9_-]+)*/gi },
  {
    kind: 'www',
    pattern: /(?<![a-z0-9])www(?:\.[a-z0-9_-]+)+(?:[/:?#][!-~]*)?|(?<![a-z0-9])www(?![a-z0-9])/gi,
  },
  {
    kind: 'ipv4',
    pattern:
      /(?<!\d)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?!\d)(?::\d+)?/g,
  },
];

// Any dot followed by a label that starts with a letter of any script and has 2+ characters. That covers
// every top-level domain (ASCII, xn-- and native ones such as 中国 or рф), while 3.5GB is not a hit.
const domainDot = /(?<=[\p{L}\p{N}_-])\.(?=(\p{L}[\p{L}\p{M}\p{N}_-]*[\p{L}\p{M}\p{N}]))/gu;
const nativeTld =
  /^(?:中国|中國|公司|网络|網絡|网址|網址|在线|中文网|集团|我爱你|商城|网店|网站|政务|公益|教育|香港|台灣|台湾|澳門|新加坡|手机|移动|商标|信息)$/u;
const asciiLabelEnd = /[A-Za-z0-9_-]$/;

function domainDots(points: string[], shadow: string, owner: number[]) {
  return [...shadow.matchAll(domainDot)]
    .filter((match) => {
      const label = match[1]!;
      const before = shadow.slice(0, match.index);
      const isAscii = /^[\x21-\x7e]/.test(label);
      // An ideographic full stop ends a sentence unless both neighbours are ASCII labels.
      if (/[\u3002\uFF61]/u.test(points[owner[match.index]!]!))
        return isAscii && asciiLabelEnd.test(before);
      // '1.操作系统' is a numbered list, not a host; '1.中国' alone could be one.
      return isAscii || nativeTld.test(label) || !/(?:^|[^\p{L}\p{N}_.-])\d+$/u.test(before);
    })
    .map((match) => match.index);
}

export function findQqUnsafe(input: string): QqUnsafeHit[] {
  const points = [...input];
  const { shadow, owner } = buildShadow(points);
  const hits: QqUnsafeHit[] = [];
  for (const { kind, pattern } of patterns) {
    for (const match of shadow.matchAll(pattern)) {
      const last = match.index + match[0].length - 1;
      hits.push({ kind, start: owner[match.index]!, end: owner[last]! + 1 });
    }
  }
  for (const at of domainDots(points, shadow, owner)) {
    hits.push({ kind: 'domain', start: owner[at]!, end: owner[at]! + 1 });
  }
  return hits.sort((left, right) => left.start - right.start);
}

const replacements: Record<Exclude<QqUnsafeKind, 'domain'>, string> = {
  scheme: '〔链接略〕',
  email: '〔邮箱略〕',
  www: '〔链接略〕',
  ipv4: '〔地址略〕',
};

// Offsets are code-point indexes, so slicing always happens on the code-point array.
export function toQqSafeText(input: string): string {
  let text = input.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = [...text]
    .filter((point, index, all) => {
      if (!ignorable.test(point)) return true;
      return (
        /[\uFE0E\uFE0F]/.test(point) && /\p{Extended_Pictographic}/u.test(all[index - 1] ?? '')
      );
    })
    .join('');

  for (let pass = 0; pass < 8; pass += 1) {
    const hit = findQqUnsafe(text)[0];
    if (!hit) return text;
    text = rewriteAll(text);
  }
  if (findQqUnsafe(text).length > 0) throw new QqUnsafeError('$', ['domain']);
  return text;
}

function rewriteAll(text: string): string {
  const points = [...text];
  let output = '';
  let cursor = 0;
  for (const hit of findQqUnsafe(text)) {
    if (hit.start < cursor) continue;
    output += points.slice(cursor, hit.start).join('');
    if (hit.kind === 'domain') {
      output += '·';
      cursor = hit.end;
      continue;
    }
    // Stop a URL at full-width punctuation so the Chinese sentence after it survives.
    const stop = points
      .slice(hit.start, hit.end)
      .findIndex(
        (point, offset) =>
          offset > 0 && cjkPunctuation.test(point) && !isLabelDot(points, hit.start + offset),
      );
    const end = stop === -1 ? hit.end : hit.start + stop;
    const bareWww = hit.kind === 'www' && end - hit.start <= 3;
    output += bareWww ? '万维网' : replacements[hit.kind];
    cursor = end;
  }
  return output + points.slice(cursor).join('');
}

function isLabelDot(points: string[], at: number) {
  return (
    /[\u3002\uFF0E\uFF61]/u.test(points[at]!) &&
    asciiLabelEnd.test((points[at - 1] ?? '').normalize('NFKC')) &&
    /^[A-Za-z0-9]/.test((points[at + 1] ?? '').normalize('NFKC'))
  );
}

// Checks keys, every string, and finally the exact serialized bytes that will be sent.
export function assertQqSafe(value: unknown): string {
  const visit = (node: unknown, path: string) => {
    if (typeof node === 'string') report(node, path);
    else if (Array.isArray(node)) node.forEach((item, index) => visit(item, `${path}[${index}]`));
    else if (node && typeof node === 'object') {
      for (const [key, item] of Object.entries(node)) {
        report(key, `${path}.<key>`);
        visit(item, `${path}.${key}`);
      }
    }
  };
  const report = (text: string, path: string) => {
    const hits = findQqUnsafe(text);
    if (hits.length > 0) throw new QqUnsafeError(path, [...new Set(hits.map((hit) => hit.kind))]);
  };
  visit(value, '$');
  const serialized = JSON.stringify(value);
  // Escapes such as \n must not glue a letter to the next word: '\n.env' is not a host.
  report(serialized.replace(/\\(?:u[0-9a-f]{4}|.)/gi, ' '), '$serialized');
  return serialized;
}
