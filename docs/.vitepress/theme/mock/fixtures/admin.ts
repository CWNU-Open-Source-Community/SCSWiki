import type { z } from 'zod';
import type {
  adminGitClaimDecisionResponseSchema,
  AdminGitClaimItem,
  adminGitClaimsListResponseSchema,
  AdminSubmissionDetail,
  approveResponseSchema,
  claimResponseSchema,
  GitSyncJob,
  gitSyncDetailResponseSchema,
  gitSyncJobResponseSchema,
  gitSyncListResponseSchema,
  QueueItem,
  queueResponseSchema,
  reviewCommentResponseSchema,
  reviewDecisionResponseSchema,
} from '@scswiki/shared/contracts/admin';
import type { attachmentDownloadResponseSchema } from '@scswiki/shared/contracts/attachments';
import {
  mockAttachmentDmPdf,
  mockAttachmentNetZip,
  mockAttachmentOsPdf,
  mockSubmissionsDetailList,
} from './submissions';

const queueAuthorsBySubmissionId: Record<
  string,
  { handle: string; displayName: string; totalPoints: number; approvedCount: number }
> = {
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01': {
    handle: 'linzhixing',
    displayName: '林知行',
    totalPoints: 185,
    approvedCount: 7,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02': {
    handle: 'chensiyuan',
    displayName: '陈思源',
    totalPoints: 420,
    approvedCount: 16,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e03': {
    handle: 'wuyutong',
    displayName: '吴雨桐',
    totalPoints: 290,
    approvedCount: 11,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e04': {
    handle: 'zhanghaoran',
    displayName: '张浩然',
    totalPoints: 150,
    approvedCount: 6,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e05': {
    handle: 'limingzhe',
    displayName: '李明哲',
    totalPoints: 120,
    approvedCount: 5,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e06': {
    handle: 'zhaowanqing',
    displayName: '赵婉清',
    totalPoints: 75,
    approvedCount: 3,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e07': {
    handle: 'linzhixing',
    displayName: '林知行',
    totalPoints: 185,
    approvedCount: 7,
  },
  '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e08': {
    handle: 'linzhixing',
    displayName: '林知行',
    totalPoints: 185,
    approvedCount: 7,
  },
};

export const mockQueueItems: QueueItem[] = [
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01',
    type: 'course_material',
    title: '操作系统期末核心考点与进程调度复习整理',
    status: 'submitted',
    author: { handle: 'linzhixing', displayName: '林知行' },
    submittedAt: '2026-10-18T06:22:00.000Z',
    claim: null,
    canClaim: true,
    attachmentCount: 1,
  },
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02',
    type: 'page_revision',
    title: '更新 2026 年计算机学院转专业考核细则',
    status: 'submitted',
    author: { handle: 'chensiyuan', displayName: '陈思源' },
    submittedAt: '2026-10-18T05:30:00.000Z',
    claim: null,
    canClaim: true,
    attachmentCount: 0,
    submittedVia: 'mcp',
  },
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e03',
    type: 'quick_fix',
    title: '快速纠错：修正行署校区图书馆冬季闭馆时间',
    status: 'submitted',
    author: { handle: 'wuyutong', displayName: '吴雨桐' },
    submittedAt: '2026-10-18T03:20:00.000Z',
    claim: null,
    canClaim: true,
    attachmentCount: 0,
    submittedVia: 'cli',
  },
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e04',
    type: 'event_entry',
    title: '补充第十七届蓝桥杯校内选拔赛报名指南',
    status: 'submitted',
    author: { handle: 'zhanghaoran', displayName: '张浩然' },
    submittedAt: '2026-10-17T13:40:00.000Z',
    claim: null,
    canClaim: true,
    attachmentCount: 0,
  },
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e05',
    type: 'course_material',
    title: '计算机网络自顶向下实验抓包报告模板',
    status: 'in_review',
    author: { handle: 'limingzhe', displayName: '李明哲' },
    submittedAt: '2026-10-17T08:15:00.000Z',
    claim: {
      reviewer: '周明远',
      expiresAt: '2026-10-18T07:05:00.000Z',
      isMine: true,
    },
    canClaim: false,
    attachmentCount: 1,
  },
  {
    id: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e06',
    type: 'page_revision',
    title: '补充新生校园网锐捷认证常见报错排查',
    status: 'submitted',
    author: { handle: 'zhaowanqing', displayName: '赵婉清' },
    submittedAt: '2026-10-17T05:10:00.000Z',
    claim: null,
    canClaim: true,
    attachmentCount: 0,
  },
];

export const mockAdminQueueResponse: z.infer<typeof queueResponseSchema> = {
  items: mockQueueItems,
  nextCursor: null,
};

const sub1 = mockSubmissionsDetailList[0]!;
const sub2 = mockSubmissionsDetailList[1]!;
const sub3 = mockSubmissionsDetailList[2]!;
const sub4 = mockSubmissionsDetailList[3]!;
const sub5 = mockSubmissionsDetailList[4]!;
const sub6 = mockSubmissionsDetailList[5]!;
const sub7 = mockSubmissionsDetailList[6]!;
const sub8 = mockSubmissionsDetailList[7]!;

export const mockAdminSubmissionDetailOs: AdminSubmissionDetail = {
  submission: {
    ...sub1,
    attachments: [
      {
        ...mockAttachmentOsPdf,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'clean',
          entries: null,
          inflatedBytes: null,
          engine: 'virustotal',
          summary: '0/72 报毒',
          malicious: 0,
          suspicious: 0,
          harmless: 65,
          undetected: 7,
          totalEngines: 72,
          reportUrl:
            'https://www.virustotal.com/gui/file/9f2c8e1a4b3d5c6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6',
        },
      },
    ],
  },
  author: queueAuthorsBySubmissionId[sub1.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: { kind: 'none' },
  previousRevision: null,
  points: [
    {
      reason: 'course_material',
      min: 30,
      max: 50,
      default: 40,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {
    [mockAttachmentOsPdf.id]: 'computer-os-material-1',
  },
  history: [],
  aiPrereview: {
    enabled: true,
    status: 'completed',
    revisionNo: 1,
    model: 'gemini-3.5-flash-lite',
    generatedAt: '2026-10-18T06:22:18.000Z',
    updatedAt: '2026-10-18T06:22:18.000Z',
    error: null,
    report: {
      riskLevel: 'low',
      summary:
        '资料结构清晰，授权声明完整（本人原创 CC BY-SA 4.0），静态预检与内容抽检均未发现个人学号、手机号或群号泄露。建议维护者常规核对 PDF 排版完整性后按档评定贡献值。',
      findings: [],
    },
    staticChecks: {
      archiveEntries: 0,
      htmlPages: 0,
      markdownFiles: 0,
      declaredPageCounts: [],
      pageCountMismatch: null,
      brokenRelativeLinks: [],
      externalDomains: [],
      nonReservedEmails: [],
      sensitivePatterns: [],
      imageCount: 0,
      exifImageCount: 0,
      gpsImageCount: 0,
      exifImages: [],
      sampledImages: 0,
      promptInjectionSuspected: false,
    },
  },
};

export const mockAdminSubmissionDetailRevision: AdminSubmissionDetail = {
  submission: {
    ...sub2,
    attachments: [],
  },
  author: queueAuthorsBySubmissionId[sub2.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: {
    kind: 'markdown',
    before: [
      '## 申请基本条件',
      '',
      '- 全日制普通本科一年级或二年级在籍学生，无违纪处分记录。',
      '- 原专业已修必修课程全部合格，学分绩点符合学院当年公布的准入要求。',
      '',
      '## 考核方式与成绩计算',
      '',
      '计算机学院转专业综合考核由笔试（占 60%）与面试（占 40%）两部分组成：',
      '',
      '1. 笔试考察程序设计基础与高等数学。',
      '2. 面试重点考察专业学习规划及综合能力。',
    ].join('\n'),
    after: String(sub2.payload.proposedBody ?? ''),
    current: [
      '## 申请基本条件',
      '',
      '- 全日制普通本科一年级或二年级在籍学生，无违纪处分记录。',
      '- 原专业已修必修课程全部合格，学分绩点符合学院当年公布的准入要求。',
      '',
      '## 考核方式与成绩计算',
      '',
      '计算机学院转专业综合考核由笔试（占 60%）与面试（占 40%）两部分组成：',
      '',
      '1. 笔试考察程序设计基础与高等数学。',
      '2. 面试重点考察专业学习规划及综合能力。',
    ].join('\n'),
    currentSha256: '8f3c21a4b9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a',
  },
  previousRevision: null,
  points: [
    {
      reason: 'page_revision',
      min: 15,
      max: 30,
      default: 20,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {},
  history: [],
};

export const mockAdminSubmissionDetailQuickFix: AdminSubmissionDetail = {
  submission: {
    ...sub3,
    attachments: [],
  },
  author: queueAuthorsBySubmissionId[sub3.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: {
    kind: 'quote',
    before: '行署校区图书馆冬季闭馆时间：22:00',
    after: '行署校区图书馆冬季闭馆时间：22:30',
    matchCount: 1,
  },
  previousRevision: null,
  points: [
    {
      reason: 'quick_fix',
      min: 5,
      max: 10,
      default: 5,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {},
  history: [],
};

export const mockAdminSubmissionDetailEvent: AdminSubmissionDetail = {
  submission: {
    ...sub4,
    attachments: [],
  },
  author: queueAuthorsBySubmissionId[sub4.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: { kind: 'none' },
  previousRevision: null,
  points: [
    {
      reason: 'event_entry',
      min: 15,
      max: 30,
      default: 20,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {},
  history: [],
};

export const mockAdminSubmissionDetailNet: AdminSubmissionDetail = {
  submission: {
    ...sub5,
    attachments: [
      {
        ...mockAttachmentNetZip,
        scan: {
          detectedMime: 'application/zip',
          sha256Verified: true,
          av: 'clean',
          entries: 12,
          inflatedBytes: 6_815_744,
          engine: 'virustotal',
          summary: '0/70 报毒',
          malicious: 0,
          suspicious: 0,
          harmless: 64,
          undetected: 6,
          totalEngines: 70,
          reportUrl:
            'https://www.virustotal.com/gui/file/3a4b5c6d7e8f90123456789abcdef0123456789abcdef0123456789abcdef012',
        },
      },
    ],
  },
  author: queueAuthorsBySubmissionId[sub5.id]!,
  warnings: [],
  resolution: null,
  claim: {
    reviewer: '周明远',
    expiresAt: '2026-10-18T07:05:00.000Z',
    isMine: true,
  },
  diff: { kind: 'none' },
  previousRevision: null,
  points: [
    {
      reason: 'course_material',
      min: 30,
      max: 50,
      default: 35,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {
    [mockAttachmentNetZip.id]: 'computer-network-material-1',
  },
  history: [
    {
      action: 'claim',
      revisionNo: 1,
      reviewer: '周明远',
      noteToAuthor: null,
      createdAt: '2026-10-18T06:05:00.000Z',
    },
  ],
};

export const mockAdminSubmissionDetailConflict: AdminSubmissionDetail = {
  submission: {
    ...sub6,
    attachments: [],
  },
  author: queueAuthorsBySubmissionId[sub6.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: {
    kind: 'markdown',
    before: [
      '## 常见断网与认证失败排查',
      '',
      '1. **提示网卡绑定冲突**：请关闭热点共享软件后重新登录客户端。',
    ].join('\n'),
    after: String(sub6.payload.proposedBody ?? ''),
    current: [
      '## 常见断网与认证失败排查',
      '',
      '1. **提示多网卡冲突或代理软件拦截**：请先退出代理客户端并禁用虚拟网卡。',
      '2. **夜间断网说明**：本科生宿舍区周日至周四 23:30 定时断网。',
    ].join('\n'),
    currentSha256: '4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c',
  },
  previousRevision: null,
  points: [
    {
      reason: 'page_revision',
      min: 15,
      max: 30,
      default: 15,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {},
  history: [],
};

export const mockAdminSubmissionDetailFaqChanges: AdminSubmissionDetail = {
  submission: {
    ...sub7,
    attachments: [],
  },
  author: queueAuthorsBySubmissionId[sub7.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: { kind: 'none' },
  previousRevision: null,
  points: [
    {
      reason: 'faq_guide',
      min: 15,
      max: 30,
      default: 20,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {},
  history: [
    {
      action: 'request_changes',
      revisionNo: 1,
      reviewer: '周明远',
      noteToAuthor:
        '请补充以下两处排查细节：\n1. VS Code launch.json 中 externalConsole 的对应排查提示\n2. 说明 MinGW-w64 推荐安装路径示例',
      createdAt: '2026-10-16T09:15:00.000Z',
    },
  ],
  aiPrereview: {
    enabled: true,
    status: 'completed',
    revisionNo: 1,
    model: 'gemini-3.5-flash-lite',
    generatedAt: '2026-10-15T14:00:12.000Z',
    updatedAt: '2026-10-15T14:00:12.000Z',
    error: null,
    report: {
      riskLevel: 'low',
      summary: '内容聚焦 C 语言上机环境中文路径排查，无隐私与外链风险。',
      findings: [],
    },
    staticChecks: null,
  },
};

export const mockAdminSubmissionDetailDmApproved: AdminSubmissionDetail = {
  submission: {
    ...sub8,
    attachments: [
      {
        ...mockAttachmentDmPdf,
        scan: {
          detectedMime: 'application/pdf',
          sha256Verified: true,
          av: 'clean',
          entries: null,
          inflatedBytes: null,
          engine: 'virustotal',
          summary: '0/72 报毒',
          malicious: 0,
          suspicious: 0,
          harmless: 67,
          undetected: 5,
          totalEngines: 72,
          reportUrl:
            'https://www.virustotal.com/gui/file/77ab4c1e3d0a4bb08d2f1c1f8f0b9e1277ab4c1e3d0a4bb08d2f1c1f8f0b9e12',
        },
      },
    ],
  },
  author: queueAuthorsBySubmissionId[sub8.id]!,
  warnings: [],
  resolution: null,
  claim: null,
  diff: { kind: 'none' },
  previousRevision: null,
  points: [
    {
      reason: 'course_material',
      min: 30,
      max: 50,
      default: 40,
      mergedIntoLedgerId: null,
    },
  ],
  publicNames: {
    [mockAttachmentDmPdf.id]: 'discrete-mathematics-graph-solutions',
  },
  history: [
    {
      action: 'approve',
      revisionNo: 1,
      reviewer: '周明远',
      noteToAuthor: '证明步骤严谨清晰，感谢贡献！',
      internalNote: '已核对离散数学教材第 7-8 章习题题号无误，原创手写排版清晰。',
      createdAt: '2026-10-12T10:30:00.000Z',
    },
  ],
  aiPrereview: {
    enabled: true,
    status: 'completed',
    revisionNo: 1,
    model: 'gemini-3.5-flash-lite',
    generatedAt: '2026-10-11T16:20:15.000Z',
    updatedAt: '2026-10-11T16:20:15.000Z',
    error: null,
    report: {
      riskLevel: 'low',
      summary: '习题解答推导完整，CC BY-SA 4.0 原创授权明确，未检出个人信息。',
      findings: [],
    },
    staticChecks: null,
  },
};

export const mockAdminSubmissionDetailsById: Record<string, AdminSubmissionDetail> = {
  [sub1.id]: mockAdminSubmissionDetailOs,
  [sub2.id]: mockAdminSubmissionDetailRevision,
  [sub3.id]: mockAdminSubmissionDetailQuickFix,
  [sub4.id]: mockAdminSubmissionDetailEvent,
  [sub5.id]: mockAdminSubmissionDetailNet,
  [sub6.id]: mockAdminSubmissionDetailConflict,
  [sub7.id]: mockAdminSubmissionDetailFaqChanges,
  [sub8.id]: mockAdminSubmissionDetailDmApproved,
};

export const mockClaimResponse: z.infer<typeof claimResponseSchema> = {
  claim: {
    reviewer: '周明远',
    expiresAt: '2026-10-18T07:30:00.000Z',
    isMine: true,
  },
};

export const mockApproveResponse: z.infer<typeof approveResponseSchema> = {
  submission: {
    id: sub1.id,
    status: 'approved',
    awardedPoints: 40,
    gitSyncStatus: 'pending',
  },
  ledgerEntryId: 'e2d41001-5a1b-4c2d-8e3f-112233445599',
  mergedIntoLedgerId: null,
  semester: '2026-Fall',
  knowledge: {
    patchId: 'f9a13001-8d4e-4f50-9b62-445566778801',
    live: true,
  },
};

export const mockReviewDecisionResponse: z.infer<typeof reviewDecisionResponseSchema> = {
  submission: {
    id: sub1.id,
    status: 'changes_requested',
    awardedPoints: null,
    gitSyncStatus: 'not_required',
  },
};

export const mockReviewCommentResponse: z.infer<typeof reviewCommentResponseSchema> = {
  review: {
    action: 'comment',
    revisionNo: 1,
    reviewer: '周明远',
    noteToAuthor: null,
    internalNote: '已核验文件无水印且章节目录完整。',
    createdAt: '2026-10-18T06:28:00.000Z',
  },
};

export const mockAttachmentDownloadResponse: z.infer<typeof attachmentDownloadResponseSchema> = {
  url: 'https://files.scswiki.com/public/materials/computer-os/9f2c8e1a4b3d-computer-os-review.pdf',
  expiresAt: '2026-10-18T06:35:00.000Z',
};

export const mockGitSyncJobs: GitSyncJob[] = [
  {
    id: 'b4c54001-8d4e-4f50-9b62-556677889901',
    submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e08',
    title: '离散数学图论与树章节课后习题详解',
    status: 'synced',
    batchId: 'c5d65001-9e5f-4061-8c73-667788990001',
    branch: 'bot/community-sync-20261012',
    prNumber: 142,
    prUrl: 'https://github.com/CWNU-Open-Source-Community/SCSWiki/pull/142',
    attempts: 1,
    nextAttemptAt: '2026-10-12T10:35:00.000Z',
    lastErrorCode: null,
    lastErrorMessage: null,
    updatedAt: '2026-10-12T10:35:00.000Z',
  },
  {
    id: 'b4c54001-8d4e-4f50-9b62-556677889902',
    submissionId: '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e06',
    title: '补充新生校园网锐捷认证常见报错排查',
    status: 'failed_retryable',
    batchId: null,
    branch: 'bot/community-sync-20261018',
    prNumber: null,
    prUrl: null,
    attempts: 2,
    nextAttemptAt: '2026-10-18T06:45:00.000Z',
    lastErrorCode: 'base_conflict',
    lastErrorMessage: '目标文件 docs/campus/network.md 在 main 分支发生合并冲突，请确认合并正文。',
    updatedAt: '2026-10-18T06:15:00.000Z',
  },
];

export const mockGitSyncListResponse: z.infer<typeof gitSyncListResponseSchema> = {
  items: mockGitSyncJobs,
  nextCursor: null,
};

export const mockGitSyncDetailResponse: z.infer<typeof gitSyncDetailResponseSchema> = {
  job: mockGitSyncJobs[1]!,
  conflict: {
    currentBody: [
      '## 常见断网与认证失败排查',
      '',
      '1. **提示多网卡冲突或代理软件拦截**：请先退出代理客户端并禁用虚拟网卡。',
      '2. **夜间断网说明**：本科生宿舍区周日至周四 23:30 定时断网。',
    ].join('\n'),
    currentSha256: '4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c',
    proposedBody: String(sub6.payload.proposedBody ?? ''),
  },
};

export const mockGitSyncJobResponse: z.infer<typeof gitSyncJobResponseSchema> = {
  job: {
    ...mockGitSyncJobs[1]!,
    status: 'pending',
    lastErrorCode: null,
    lastErrorMessage: null,
  },
};

export const mockAdminGitClaims: AdminGitClaimItem[] = [
  {
    id: 'ddfca041-9b30-4e21-8f55-112233445501',
    authorName: 'Gaoming',
    emailMasked: 'a***@gaomingmac-mini.local',
    evidence: 'admin_review',
    status: 'pending',
    commitCount: 5,
    createdAt: '2026-12-27T08:20:00.000Z',
    user: {
      id: '7e4b9c12-3a55-4d88-9c01-998877665544',
      handle: 'pppwolf',
      displayName: '高明',
    },
    statement: '这是我在 Mac 上使用的本地 Git 提交署名，申请关联至本人账号。',
    decidedAt: null,
    decisionNote: null,
    commitsBySemester: {
      '2026-Fall': 5,
    },
    awardedPoints: 0,
    estimatedPoints: 25,
  },
  {
    id: 'b81e4202-6c41-4a92-9d12-112233445502',
    authorName: 'gaoming',
    emailMasked: 'g***@qq.com',
    evidence: 'admin_review',
    status: 'pending',
    commitCount: 2,
    createdAt: '2026-12-27T08:19:00.000Z',
    user: {
      id: '7e4b9c12-3a55-4d88-9c01-998877665544',
      handle: 'pppwolf',
      displayName: '高明',
    },
    statement: '曾用个人 QQ 邮箱在早期仓库提交过 2 次文档修订，申请合并至同一账号。',
    decidedAt: null,
    decisionNote: null,
    commitsBySemester: {
      '2026-Spring': 2,
    },
    awardedPoints: 0,
    estimatedPoints: 10,
  },
  {
    id: '8b6e1a54-3a1f-4d5f-9c9c-7a4a1d2c3b01',
    authorName: 'linzhixing-cwnu',
    emailMasked: 'lin***@stu.cwnu.edu.cn',
    evidence: 'verified_email',
    status: 'verified',
    commitCount: 6,
    createdAt: '2026-09-05T08:21:00.000Z',
    user: {
      id: '0b8f3f5e-6a53-4c0f-9d0b-0d7c0a7b9a11',
      handle: 'linzhixing',
      displayName: '林知行',
    },
    statement: null,
    decidedAt: '2026-09-05T08:21:00.000Z',
    decisionNote: null,
    commitsBySemester: {
      '2026-Fall': 4,
      '2026-Spring': 2,
    },
    awardedPoints: 30,
    estimatedPoints: 0,
  },
  {
    id: 'c12f3a88-4d50-4e61-9a10-223344556603',
    authorName: 'chensiyuan',
    emailMasked: 'c***@users.noreply.github.com',
    evidence: 'github_noreply_id',
    status: 'verified',
    commitCount: 8,
    createdAt: '2026-09-02T04:10:00.000Z',
    user: {
      id: '3a112233-4455-4666-8777-8899aabbcc01',
      handle: 'chensiyuan',
      displayName: '陈思源',
    },
    statement: null,
    decidedAt: '2026-09-02T04:10:00.000Z',
    decisionNote: null,
    commitsBySemester: {
      '2026-Fall': 8,
    },
    awardedPoints: 40,
    estimatedPoints: 0,
  },
  {
    id: 'd23a4b99-5e61-4f72-8b21-334455667704',
    authorName: 'zhoumingyuan',
    emailMasked: 'z***@users.noreply.github.com',
    evidence: 'github_noreply_id',
    status: 'verified',
    commitCount: 7,
    createdAt: '2026-09-01T11:30:00.000Z',
    user: {
      id: '1c9a4e6f-7b64-4d1a-8e1c-1e8d1b8ca222',
      handle: 'zhoumingyuan',
      displayName: '周明远',
    },
    statement: null,
    decidedAt: '2026-09-01T11:30:00.000Z',
    decisionNote: null,
    commitsBySemester: {
      '2026-Spring': 7,
    },
    awardedPoints: 35,
    estimatedPoints: 0,
  },
  {
    id: 'e34b5caa-6f72-4a83-9c32-445566778805',
    authorName: 'wuyutong-dev',
    emailMasked: 'wu***@outlook.com',
    evidence: 'admin_review',
    status: 'verified',
    commitCount: 4,
    createdAt: '2026-10-12T07:50:00.000Z',
    user: {
      id: '4b223344-5566-4777-8888-99aabbccdd02',
      handle: 'wuyutong',
      displayName: '吴雨桐',
    },
    statement: '大二上学期使用实验室电脑提交的计算机网络实验笔记 PR。',
    decidedAt: '2026-10-12T09:15:00.000Z',
    decisionNote: '已核对 PR #38 提交记录一致',
    commitsBySemester: {
      '2025-Fall': 4,
    },
    awardedPoints: 20,
    estimatedPoints: 0,
  },
];

export const mockAdminGitClaimsListResponse: z.infer<typeof adminGitClaimsListResponseSchema> = {
  items: mockAdminGitClaims.filter((item) => item.status === 'pending'),
  nextCursor: null,
};

export const mockAdminGitClaimDecisionResponse: z.infer<
  typeof adminGitClaimDecisionResponseSchema
> = {
  claim: {
    id: mockAdminGitClaims[0]!.id,
    authorName: mockAdminGitClaims[0]!.authorName,
    emailMasked: mockAdminGitClaims[0]!.emailMasked,
    evidence: mockAdminGitClaims[0]!.evidence,
    status: 'verified',
    commitCount: mockAdminGitClaims[0]!.commitCount,
    createdAt: mockAdminGitClaims[0]!.createdAt,
  },
  awardedPoints: 25,
};
