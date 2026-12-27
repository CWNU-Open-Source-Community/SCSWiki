import type { z } from 'zod';
import {
  adminGitClaimDecisionRequestSchema,
  adminGitClaimDecisionResponseSchema,
  adminGitClaimsListResponseSchema,
  adminGitClaimsQuerySchema,
  type AdminGitClaimItem,
} from '@scswiki/shared/contracts/admin';
import type { GitClaim } from '@scswiki/shared/contracts/auth';
import { legacyAwards } from '@scswiki/shared/points';
import { ROUTES } from '@scswiki/shared/routes';
import { useApi, type ApiClient } from './client';

export type AdminGitClaimsQuery = z.input<typeof adminGitClaimsQuerySchema>;
export type AdminGitClaimsListResult = z.infer<typeof adminGitClaimsListResponseSchema>;
export type AdminGitClaimDecisionInput = z.infer<typeof adminGitClaimDecisionRequestSchema>;
export type AdminGitClaimDecisionResult = z.infer<typeof adminGitClaimDecisionResponseSchema>;
export type { AdminGitClaimItem, GitClaim };

export type ClaimFilterStatus = 'pending' | 'verified' | 'rejected';

export const CLAIM_CARD_EVIDENCE_LABELS: Record<GitClaim['evidence'], string> = {
  admin_review: '人工认领',
  verified_email: '邮箱匹配',
  github_noreply_id: 'GitHub 匹配',
};

export const CLAIM_DETAIL_EVIDENCE_LABELS: Record<GitClaim['evidence'], string> = {
  admin_review: '人工说明核验',
  verified_email: '已验证邮箱自动匹配',
  github_noreply_id: 'GitHub ID 自动匹配',
};

export const CLAIM_STATUS_LABELS: Record<GitClaim['status'], string> = {
  pending: '待审核',
  verified: '已通过',
  rejected: '已驳回',
  revoked: '已撤销',
};

export function formatClaimCode(id: string): string {
  const prefix = id.slice(0, 6).toUpperCase() || '000000';
  return `#CLAIM-${prefix}`;
}

export function claimStatusTagClass(status: GitClaim['status']): string {
  switch (status) {
    case 'verified':
      return 'scs-tag--success';
    case 'rejected':
    case 'revoked':
      return 'scs-tag--danger';
    case 'pending':
      return 'scs-tag--warning';
  }
}

export function claimEvidenceBadgeClass(evidence: GitClaim['evidence']): string {
  switch (evidence) {
    case 'admin_review':
      return 'scs-tag--brand';
    case 'verified_email':
      return 'scs-tag--success';
    case 'github_noreply_id':
      return 'scs-tag--indigo';
  }
}

function semesterChronoRank(semester: string): number {
  const match = /^(\d{4})-(Spring|Fall)$/.exec(semester);
  if (!match) return -1;
  const year = Number(match[1]);
  const termOffset = match[2] === 'Fall' ? 1 : 0;
  return year * 2 + termOffset;
}

export function compareSemestersNewestFirst(a: string, b: string): number {
  const rankA = semesterChronoRank(a);
  const rankB = semesterChronoRank(b);
  if (rankA !== rankB) {
    return rankB - rankA;
  }
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

export function resolveClaimEstimatedPoints(
  claim: Pick<AdminGitClaimItem, 'commitsBySemester'> & { estimatedPoints?: number | null },
): number {
  if (typeof claim.estimatedPoints === 'number' && Number.isFinite(claim.estimatedPoints)) {
    return Math.max(0, Math.min(200, Math.trunc(claim.estimatedPoints)));
  }
  return legacyAwards(claim.commitsBySemester, 0).reduce((sum, entry) => sum + entry.points, 0);
}

export type ClaimSemesterRow = {
  semester: string;
  commits: number;
  points: number;
  pointsText: string;
  isPositive: boolean;
};

export function buildClaimSemesterRows(claim: AdminGitClaimItem): ClaimSemesterRow[] {
  const entries = Object.entries(claim.commitsBySemester).sort(([a], [b]) =>
    compareSemestersNewestFirst(a, b),
  );

  if (entries.length === 0) {
    const fallbackPts =
      claim.status === 'verified'
        ? claim.awardedPoints
        : claim.status === 'pending'
          ? resolveClaimEstimatedPoints(claim)
          : 0;
    return [
      {
        semester: '历史仓库提交',
        commits: claim.commitCount,
        points: fallbackPts,
        pointsText:
          claim.status === 'rejected' || claim.status === 'revoked'
            ? '未发放（申请未通过）'
            : fallbackPts > 0
              ? `+${fallbackPts} 贡献值`
              : '+0 贡献值（已达历史贡献累计 200 分上限）',
        isPositive: fallbackPts > 0,
      },
    ];
  }

  const uncappedPlan = legacyAwards(claim.commitsBySemester, 0);
  const uncappedTotal = uncappedPlan.reduce((sum, item) => sum + item.points, 0);

  const targetTotal =
    claim.status === 'verified'
      ? Math.max(0, claim.awardedPoints)
      : claim.status === 'pending'
        ? resolveClaimEstimatedPoints(claim)
        : 0;

  const inferredAlreadyEarned = targetTotal < uncappedTotal ? Math.max(0, 200 - targetTotal) : 0;
  const allocatedPlan = legacyAwards(claim.commitsBySemester, inferredAlreadyEarned);
  const allocatedBySemester = new Map<string, number>(
    allocatedPlan.map((item) => [item.semester, item.points]),
  );

  return entries.map(([semester, commits]) => {
    const rawPts = Math.min(50, commits * 5);

    if (claim.status === 'rejected' || claim.status === 'revoked') {
      return {
        semester,
        commits,
        points: 0,
        pointsText: `未发放（原预计 +${rawPts} 贡献值）`,
        isPositive: false,
      };
    }

    const pts = allocatedBySemester.get(semester) ?? 0;
    let pointsText: string;
    if (pts > 0) {
      if (pts < rawPts) {
        pointsText = `+${pts} 贡献值（触发账号累计 200 分上限）`;
      } else {
        pointsText = `+${pts} 贡献值（按 5 分/次折算，单学期上限 50 分）`;
      }
    } else if (commits > 0) {
      pointsText = '+0 贡献值（已达历史贡献累计 200 分上限）';
    } else {
      pointsText = '0 贡献值';
    }

    return {
      semester,
      commits,
      points: pts,
      pointsText,
      isPositive: pts > 0,
    };
  });
}

export async function listAdminGitClaims(
  query?: AdminGitClaimsQuery,
  client: ApiClient = useApi(),
): Promise<AdminGitClaimsListResult> {
  const parsedQuery = adminGitClaimsQuerySchema.parse(query ?? {});
  return client.request(ROUTES.adminGitClaims, {
    method: 'GET',
    query: {
      status: parsedQuery.status,
      cursor: parsedQuery.cursor,
      limit: parsedQuery.limit,
    },
    schema: adminGitClaimsListResponseSchema,
  });
}

export async function listAllAdminGitClaimsByStatus(
  status: ClaimFilterStatus,
  client: ApiClient = useApi(),
): Promise<AdminGitClaimItem[]> {
  let res = await listAdminGitClaims({ status, limit: 50 }, client);
  const items = [...res.items];
  let safetyPages = 0;
  while (res.nextCursor && safetyPages < 5) {
    safetyPages += 1;
    res = await listAdminGitClaims({ status, cursor: res.nextCursor, limit: 50 }, client);
    items.push(...res.items);
  }
  return items;
}

export async function decideAdminGitClaim(
  id: string,
  input: AdminGitClaimDecisionInput,
  client: ApiClient = useApi(),
): Promise<AdminGitClaimDecisionResult> {
  const payload = adminGitClaimDecisionRequestSchema.parse(input);
  return client.request(ROUTES.adminGitClaimDecision(id), {
    method: 'POST',
    body: payload,
    schema: adminGitClaimDecisionResponseSchema,
  });
}
