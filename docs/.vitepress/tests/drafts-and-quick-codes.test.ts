// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('vitepress', () => ({
  useData: () => ({
    site: { value: { base: '/' } },
    frontmatter: { value: {} },
    page: { value: { relativePath: '404.md', isNotFound: true } },
    isDark: { value: false },
    localeIndex: { value: 'root' },
    hash: { value: '' },
  }),
  useRouter: () => ({
    go: vi.fn(),
  }),
  withBase: (path: string) => path,
}));

import { resolveQuickCode } from '@scswiki/shared/quick-codes';
import type { CourseMaterials } from '../materials';
import {
  buildDraftStorageKey,
  clearLocalDraft,
  DRAFT_TTL_MS,
  readLocalDraft,
  writeLocalDraft,
} from '../theme/app/composables/useSubmissionDraft';
import * as ScsNotFoundModule from '../theme/components/ScsNotFound.vue';
import { searchCatalog } from '../theme/home/catalog';

type MovedMaterialFile = {
  title: string;
  href: string;
  format: string;
  size?: number;
};

const { findMovedMaterialFile } = ScsNotFoundModule as unknown as {
  findMovedMaterialFile: (
    pathname: string,
    base?: string,
    materials?: Record<string, CourseMaterials>,
  ) => MovedMaterialFile | null;
};

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function createThrowingStorage(errorName: 'QuotaExceededError' | 'SecurityError'): Storage {
  const boom = (): never => {
    throw new DOMException(`Storage blocked: ${errorName}`, errorName);
  };
  return {
    get length(): number {
      return boom();
    },
    clear: boom,
    getItem: boom,
    key: boom,
    removeItem: boom,
    setItem: boom,
  };
}

describe('local submission drafts, quick-code normalisation & legacyHrefs lookup', () => {
  describe('draft 30-day TTL expiry & restricted Storage resilience', () => {
    it('reads and writes local drafts within 30 days and expires + removes entries past DRAFT_TTL_MS', () => {
      const storage = createMemoryStorage();
      const key = buildDraftStorageKey('course_material', 'computer-os');
      const savedAt = 1_760_000_000_000;
      const samplePayload = {
        type: 'course_material' as const,
        courseKey: 'computer-os',
        title: '操作系统复习提纲草稿',
      };

      const wrote = writeLocalDraft(
        key,
        {
          submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01',
          lockVersion: 2,
          creditMode: 'anonymous',
          payload: samplePayload,
          savedAt,
        },
        storage,
      );
      expect(wrote).toBe(true);
      expect(storage.getItem(key)).not.toBeNull();

      // Within 30-day TTL (and exact boundary)
      const fresh = readLocalDraft<typeof samplePayload>(key, savedAt + 60_000, storage);
      expect(fresh).toEqual({
        version: 1,
        savedAt,
        submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01',
        lockVersion: 2,
        creditMode: 'anonymous',
        payload: samplePayload,
      });
      expect(
        readLocalDraft<typeof samplePayload>(key, savedAt + DRAFT_TTL_MS, storage),
      ).not.toBeNull();

      // Expired at DRAFT_TTL_MS + 1: returns null and cleans up storage key
      const expired = readLocalDraft<typeof samplePayload>(
        key,
        savedAt + DRAFT_TTL_MS + 1,
        storage,
      );
      expect(expired).toBeNull();
      expect(storage.getItem(key)).toBeNull();
    });

    it('never throws when getItem/setItem/removeItem throw QuotaExceededError or SecurityError', () => {
      const key = buildDraftStorageKey('faq_guide', 'new');
      for (const errorName of ['QuotaExceededError', 'SecurityError'] as const) {
        const blockedStorage = createThrowingStorage(errorName);

        expect(() =>
          writeLocalDraft(
            key,
            {
              payload: { question: '草稿容错测试' },
            },
            blockedStorage,
          ),
        ).not.toThrow();
        expect(
          writeLocalDraft(
            key,
            {
              payload: { question: '草稿容错测试' },
            },
            blockedStorage,
          ),
        ).toBe(false);

        expect(() => readLocalDraft(key, Date.now(), blockedStorage)).not.toThrow();
        expect(readLocalDraft(key, Date.now(), blockedStorage)).toBeNull();

        expect(() => clearLocalDraft(key, blockedStorage)).not.toThrow();
      }
    });
  });

  describe('quick-code normalisation & searchCatalog', () => {
    it('normalises ASCII, full-width NFKC, lowercase, and whitespace quick codes in resolveQuickCode & searchCatalog', () => {
      const osVariants = ['#M-OS', 'M-OS', '＃ｍ－ｏｓ'] as const;
      for (const input of osVariants) {
        const resolved = resolveQuickCode(input);
        expect(resolved, input).toEqual({
          code: 'M-OS',
          path: '/materials/computer-os',
          title: '计算机操作系统',
          breadcrumb: 'SCSWiki 资料库 → 操作系统',
        });

        const catalogHits = searchCatalog(input);
        expect(catalogHits, input).toEqual([
          {
            title: '计算机操作系统',
            href: '/materials/computer-os',
            note: '资料口令 #M-OS',
            isQuickCode: true,
          },
        ]);
      }

      const leaderboardInput = '  #p-leaderboard ';
      expect(resolveQuickCode(leaderboardInput)).toEqual({
        code: 'P-LEADERBOARD',
        path: '/leaderboard/',
        title: '贡献榜',
        breadcrumb: 'SCSWiki → 贡献榜',
      });
      expect(searchCatalog(leaderboardInput)).toEqual([
        {
          title: '贡献榜',
          href: '/leaderboard/',
          note: '站内口令 #P-LEADERBOARD',
          isQuickCode: true,
        },
      ]);

      const icpcInput = 'E-ICPC';
      expect(resolveQuickCode(icpcInput)).toEqual({
        code: 'E-ICPC',
        path: '/events/icpc',
        title: '国际大学生程序设计竞赛（ICPC）',
        breadcrumb: 'SCSWiki 活动与竞赛 → ICPC',
      });
      expect(searchCatalog(icpcInput)).toEqual([
        {
          title: '国际大学生程序设计竞赛（ICPC）',
          href: '/events/icpc',
          note: '活动口令 #E-ICPC',
          isQuickCode: true,
        },
      ]);
    });

    it('returns empty for unknown or malformed quick codes', () => {
      for (const invalid of ['#M-UNKNOWN-999', '＃Ｅ－ＮＯＴＦＯＵＮＤ', '#Z-123', '', '   ']) {
        expect(resolveQuickCode(invalid), invalid).toBeNull();
        expect(searchCatalog(invalid), invalid).toEqual([]);
      }
    });
  });

  describe('legacyHrefs lookup (findMovedMaterialFile)', () => {
    const legacyZipPath =
      '/materials/web-frontend/web-frontend-white-house-project-2025-cohort.zip';
    const legacyCjkPath = '/materials/web-frontend/前端实训旧归档.zip';
    const expectedMoved = {
      title: 'Web前端白宫项目 2025 级课程实训归档',
      href: 'https://files.scswiki.com/public/materials/web-frontend/bbe14b5e536c-web-frontend-white-house-project-2025-cohort.zip',
      format: 'ZIP',
      size: 91_195_122,
    };

    const fixtureMaterials: Record<string, CourseMaterials> = {
      'web-frontend': {
        title: 'Web前端程序设计',
        directory: 'web-frontend',
        categories: [
          {
            title: '实验资料',
            description: '课程项目与实验参考',
            resources: [
              {
                title: '白宫项目归档',
                description: '2025 级实训项目参考',
                status: '已核验',
                files: [
                  {
                    ...expectedMoved,
                    legacyHrefs: [legacyZipPath, legacyCjkPath],
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    it('matches migrated legacyHrefs across root base, /wiki/ subpath base, ?query#hash, and URL-encoded paths', () => {
      // 1. Root base '/'
      expect(findMovedMaterialFile(legacyZipPath, '/', fixtureMaterials)).toEqual(expectedMoved);

      // 2. Subpath base '/wiki/'
      expect(findMovedMaterialFile(`/wiki${legacyZipPath}`, '/wiki/', fixtureMaterials)).toEqual(
        expectedMoved,
      );
      expect(
        findMovedMaterialFile(`/other${legacyZipPath}`, '/wiki/', fixtureMaterials),
      ).toBeNull();

      // 3. With ?query and #hash
      expect(
        findMovedMaterialFile(
          `/wiki${legacyZipPath}?ref=bookmark&v=1#download`,
          '/wiki/',
          fixtureMaterials,
        ),
      ).toEqual(expectedMoved);

      // 4. URL-encoded ASCII & UTF-8 paths
      const encodedHyphenPath =
        '/materials/web-frontend/web-frontend-white-house-project-2025%2Dcohort.zip';
      expect(findMovedMaterialFile(encodedHyphenPath, '/', fixtureMaterials)).toEqual(
        expectedMoved,
      );

      const encodedCjkPath = `/materials/web-frontend/${encodeURIComponent('前端实训旧归档.zip')}?x=1#top`;
      expect(findMovedMaterialFile(encodedCjkPath, '/', fixtureMaterials)).toEqual(expectedMoved);
    });

    it('returns null for non-migrated or empty paths', () => {
      expect(
        findMovedMaterialFile('/materials/web-frontend/non-existent.pdf', '/', fixtureMaterials),
      ).toBeNull();
      expect(findMovedMaterialFile('/start/faq', '/', fixtureMaterials)).toBeNull();
      expect(findMovedMaterialFile('', '/', fixtureMaterials)).toBeNull();
    });
  });
});
