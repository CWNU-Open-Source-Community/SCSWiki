import type { LeaderboardEntry, LeaderboardResponse } from '@scswiki/shared/contracts/leaderboard';

export type ContributorShowcaseMeta = {
  titleTag: string;
  tagTone: 'brand' | 'indigo' | 'success' | 'neutral';
  verifiedProviders: ReadonlyArray<'github' | 'email'>;
  featuredEntryTitle: string;
  featuredEntryPath: string;
};

export const mockLeaderboardEntries: LeaderboardEntry[] = [
  {
    rank: 1,
    user: {
      handle: 'chensiyuan',
      displayName: '陈思源',
      avatarUrl: null,
    },
    points: 420,
    approvedCount: 16,
  },
  {
    rank: 2,
    user: {
      handle: 'zhoumingyuan',
      displayName: '周明远',
      avatarUrl: null,
    },
    points: 365,
    approvedCount: 13,
  },
  {
    rank: 3,
    user: {
      handle: 'wuyutong',
      displayName: '吴雨桐',
      avatarUrl: null,
    },
    points: 290,
    approvedCount: 11,
  },
  {
    rank: 4,
    user: {
      handle: 'linzhixing',
      displayName: '林知行',
      avatarUrl: null,
    },
    points: 185,
    approvedCount: 7,
  },
  {
    rank: 5,
    user: {
      handle: 'zhanghaoran',
      displayName: '张浩然',
      avatarUrl: null,
    },
    points: 150,
    approvedCount: 6,
  },
  {
    rank: 6,
    user: {
      handle: 'limingzhe',
      displayName: '李明哲',
      avatarUrl: null,
    },
    points: 120,
    approvedCount: 5,
  },
  {
    rank: 7,
    user: {
      handle: 'zhaowanqing',
      displayName: '赵婉清',
      avatarUrl: null,
    },
    points: 75,
    approvedCount: 3,
  },
];

export const mockSemesterLeaderboardResponse: LeaderboardResponse = {
  scope: 'semester',
  semester: '2026-Fall',
  generatedAt: '2026-10-18T06:20:00.000Z',
  items: mockLeaderboardEntries,
  nextCursor: null,
};

export const mockAllTimeLeaderboardResponse: LeaderboardResponse = {
  scope: 'all',
  semester: null,
  generatedAt: '2026-10-18T06:20:00.000Z',
  items: [
    { ...mockLeaderboardEntries[0]!, points: 540, approvedCount: 21 },
    { ...mockLeaderboardEntries[1]!, points: 465, approvedCount: 18 },
    { ...mockLeaderboardEntries[2]!, points: 340, approvedCount: 14 },
    { ...mockLeaderboardEntries[3]!, points: 215, approvedCount: 9 },
    { ...mockLeaderboardEntries[4]!, points: 180, approvedCount: 8 },
    { ...mockLeaderboardEntries[5]!, points: 140, approvedCount: 6 },
    { ...mockLeaderboardEntries[6]!, points: 75, approvedCount: 3 },
  ],
  nextCursor: null,
};

export const mockEmptyLeaderboardResponse: LeaderboardResponse = {
  scope: 'semester',
  semester: '2025-Spring',
  generatedAt: '2026-10-18T06:20:00.000Z',
  items: [],
  nextCursor: null,
};

/**
 * Rich showcase metadata aligned with `brief.md` v01 for LeaderboardView,
 * keeping the wire response 100% compliant with `leaderboardResponseSchema`.
 */
export const mockContributorShowcaseMeta: Readonly<Record<string, ContributorShowcaseMeta>> = {
  chensiyuan: {
    titleTag: '资料拓荒者',
    tagTone: 'brand',
    verifiedProviders: ['github', 'email'],
    featuredEntryTitle: '操作系统历年真题与复习资料合集',
    featuredEntryPath: '/materials/computer-os',
  },
  zhoumingyuan: {
    titleTag: '核心导学作者',
    tagTone: 'indigo',
    verifiedProviders: ['github'],
    featuredEntryTitle: '2026 转专业与推免申请完全指南',
    featuredEntryPath: '/services/transfer-major',
  },
  wuyutong: {
    titleTag: '资料拓荒者',
    tagTone: 'brand',
    verifiedProviders: ['github', 'email'],
    featuredEntryTitle: '计算机网络实验抓包与课后题精解',
    featuredEntryPath: '/materials/computer-network',
  },
  linzhixing: {
    titleTag: '热心勘误员',
    tagTone: 'success',
    verifiedProviders: ['github', 'email'],
    featuredEntryTitle: '操作系统期末核心考点与进程调度复习整理',
    featuredEntryPath: '/materials/computer-os',
  },
  zhanghaoran: {
    titleTag: '核心导学作者',
    tagTone: 'indigo',
    verifiedProviders: ['email'],
    featuredEntryTitle: '蓝桥杯与算法竞赛校内备赛路线',
    featuredEntryPath: '/events/lanqiao',
  },
  limingzhe: {
    titleTag: '热心勘误员',
    tagTone: 'neutral',
    verifiedProviders: ['github'],
    featuredEntryTitle: '行署校区实验室与机房开放时间修订',
    featuredEntryPath: '/start/sh',
  },
  zhaowanqing: {
    titleTag: '新人共建者',
    tagTone: 'neutral',
    verifiedProviders: ['email'],
    featuredEntryTitle: 'C 语言程序设计上机环境配置 FAQ',
    featuredEntryPath: '/faq/community',
  },
};

export function deriveContributorTitle(
  points: number,
  approvedCount: number,
): { titleTag: string; tagTone: 'brand' | 'indigo' | 'success' | 'neutral' } {
  if (points >= 280) {
    return { titleTag: '资料拓荒者', tagTone: 'brand' };
  }
  if (points >= 190 || (points >= 150 && approvedCount >= 6)) {
    return { titleTag: '核心导学作者', tagTone: 'indigo' };
  }
  if (points >= 100 || approvedCount >= 4) {
    return { titleTag: '热心勘误员', tagTone: 'success' };
  }
  return { titleTag: '新人共建者', tagTone: 'neutral' };
}
