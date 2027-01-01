import type { z } from 'zod';
import type {
  contributionsResponseSchema,
  createBindCodeResponseSchema,
  LedgerEntry,
  notificationsResponseSchema,
  pageContributorsResponseSchema,
  PublicProfile,
  qqBindingsResponseSchema,
  updateProfileResponseSchema,
} from '@scswiki/shared/contracts/profile';
import { mockStudentUser } from './auth';

export const mockOwnProfileResponse: z.infer<typeof updateProfileResponseSchema> = {
  user: {
    ...mockStudentUser,
    bio: '西华师大计科 2024 级本科生，关注操作系统、计算机网络与算法竞赛资料整理。',
    isProfilePublic: true,
    isOnLeaderboard: true,
  },
};

export const mockPublicProfilesByHandle: Record<string, PublicProfile> = {
  linzhixing: {
    handle: 'linzhixing',
    displayName: '林知行',
    avatarUrl: null,
    bio: '西华师大计科 2024 级本科生，关注操作系统、计算机网络与算法竞赛资料整理。',
    joinedAt: '2025-09-10T08:00:00.000Z',
    totalPoints: 185,
    semesterPoints: 155,
    badges: ['legacy_contributor'],
    contributions: [
      {
        type: 'course_material',
        title: '离散数学图论与树章节课后习题详解',
        pagePath: '/materials/discrete-mathematics',
        points: 40,
        approvedAt: '2026-10-12T10:30:00.000Z',
      },
      {
        type: 'page_revision',
        title: '补充新生校园网锐捷客户端 Linux 配置步骤',
        pagePath: '/campus/network',
        points: 25,
        approvedAt: '2026-09-28T14:15:00.000Z',
      },
      {
        type: 'quick_fix',
        title: '快速纠错：更新教务处选课系统常用入口说明',
        pagePath: '/start/faq',
        points: 10,
        approvedAt: '2026-09-18T09:05:00.000Z',
      },
    ],
  },
  chensiyuan: {
    handle: 'chensiyuan',
    displayName: '陈思源',
    avatarUrl: null,
    bio: 'SCSWiki 维护组成员，主要维护专业核心课资料库与新生导学。',
    joinedAt: '2025-03-01T08:00:00.000Z',
    totalPoints: 420,
    semesterPoints: 420,
    badges: ['legacy_contributor'],
    contributions: [
      {
        type: 'course_material',
        title: '操作系统历年真题与复习资料合集',
        pagePath: '/materials/computer-os',
        points: 50,
        approvedAt: '2026-10-08T11:20:00.000Z',
      },
      {
        type: 'faq_guide',
        title: '计算机学院专业核心课学习路线图',
        pagePath: '/study/core-roadmap',
        points: 80,
        approvedAt: '2026-09-20T16:00:00.000Z',
      },
    ],
  },
  zhoumingyuan: {
    handle: 'zhoumingyuan',
    displayName: '周明远',
    avatarUrl: null,
    bio: '负责办事指南、转专业与升学推免栏目内容核验。',
    joinedAt: '2025-04-12T08:00:00.000Z',
    totalPoints: 365,
    semesterPoints: 365,
    badges: ['legacy_contributor'],
    contributions: [
      {
        type: 'page_revision',
        title: '2026 转专业与推免申请完全指南',
        pagePath: '/services/transfer-major',
        points: 30,
        approvedAt: '2026-10-05T09:40:00.000Z',
      },
    ],
  },
  wuyutong: {
    handle: 'wuyutong',
    displayName: '吴雨桐',
    avatarUrl: null,
    bio: '整理计网 Wireshark 抓包实验与数据库课程复习提纲。',
    joinedAt: '2025-09-15T08:00:00.000Z',
    totalPoints: 290,
    semesterPoints: 290,
    badges: ['legacy_contributor'],
    contributions: [
      {
        type: 'course_material',
        title: '计算机网络实验抓包与课后题精解',
        pagePath: '/materials/computer-network',
        points: 45,
        approvedAt: '2026-10-10T13:10:00.000Z',
      },
    ],
  },
  zhanghaoran: {
    handle: 'zhanghaoran',
    displayName: '张浩然',
    avatarUrl: null,
    bio: 'ACM 集训队成员，维护算法竞赛与开源之夏活动词条。',
    joinedAt: '2025-10-01T08:00:00.000Z',
    totalPoints: 150,
    semesterPoints: 150,
    badges: [],
    contributions: [
      {
        type: 'event_entry',
        title: '蓝桥杯与算法竞赛校内备赛路线',
        pagePath: '/events/lanqiao',
        points: 30,
        approvedAt: '2026-10-03T18:00:00.000Z',
      },
    ],
  },
  limingzhe: {
    handle: 'limingzhe',
    displayName: '李明哲',
    avatarUrl: null,
    bio: '热心补充校园生活与实验室开放时间。',
    joinedAt: '2026-03-08T08:00:00.000Z',
    totalPoints: 120,
    semesterPoints: 120,
    badges: ['legacy_contributor'],
    contributions: [
      {
        type: 'page_revision',
        title: '行署校区实验室与机房开放时间修订',
        pagePath: '/start/sh',
        points: 20,
        approvedAt: '2026-09-25T10:15:00.000Z',
      },
    ],
  },
  zhaowanqing: {
    handle: 'zhaowanqing',
    displayName: '赵婉清',
    avatarUrl: null,
    bio: '2026 级新生共建者，记录大一程序设计入门踩坑笔记。',
    joinedAt: '2026-09-05T08:00:00.000Z',
    totalPoints: 75,
    semesterPoints: 75,
    badges: [],
    contributions: [
      {
        type: 'faq_guide',
        title: 'C 语言程序设计上机环境配置 FAQ',
        pagePath: '/faq/community',
        points: 25,
        approvedAt: '2026-09-30T15:50:00.000Z',
      },
    ],
  },
};

export const mockPublicProfileResponse: PublicProfile = mockPublicProfilesByHandle.linzhixing!;

export const mockLedgerEntries: LedgerEntry[] = [
  {
    id: 'e2d41001-5a1b-4c2d-8e3f-112233445501',
    kind: 'award',
    points: 40,
    pointReason: 'course_material',
    semester: '2026-Fall',
    submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e08',
    title: '离散数学图论与树章节课后习题详解',
    mergedIntoLedgerId: null,
    note: '排版清晰、推导完整，评定高质量资料奖励',
    createdAt: '2026-10-12T10:30:00.000Z',
  },
  {
    id: 'e2d41001-5a1b-4c2d-8e3f-112233445502',
    kind: 'award',
    points: 25,
    pointReason: 'page_revision',
    semester: '2026-Fall',
    submissionId: null,
    title: '补充新生校园网锐捷客户端 Linux 配置步骤',
    mergedIntoLedgerId: null,
    note: null,
    createdAt: '2026-09-28T14:15:00.000Z',
  },
  {
    id: 'e2d41001-5a1b-4c2d-8e3f-112233445503',
    kind: 'award',
    points: 90,
    pointReason: 'major_guide',
    semester: '2026-Fall',
    submissionId: null,
    title: '计算机学院大一上学期编程工具链与开发环境导学',
    mergedIntoLedgerId: null,
    note: '体系完整的新生实操指南',
    createdAt: '2026-09-12T08:40:00.000Z',
  },
  {
    id: 'e2d41001-5a1b-4c2d-8e3f-112233445504',
    kind: 'legacy_award',
    points: 30,
    pointReason: null,
    semester: '2026-Spring',
    submissionId: null,
    title: null,
    mergedIntoLedgerId: null,
    note: '认领 GitHub 仓库历史 Commit 荣誉贡献值（6 次提交）',
    createdAt: '2026-09-05T08:21:00.000Z',
  },
];

export const mockContributionsResponse: z.infer<typeof contributionsResponseSchema> = {
  items: mockLedgerEntries,
  nextCursor: null,
  totalPoints: 185,
  bySemester: [
    { semester: '2026-Fall', points: 155 },
    { semester: '2026-Spring', points: 30 },
  ],
};

export const mockNotificationsResponse: z.infer<typeof notificationsResponseSchema> = {
  items: [
    {
      id: 'f1a22001-6b2c-4d3e-9f40-223344556601',
      kind: 'submission.approved',
      payload: {
        submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e08',
        title: '离散数学图论与树章节课后习题详解',
        points: 40,
      },
      readAt: null,
      createdAt: '2026-10-12T10:30:05.000Z',
    },
    {
      id: 'f1a22001-6b2c-4d3e-9f40-223344556602',
      kind: 'submission.changes_requested',
      payload: {
        submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e07',
        title: 'C 语言程序设计上机环境配置常见问题',
        noteToAuthor: '请补充 VS Code MinGW-w64 中文路径报错的具体解决步骤。',
      },
      readAt: null,
      createdAt: '2026-10-16T09:15:00.000Z',
    },
    {
      id: 'f1a22001-6b2c-4d3e-9f40-223344556603',
      kind: 'git_claim.decided',
      payload: {
        authorName: 'linzhixing-cwnu',
        decision: 'verified',
        awardedPoints: 30,
      },
      readAt: '2026-09-06T10:00:00.000Z',
      createdAt: '2026-09-05T08:21:10.000Z',
    },
  ],
  nextCursor: null,
  unreadCount: 2,
};

export const mockBindCodeResponse: z.infer<typeof createBindCodeResponseSchema> = {
  code: '7KX2QM',
  command: '/bind 7KX2QM',
  expiresAt: '2026-10-18T06:40:00.000Z',
};

export const mockQqBindingsResponse: z.infer<typeof qqBindingsResponseSchema> = {
  items: [
    {
      id: 'a3b43001-7c3d-4e4f-8a51-334455667701',
      botName: 'SCSWiki 学院知识库助手',
      platform: 'qq_official',
      externalIdKind: 'member_openid',
      externalUserMasked: 'A1B2…84F0',
      boundAt: '2026-09-10T12:00:00.000Z',
    },
  ],
  nextCursor: null,
};

export const mockPageContributorsResponse: z.infer<typeof pageContributorsResponseSchema> = {
  path: '/start/faq',
  items: [
    {
      displayName: '陈思源',
      handle: 'chensiyuan',
      avatarUrl: null,
      source: 'git_history',
      contributionCount: 5,
      lastContributedAt: '2026-10-08T11:20:00.000Z',
    },
    {
      displayName: '周明远',
      handle: 'zhoumingyuan',
      avatarUrl: null,
      source: 'git_history',
      contributionCount: 4,
      lastContributedAt: '2026-10-05T09:40:00.000Z',
    },
    {
      displayName: '林知行',
      handle: 'linzhixing',
      avatarUrl: null,
      source: 'submission',
      contributionCount: 2,
      lastContributedAt: '2026-10-12T10:30:00.000Z',
    },
    {
      displayName: '吴雨桐',
      handle: 'wuyutong',
      avatarUrl: null,
      source: 'submission',
      contributionCount: 1,
      lastContributedAt: '2026-10-10T13:10:00.000Z',
    },
  ],
};
