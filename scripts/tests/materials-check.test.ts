import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  mergeCommunityMaterials,
  type CommunityMaterialEntry,
} from '../../docs/.vitepress/community-materials';
import {
  builtinCourseMaterials,
  courseMaterials,
  type CourseMaterials,
  type MaterialFile,
} from '../../docs/.vitepress/materials';
import { materialCdnBase } from '../../packages/shared/src/material-cdn';
import {
  MAX_PUBLIC_IMAGE_BYTES,
  checkCourseMaterials,
  checkPublicImageSizes,
  isValidIsoDate,
} from '../check-materials';

const tempDirs: string[] = [];

function createTempPublicDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-materials-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('课程资料与静态图片门禁校验', () => {
  it('课程清单与资料页一一对应，内置资料和社区投稿全部通过校验', () => {
    const pages = fs
      .readdirSync(path.resolve('docs/materials'))
      .filter((name) => name.endsWith('.md') && name !== 'index.md')
      .map((name) => name.slice(0, -3));
    expect(Object.keys(builtinCourseMaterials).sort()).toEqual(pages.sort());

    const courses: CourseMaterials[] = Object.values(builtinCourseMaterials);
    const resources = courses.flatMap((course) =>
      course.categories.flatMap((category) => category.resources),
    );
    const files = resources.flatMap((resource) => resource.files);
    const authorized = resources.filter((resource) => resource.status === '已授权公开');

    // 保留原有资料的数量下限。新增资料不受限，校验结果仍须与完整登记数一致。
    expect(courses.length).toBeGreaterThanOrEqual(18);
    expect(resources.length).toBeGreaterThanOrEqual(51);
    expect(files.length).toBeGreaterThanOrEqual(117);
    expect(authorized.length).toBeGreaterThanOrEqual(7);

    for (const resource of authorized) {
      expect(resource.permissionNote?.trim().length).toBeGreaterThan(0);
      expect(isValidIsoDate(resource.reviewedAt ?? ''), resource.title).toBe(true);
    }

    const result = checkCourseMaterials();
    expect(result.errors).toEqual([]);
    const merged: CourseMaterials[] = Object.values(courseMaterials);
    expect(result.checkedFiles).toBe(
      merged.flatMap((course) =>
        course.categories.flatMap((category) =>
          category.resources.flatMap((resource) => resource.files),
        ),
      ).length,
    );
    expect(checkCourseMaterials(builtinCourseMaterials).checkedFiles).toBe(files.length);
  });

  it('强制要求已授权公开资料具备非空 permissionNote 和合法 YYYY-MM-DD reviewedAt', () => {
    const publicDir = createTempPublicDir();
    const courseDir = path.join(publicDir, 'materials', 'demo');
    fs.mkdirSync(courseDir, { recursive: true });
    fs.writeFileSync(path.join(courseDir, 'sample-note.pdf'), 'pdf');

    const makeMaterials = (
      overrides: Partial<CourseMaterials['categories'][number]['resources'][number]>,
    ): Record<string, CourseMaterials> => ({
      demo: {
        title: '测试课程',
        directory: '/materials/demo/',
        categories: [
          {
            title: '试题资料',
            description: '测试分类',
            resources: [
              {
                title: '测试授权试卷',
                description: '测试描述',
                status: '已授权公开',
                permissionNote: '作者本人授权公开，经维护组脱敏核验。',
                reviewedAt: '2026-12-26',
                files: [
                  {
                    title: '测试文件',
                    href: '/materials/demo/sample-note.pdf',
                    format: 'PDF',
                  },
                ],
                ...overrides,
              },
            ],
          },
        ],
      },
    });

    expect(checkCourseMaterials(makeMaterials({}), publicDir).errors).toEqual([]);
    expect(
      checkCourseMaterials(makeMaterials({ reviewedAt: '2024-02-29' }), publicDir).errors,
    ).toEqual([]);
    expect(
      checkCourseMaterials(
        makeMaterials({ status: '已核验', permissionNote: undefined, reviewedAt: undefined }),
        publicDir,
      ).errors,
    ).toEqual([]);

    expect(
      checkCourseMaterials(makeMaterials({ permissionNote: '   ' }), publicDir).errors,
    ).toContain('demo / 测试授权试卷: status "已授权公开" requires a non-empty permissionNote');

    for (const invalidDate of [undefined, '2026/12/26', '2026-2-6', '2026-02-30']) {
      expect(
        checkCourseMaterials(makeMaterials({ reviewedAt: invalidDate }), publicDir).errors,
      ).toContain(
        'demo / 测试授权试卷: status "已授权公开" requires reviewedAt in YYYY-MM-DD format',
      );
    }

    expect(isValidIsoDate('2026-12-26')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
  });

  it('校验 docs/public 图片单文件体积上限并跳过 PDF/ZIP 等课程附件', () => {
    const repoImages = checkPublicImageSizes();
    expect(repoImages.errors).toEqual([]);
    expect(repoImages.checkedImages).toBeGreaterThan(0);
    expect(MAX_PUBLIC_IMAGE_BYTES).toBe(3 * 1024 * 1024);

    const publicDir = createTempPublicDir();
    fs.mkdirSync(path.join(publicDir, 'images'), { recursive: true });
    fs.mkdirSync(path.join(publicDir, 'materials', 'demo'), { recursive: true });

    fs.writeFileSync(path.join(publicDir, 'images', 'ok.webp'), Buffer.alloc(512));
    fs.writeFileSync(path.join(publicDir, 'images', 'huge.png'), Buffer.alloc(2048));
    fs.writeFileSync(path.join(publicDir, 'materials', 'demo', 'archive.zip'), Buffer.alloc(8192));
    fs.writeFileSync(path.join(publicDir, 'materials', 'demo', 'paper.pdf'), Buffer.alloc(8192));

    const check = checkPublicImageSizes(publicDir, 1024);
    expect(check.checkedImages).toBe(2);
    expect(check.errors).toEqual([
      'oversized public image: docs/public/images/huge.png (2048 bytes exceeds limit 1024 bytes)',
    ]);
  });
});

describe('本地文件、CDN 资料与旧地址校验', () => {
  const sha256 = '0123456789ab'.padEnd(64, 'c');
  const fileName = '0123456789ab-sample-note.pdf';
  const cdnHref = materialCdnBase('demo') + fileName;
  const cdnFile: MaterialFile = {
    title: '测试文件',
    href: cdnHref,
    format: 'PDF',
    size: 1024,
    sha256,
  };

  function check(files: MaterialFile[], localFiles: string[] = []) {
    const publicDir = createTempPublicDir();
    const courseDir = path.join(publicDir, 'materials', 'demo');
    fs.mkdirSync(courseDir, { recursive: true });
    for (const name of localFiles) fs.writeFileSync(path.join(courseDir, name), 'file');
    return checkCourseMaterials(
      {
        demo: {
          title: '测试课程',
          directory: '/materials/demo/',
          categories: [
            {
              title: '实验资料',
              description: '测试分类',
              resources: [{ title: '测试资料', description: '测试描述', status: '已核验', files }],
            },
          ],
        },
      },
      publicDir,
    );
  }

  it('数量相同时也能发现缺失的登记文件和未收录的本地文件', () => {
    const paper = { title: '试卷', href: '/materials/demo/paper.pdf', format: 'PDF' };
    const { errors } = check([paper], ['other.pdf']);
    expect(errors).toContain(
      '测试资料 / 试卷: file does not exist at docs/public/materials/demo/paper.pdf',
    );
    expect(errors).toContain('unregistered material file: docs/public/materials/demo/other.pdf');
  });

  it('接受登记了大小和哈希的 CDN 文件，且不要求本地存在', () => {
    expect(cdnHref).toBe(
      'https://files.scswiki.com/public/materials/demo/0123456789ab-sample-note.pdf',
    );
    expect(check([cdnFile])).toEqual({ errors: [], checkedFiles: 1 });
    expect(
      check([{ ...cdnFile, legacyHrefs: ['/materials/demo/sample-note.pdf'] }]).errors,
    ).toEqual([]);
    expect(check([cdnFile, cdnFile]).errors).toEqual([
      `测试资料 / 测试文件: duplicate href ${cdnHref}`,
    ]);
  });

  it.each([
    ['其他来源', `https://example.org/public/materials/demo/${fileName}`],
    ['仿冒来源', `https://files.scswiki.com.evil.example/public/materials/demo/${fileName}`],
    ['http 协议', `http://files.scswiki.com/public/materials/demo/${fileName}`],
    ['协议相对地址', `//files.scswiki.com/public/materials/demo/${fileName}`],
    ['其他课程', materialCdnBase('other') + fileName],
    ['上级目录', `${materialCdnBase('demo')}../demo/${fileName}`],
    ['子目录', `${materialCdnBase('demo')}nested/${fileName}`],
    ['查询参数', `${cdnHref}?download=1`],
    ['片段', `${cdnHref}#page=2`],
  ])('拒绝不合规的外部地址：%s', (_name, href) => {
    expect(check([{ ...cdnFile, href }]).errors).toContain(
      `测试资料 / 测试文件: external href must be ${materialCdnBase('demo')}<sha256-12>-<kebab-name>.<ext>, got ${href}`,
    );
  });

  it.each<[string, Partial<MaterialFile>, string]>([
    ['缺少大小', { size: undefined }, 'external file requires size as a positive integer in bytes'],
    ['大小为零', { size: 0 }, 'external file requires size as a positive integer in bytes'],
    ['大小非整数', { size: 1.5 }, 'external file requires size as a positive integer in bytes'],
    [
      '缺少哈希',
      { sha256: undefined },
      'external file requires sha256 as 64 lowercase hex characters',
    ],
    [
      '大写哈希',
      { sha256: sha256.toUpperCase() },
      'external file requires sha256 as 64 lowercase hex characters',
    ],
    [
      '哈希与文件名不符',
      { sha256: 'f'.repeat(64) },
      'external filename must start with the first 12 characters of sha256',
    ],
    ['格式错误', { format: 'ZIP' }, 'format should be PDF, got ZIP'],
  ])('拒绝不完整的 CDN 登记信息：%s', (_name, overrides, message) => {
    expect(check([{ ...cdnFile, ...overrides }]).errors).toEqual([
      `测试资料 / 测试文件: ${message}`,
    ]);
  });

  it('旧地址不得仍在磁盘上、重复、仍被登记或指向其他目录', () => {
    const legacy = '/materials/demo/sample-note.pdf';
    const moved: MaterialFile = { ...cdnFile, legacyHrefs: [legacy] };

    expect(check([moved], ['sample-note.pdf']).errors).toEqual([
      `legacyHref is still in use: ${legacy}`,
      `unregistered material file: docs/public${legacy}`,
    ]);
    expect(check([{ ...cdnFile, legacyHrefs: [legacy, legacy] }]).errors).toEqual([
      `测试资料 / 测试文件: duplicate legacyHref ${legacy}`,
    ]);
    expect(
      check([moved, { title: '本地文件', href: legacy, format: 'PDF' }], ['sample-note.pdf'])
        .errors,
    ).toEqual([`legacyHref is still in use: ${legacy}`]);
    for (const wrong of ['/materials/other/sample-note.pdf', cdnHref]) {
      expect(check([{ ...cdnFile, legacyHrefs: [wrong] }]).errors).toContain(
        '测试资料 / 测试文件: legacyHref must start with /materials/demo/',
      );
    }
  });
});

describe('社区资料合并', () => {
  const makeBuiltin = (): Record<string, CourseMaterials> => ({
    demo: {
      title: '测试课程',
      directory: '/materials/demo/',
      categories: [
        {
          title: '知识点笔记',
          description: '测试分类',
          resources: [{ title: '已有资料', description: '', status: '已核验', files: [] }],
        },
        { title: '实验资料', description: '测试分类', resources: [] },
      ],
    },
  });
  const makeEntry = (overrides: Partial<CommunityMaterialEntry> = {}): CommunityMaterialEntry => ({
    submissionId: 'submission-1',
    courseKey: 'demo',
    category: '知识点笔记',
    resource: { title: '投稿资料', description: '', status: '已授权公开', files: [] },
    ...overrides,
  });

  it('把投稿追加到对应分类末尾，且不修改内置数据', () => {
    const builtin = makeBuiltin();
    const merged = mergeCommunityMaterials(builtin, {
      version: 1,
      entries: [makeEntry(), makeEntry({ submissionId: 'submission-2', category: '实验资料' })],
    });
    expect(
      merged.demo.categories.map((category) => category.resources.map((item) => item.title)),
    ).toEqual([['已有资料', '投稿资料'], ['投稿资料']]);
    expect(builtin).toEqual(makeBuiltin());
    expect(mergeCommunityMaterials(builtin, { version: 1, entries: [] })).toEqual(builtin);
  });

  it('拒绝重复投稿', () => {
    expect(() =>
      mergeCommunityMaterials(makeBuiltin(), {
        version: 1,
        entries: [makeEntry(), makeEntry({ category: '实验资料' })],
      }),
    ).toThrow('community-materials: 重复投稿 submission-1');
  });

  it.each([
    ['unknown', '知识点笔记'],
    ['demo', '未知分类'],
    ['constructor', '知识点笔记'],
    ['toString', '知识点笔记'],
    ['__proto__', '知识点笔记'],
  ])('拒绝未知课程或分类：%s / %s', (courseKey, category) => {
    expect(() =>
      mergeCommunityMaterials(makeBuiltin(), {
        version: 1,
        entries: [makeEntry({ courseKey, category })],
      }),
    ).toThrow(`community-materials: 未知课程或分类 ${courseKey} / ${category}`);
  });
});
