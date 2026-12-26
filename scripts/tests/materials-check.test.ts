import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { courseMaterials, type CourseMaterials } from '../../docs/.vitepress/materials';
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
  it('完整保留现有 18 门课程、51 个资料组、117 个文件且全部通过校验', () => {
    const courses: CourseMaterials[] = Object.values(courseMaterials);
    const resources = courses.flatMap((course) =>
      course.categories.flatMap((category) => category.resources),
    );
    const files = resources.flatMap((resource) => resource.files);
    const authorized = resources.filter((resource) => resource.status === '已授权公开');

    expect(courses).toHaveLength(18);
    expect(resources).toHaveLength(51);
    expect(files).toHaveLength(117);
    expect(authorized).toHaveLength(7);

    for (const resource of authorized) {
      expect(resource.permissionNote?.trim().length).toBeGreaterThan(0);
      expect(resource.reviewedAt).toBe('2026-12-26');
    }

    const result = checkCourseMaterials();
    expect(result.errors).toEqual([]);
    expect(result.checkedFiles).toBe(117);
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
