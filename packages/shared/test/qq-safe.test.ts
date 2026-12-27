import { describe, expect, it } from 'vitest';
import { QqUnsafeError, assertQqSafe, findQqUnsafe, toQqSafeText } from '../src/qq-safe';
import vectors from './fixtures/qq-safe-vectors.json';
import { randomSource } from './random';

// Written without the module's own detector: what a naive URL matcher sees after normalisation.
function looksLikeAddress(output: string) {
  const plain = output
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFKC')
    .replace(/(?<=[a-z0-9])\u3002(?=[a-z][a-z0-9])/gi, '.');
  return [
    /[a-z][a-z0-9+.-]*:\/\//i,
    /[a-z0-9_-]\.[a-z][a-z0-9]/i,
    /(?<![a-z0-9])www(?![\p{L}\p{N}])/iu,
    /[a-z0-9._%+-]@[a-z0-9]/i,
    /(?<!\d)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?!\d)/,
  ].some((pattern) => pattern.test(plain));
}

describe('toQqSafeText', () => {
  it('covers the whole table of B3.11', () => expect(vectors).toHaveLength(42));

  it.each(vectors)('$name', ({ input, output }) => {
    expect(toQqSafeText(input)).toBe(output);
    expect(toQqSafeText(output)).toBe(output);
    expect(findQqUnsafe(output)).toEqual([]);
    expect(looksLikeAddress(output)).toBe(false);
  });

  it.each([
    'http://a.cn',
    'HTTPS://SCSWIKI.COM/x?y=1#z',
    'ftp://10.0.0.1/a',
    'mqqapi://card/show',
    'mailto:a@b.cn',
    'javascript:alert(1)',
    'scswiki.com.',
    'see scswiki.com:8080/a',
    'sub.domain.xn--fiqs8s/path',
    '①②.com',
    'ⓢⓒⓢⓦⓘⓚⓘ.ⓒⓞⓜ',
    'a@localhost',
    '[x](https://a.cn) ![logo](https://b.cn/c.png)',
    '网址：scswiki｡com。欢迎',
  ])('leaves no address in %s', (input) => {
    const output = toQqSafeText(input);
    expect(findQqUnsafe(output)).toEqual([]);
    expect(looksLikeAddress(output)).toBe(false);
  });

  // A Chinese full stop is a dot in the shadow text, so the IPv4 pattern must match next to a dot.
  it.each(['服务器已停用。10.0.0.1 不可用', '旧地址是 10.0.0.1。2 号机房停用', '..10.0.0.1'])(
    'hides the IPv4 address in %s',
    (input) => expect(toQqSafeText(input)).not.toContain('10.0.0.1'),
  );

  it('never leaves an address in random text, and is idempotent', () => {
    const { text } = randomSource(20261226);
    const pieces = [
      ...'abcxyzWw019.:/@#?=&%_-+ \n。．｡，（）【】[]()!…·'.split(''),
      ...['http', 'https://', 'www', 'www.', '.com', '.cn', '.md', '.中国', '.рф', 'xn--', '://'],
      ...[
        'ｗｗｗ',
        '．ｃｏｍ',
        '：／／',
        '\u200b',
        '\u200d',
        '\u2060',
        '\u00ad',
        '\u202e',
        '\u2024',
      ],
      ...[
        '\ufe0f',
        '✔\ufe0f',
        '😀',
        'é',
        'e\u0301',
        '中文',
        '学习',
        '10.0.0.1',
        '3.5',
        '2026.12.26',
      ],
      ...['mailto:', 'javascript:', 'data:', 'a@b', '\ud800', 'ﬁ', '㏂', '℡', '…com'],
    ];
    for (let round = 0; round < 6_000; round += 1) {
      const input = text(pieces, 14);
      const output = toQqSafeText(input);
      const label = JSON.stringify({ input, output });
      expect(findQqUnsafe(output), label).toEqual([]);
      expect(looksLikeAddress(output), label).toBe(false);
      expect(toQqSafeText(output), label).toBe(output);
      expect(() => assertQqSafe({ text: `${output} 完` }), label).not.toThrow();
    }
  });
});

describe('assertQqSafe', () => {
  it('returns exactly the serialized value', () => {
    const value = { text: '先看\n.gitignore\n@bot 提问', items: [{ title: '操作系统' }], total: 1 };
    expect(assertQqSafe(value)).toBe(JSON.stringify(value));
  });

  // The check of the serialized text also sees the closing quote. Such a reply is replaced by the
  // constant envelope of B3.7, so this errs on the safe side.
  it('refuses a string that ends in a bare scheme name', () => {
    expect(toQqSafeText('字段名是 data:')).toBe('字段名是 data:');
    expect(() => assertQqSafe({ text: '字段名是 data:' })).toThrow(QqUnsafeError);
    expect(() => assertQqSafe({ text: '字段名是 data: 。' })).not.toThrow();
  });

  it.each([
    [{ items: [{ url: 'https://scswiki.com' }] }, '$.items[0].url', ['scheme', 'domain']],
    [{ meta: { notices: ['见 scswiki.com'] } }, '$.meta.notices[0]', ['domain']],
    [{ 'a.com': 1 }, '$.<key>', ['domain']],
    ['a@b.cn', '$', ['email', 'domain']],
  ])('rejects %j and reports only path and kinds', (value, path, kinds) => {
    try {
      assertQqSafe(value);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(QqUnsafeError);
      const unsafe = error as QqUnsafeError;
      expect(unsafe).toMatchObject({ code: 'qq_unsafe_output', path });
      expect([...unsafe.kinds].sort()).toEqual([...kinds].sort());
      expect(unsafe.message).not.toMatch(/scswiki|a\.com|b\.cn/);
    }
  });
});
