// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import siteConfig from '../config';
import {
  buildMobileBundle,
  courseRules,
  emitMobileBundle,
  findBundleProblems,
  goalPins,
  mathToText,
  MOBILE_APP_RELEASE_MANIFEST,
  mobileBundleDevPlugin,
  resolveHref,
  serializeMobileAppReleaseManifest,
  toCleanMarkdown,
  type MobileAppReleaseManifest,
  type MobileBundle,
  type MobileManifest,
} from '../mobile-bundle';
import { courseMaterials } from '../materials';

const docs = path.resolve('docs');
const none = {
  EventDetails: () => '',
  EventCenter: () => '',
  MaterialResourceList: () => '',
  MaterialIndex: () => '',
  ElectiveCourseTable: () => '',
};
const clean = (source: string) => toCleanMarkdown(source, none);
let bundle: MobileBundle;
beforeAll(async () => {
  bundle = await buildMobileBundle(docs);
});

describe('mobile bundle', () => {
  // Content problems only warn during a build, so a submitted page cannot stop a deployment.
  it('reports content problems instead of failing', () => {
    const problems = findBundleProblems(bundle);
    if (problems.length) console.warn(problems.join('\n'));
    const broken = structuredClone(bundle);
    broken.articles[0].headings = [];
    broken.articles[0].cleanMarkdown = '<b>x</b>\n\n    code\n\n[a](/nowhere) [b](#none)\n\n## x\n';
    const page = broken.articles[0].path + ':';
    // Two tags, an indented block, a dead link, a dead anchor and an unpaired heading.
    expect(findBundleProblems(broken).filter((item) => item.startsWith(page))).toHaveLength(6);
  });

  it('contains public pages only', () => {
    const paths = bundle.articles.map((item) => item.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual(
      expect.arrayContaining(['/start/sh', '/events/', '/course/rg', '/materials/']),
    );
    expect(
      paths.filter((item) =>
        /^\/(?:account|contribute|review|leaderboard|contributors|go|guide|404)(?:\/|$)|^\/$/.test(
          item,
        ),
      ),
    ).toEqual([]);
  });

  it('has a rule for every course and absolute file URLs', () => {
    expect(Object.keys(courseRules).sort()).toEqual(Object.keys(courseMaterials).sort());
    for (const course of bundle.courses) {
      const rule = courseRules[course.id];
      if (rule.names.length) expect(course.curriculum.length, course.id).toBeGreaterThan(0);
      for (const file of course.materials) {
        expect(file.url).toMatch(
          /^https:\/\/(?:scswiki\.com\/materials|files\.scswiki\.com\/public\/materials)\//,
        );
        expect(file.sizeBytes, file.url).toBeGreaterThan(0);
      }
    }
    const ids = bundle.courses.flatMap((course) => course.materials.map((file) => file.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points quick links and pins at existing pages', () => {
    const paths = new Set(bundle.articles.map((item) => item.path));
    for (const pin of Object.values(goalPins).flat())
      expect(paths.has(pin.path), pin.path).toBe(true);
    for (const page of ['/start/', '/services/', '/events/'])
      expect(paths.has(page), page).toBe(true);
    for (const { target } of bundle.quickLinks)
      expect(
        target.type === 'article'
          ? paths.has(target.value)
          : bundle.articles.some((item) => item.category === target.value),
      ).toBe(true);
  });

  it('writes a stable bundle that matches its manifest and stays below the 6 MiB limit', async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'scs-mobile-'));
    try {
      const manifest = await emitMobileBundle(docs, out);
      const bytes = await readFile(path.join(out, 'mobile-bundle/v1/bundle.json'));
      const manifestRaw = await readFile(path.join(out, 'mobile-bundle/v1/manifest.json'), 'utf8');
      const releaseRaw = await readFile(
        path.join(out, 'mobile-bundle/v1/app-release.json'),
        'utf8',
      );
      expect(manifestRaw).toBe(JSON.stringify(manifest, null, 2) + '\n');
      expect(releaseRaw).toBe(serializeMobileAppReleaseManifest());
      const parsedRelease = JSON.parse(releaseRaw) as MobileAppReleaseManifest;
      expect(parsedRelease).toEqual({
        schemaVersion: 1,
        version: '1.0.1',
        buildNumber: 2,
        minSupportedBuildNumber: 1,
        publishedAt: '2026-12-28T17:55:00Z',
        releaseNotes: [
          '新增客户端版本自动检测、应用内云服务器高速下载与一键覆盖升级',
          '优化课程试卷 PDF 在线流式预览与按需离线下载体验',
          '完善全面屏底部弹出面板安全区间距与官网莫比乌斯品牌视觉',
        ],
        android: {
          arm64: {
            url: 'https://files.scswiki.com/public/app/scswiki-v1.0.1-arm64-v8a.apk',
            bytes: 28292258,
            sha256: '134fd9ebdca0c7a056967c95c690a0b5b1f9b65a863cda8cb78740f2011c9d44',
          },
          universal: {
            url: 'https://files.scswiki.com/public/app/scswiki-v1.0.1.apk',
            bytes: 80033328,
            sha256: '91cd0d6c8acfda0ec4f985257ec2b0e8d7d041dc0736bfae76031befce8388cf',
          },
        },
      });
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.bundleSha256);
      expect(bytes.byteLength).toBe(manifest.bundleBytes);
      expect(bytes.byteLength).toBeLessThan(6 * 1024 * 1024);
      expect(bytes.toString('utf8')).toBe(JSON.stringify(bundle));
      expect(manifest.counts.courses).toBe(Object.keys(courseMaterials).length);

      const secondManifest = await emitMobileBundle(docs, out);
      expect(secondManifest.bundleSha256).toBe(manifest.bundleSha256);
      expect(secondManifest.bundleBytes).toBe(manifest.bundleBytes);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it('serves manifest.json and bundle.json via dev middleware with base, CORS, and no-store', async () => {
    const plugin = mobileBundleDevPlugin(docs) as {
      configureServer?: (server: {
        config: { base: string };
        middlewares: {
          use: (
            fn: (
              req: IncomingMessage,
              res: ServerResponse,
              next: (err?: unknown) => void,
            ) => Promise<void> | void,
          ) => void;
        };
      }) => void;
    };
    let handler:
      | ((
          req: IncomingMessage,
          res: ServerResponse,
          next: (err?: unknown) => void,
        ) => Promise<void> | void)
      | null = null;
    plugin.configureServer?.({
      config: { base: '/preview/' },
      middlewares: {
        use(fn) {
          handler = fn;
        },
      },
    });
    expect(handler).toBeTypeOf('function');

    const invoke = async (method: string, url: string) => {
      const headers: Record<string, string> = {};
      let statusCode = 0;
      let endedBody: unknown;
      let nextCalled = false;
      await handler!(
        { method, url } as IncomingMessage,
        {
          set statusCode(code: number) {
            statusCode = code;
          },
          get statusCode() {
            return statusCode;
          },
          setHeader(key: string, value: string) {
            headers[key.toLowerCase()] = value;
          },
          end(body?: unknown) {
            endedBody = body;
          },
        } as unknown as ServerResponse,
        () => {
          nextCalled = true;
        },
      );
      return { statusCode, headers, endedBody, nextCalled };
    };

    const manifestRes = await invoke('GET', '/preview/mobile-bundle/v1/manifest.json?t=1');
    expect(manifestRes.nextCalled).toBe(false);
    expect(manifestRes.statusCode).toBe(200);
    expect(manifestRes.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(manifestRes.headers['cache-control']).toBe('no-store');
    expect(manifestRes.headers['access-control-allow-origin']).toBe('*');
    expect(typeof manifestRes.endedBody).toBe('string');
    const manifest = JSON.parse(manifestRes.endedBody as string) as MobileManifest;
    expect(manifestRes.endedBody).toBe(JSON.stringify(manifest, null, 2) + '\n');

    const bundleRes = await invoke(
      'GET',
      `/mobile-bundle/v1/bundle.json?v=${manifest.bundleSha256}`,
    );
    expect(bundleRes.nextCalled).toBe(false);
    expect(bundleRes.statusCode).toBe(200);
    expect(bundleRes.headers['cache-control']).toBe('no-store');
    expect(bundleRes.headers['access-control-allow-origin']).toBe('*');
    expect(Buffer.isBuffer(bundleRes.endedBody)).toBe(true);
    expect(
      createHash('sha256')
        .update(bundleRes.endedBody as Buffer)
        .digest('hex'),
    ).toBe(manifest.bundleSha256);

    const headRes = await invoke('HEAD', '/mobile-bundle/v1/bundle.json');
    expect(headRes.nextCalled).toBe(false);
    expect(headRes.statusCode).toBe(200);
    expect(headRes.endedBody).toBeUndefined();

    const releaseRes = await invoke('GET', '/preview/mobile-bundle/v1/app-release.json?t=1');
    expect(releaseRes.nextCalled).toBe(false);
    expect(releaseRes.statusCode).toBe(200);
    expect(releaseRes.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(releaseRes.headers['cache-control']).toBe('no-store');
    expect(releaseRes.headers['access-control-allow-origin']).toBe('*');
    expect(releaseRes.endedBody).toBe(serializeMobileAppReleaseManifest());
    expect(JSON.parse(releaseRes.endedBody as string)).toEqual(MOBILE_APP_RELEASE_MANIFEST);

    const releaseHeadRes = await invoke('HEAD', '/mobile-bundle/v1/app-release.json');
    expect(releaseHeadRes.nextCalled).toBe(false);
    expect(releaseHeadRes.statusCode).toBe(200);
    expect(releaseHeadRes.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(releaseHeadRes.headers['cache-control']).toBe('no-store');
    expect(releaseHeadRes.headers['access-control-allow-origin']).toBe('*');
    expect(releaseHeadRes.endedBody).toBeUndefined();

    const releasePostRes = await invoke('POST', '/mobile-bundle/v1/app-release.json');
    expect(releasePostRes.nextCalled).toBe(true);

    const postRes = await invoke('POST', '/mobile-bundle/v1/manifest.json');
    expect(postRes.nextCalled).toBe(true);

    const missRes = await invoke('GET', '/mobile-bundle/v1/unknown.json');
    expect(missRes.nextCalled).toBe(true);
  });

  it('excludes all /mobile-bundle/* endpoints from sitemap.xml items', async () => {
    const transformItems = siteConfig.sitemap?.transformItems;
    expect(transformItems).toBeTypeOf('function');
    const filtered = await transformItems!([
      { url: 'start/faq' },
      { url: 'mobile-bundle/v1/app-release.json' },
      { url: '/mobile-bundle/v1/manifest.json' },
      { url: 'https://scswiki.com/mobile-bundle/v1/bundle.json' },
    ]);
    expect(filtered).toEqual([{ url: 'start/faq' }]);
  });
});

describe('Markdown conversion', () => {
  it('never rewrites code', () => {
    const code = '```html\n<ContentMeta />\n::: tip\n$a$\n```';
    expect(clean(code + '\n\n`<b>` and `$x$`')).toBe(code + '\n\n`<b>` and `$x$`\n');
  });
  it('unwraps AutoMergeTable without losing repeated cells', () => {
    expect(
      clean(
        '<AutoMergeTable>\n\n| A | B |\n| --- | --- |\n| 上午 | 1 |\n| 上午 | 2 |\n\n</AutoMergeTable>',
      ),
    ).toBe('| A | B |\n| --- | --- |\n| 上午 | 1 |\n| 上午 | 2 |\n');
  });
  it('turns containers into quotes and drops contributor instructions', () => {
    expect(clean('::: warning 来源\n正文\n:::\n\n::: details 贡献这门课的资料\n## 维护\n:::')).toBe(
      '> **来源**\n>\n> 正文\n',
    );
  });
  it('keeps multi-line code inside a container quoted', () => {
    expect(clean('::: info 说明\n```bash\na\n\n# b\n```\n:::\n\n## 后文')).toBe(
      '> **说明**\n>\n> ```bash\n> a\n> \n> # b\n> ```\n\n## 后文\n',
    );
  });
  it('accepts longer closing fences and quoted fences', () => {
    const long = '```md\n# a\n<b>\n````';
    expect(clean(long + '\n\n## 后文')).toBe(long + '\n\n## 后文\n');
    const quoted = '> ```html\n> <b>x</b> $a$\n> ```';
    expect(clean(quoted + '\n\n文')).toBe(quoted + '\n\n文\n');
    expect(clean('```\n<b>')).toBe('```\n<b>\n');
  });
  it('strips unknown containers and stray fences', () => {
    expect(clean('::: code-group\n正文\n:::\n\n:::')).toBe('正文\n');
    expect(clean('::: tip 外\n:::: warning 内\n文\n::::\n:::')).toContain('> > 文');
  });
  it('keeps overview cards out of code blocks', () => {
    const card = (tag: string, end: string) =>
      `<div class="teacher-overview-grid">\n  ${tag}\n    <span class="teacher-card-kicker">01</span>\n    <strong>名单</strong>\n    <span>共 19 位。</span>\n  ${end}\n</div>`;
    expect(clean(card('<div class="teacher-overview-card">', '</div>'))).toBe(
      '- **名单**：共 19 位。\n',
    );
    expect(clean(card('<a class="teacher-overview-card" href="#a">', '</a>'))).toBe(
      '- [**名单**](#a)：共 19 位。\n',
    );
    expect(clean('<div>\n    <span>甲</span>\n</div>')).toBe('甲\n');
  });
  it('drops unknown tags but keeps their text', () => {
    expect(clean('<NewThing a="1">文字</NewThing>')).toBe('文字\n');
  });
  it('converts formulas and leaves prices alone', () => {
    expect(clean('复杂度 $O(n^2)$，$S\\lt 60$，$30\\%$')).toBe('复杂度 O(n²)，S < 60，30%\n');
    expect(clean('从 $20 到 $30')).toBe('从 $20 到 $30\n');
    expect(mathToText('2^{10} \\times W_T \\le 06:00\\sim 08:30')).toBe('2¹⁰ × W_T ≤ 06:00～08:30');
  });
  it('resolves links', () => {
    expect(resolveHref('/start/sh.md#夏季作息')).toBe('/start/sh#夏季作息');
    expect(resolveHref('/start/index.md')).toBe('/start/');
    const outside = () => false;
    expect(resolveHref('/contribute/fix', false, outside)).toBe(
      'https://scswiki.com/contribute/fix',
    );
    expect(resolveHref('//')).toBe('//');
    expect(resolveHref('./sh.md#a', false, undefined, '/start/')).toBe('/start/sh#a');
    expect(resolveHref('../course/rg', false, undefined, '/start/sh')).toBe('/course/rg');
    expect(resolveHref('/', false, outside)).toBe('https://scswiki.com/');
    expect(resolveHref('/services/a.pdf')).toBe('https://scswiki.com/services/a.pdf');
    expect(resolveHref('https://files.scswiki.com/public/materials/c/a.pdf')).toBe(
      'https://files.scswiki.com/public/materials/c/a.pdf',
    );
  });
});
