import {
  adminGitClaimDecisionRequestSchema,
  adminGitClaimsQuerySchema,
  createGitClaimRequestSchema,
  gitAuthorsQuerySchema,
  legacyAwards,
  pageQuery,
  ROUTES,
  uuidSchema,
  type AdminGitClaimItem,
  type GitClaim,
} from '@scswiki/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { assertCanContribute, guard, isReviewOnlyHandle, limit } from '../../http/guards';
import { hmac } from '../../lib/hmac';
import { audit, lockUser, recent } from './repo';

type Evidence = GitClaim['evidence'];
type Author = {
  gitAuthorId: string;
  authorName: string;
  emailMasked: string;
  commitCount: number;
  evidence: Evidence;
  commits_by_semester: Record<string, number>;
};
const authorFields = `a.id AS "gitAuthorId",a.author_name AS "authorName",a.email_masked AS "emailMasked",a.commit_count AS "commitCount"`;
const isClaimed = `EXISTS(SELECT 1 FROM git_identity_claims g WHERE g.git_author_id=a.id AND g.status='verified')`;
const claimFields = `c.id,c.evidence,c.status,c.created_at AS "createdAt",
  a.author_name AS "authorName",a.email_masked AS "emailMasked",a.commit_count AS "commitCount"`;
const claimFrom = `FROM git_identity_claims c JOIN git_authors a ON a.id=c.git_author_id`;

async function evidence(tx: Sql, ctx: Context, userId: string, extraHashes: string[] = []) {
  const emailHashes = new Set(extraHashes);
  const githubIds = new Set<string>();
  const identities = await tx.query<{
    provider: string;
    provider_subject: string;
    email: string | null;
  }>(
    `SELECT provider,provider_subject,CASE WHEN email_verified_at IS NOT NULL THEN email_normalized END AS email
     FROM user_identities WHERE user_id=$1`,
    [userId],
  );
  for (const identity of identities) {
    if (identity.email) emailHashes.add(hmac(ctx.env.piiHmacKey, identity.email));
    if (identity.provider === 'github') githubIds.add(identity.provider_subject);
  }
  return [[...emailHashes], [...githubIds]];
}

async function authors(
  tx: Sql,
  ctx: Context,
  userId: string,
  lock: boolean,
  id?: string,
  extraHashes?: string[],
) {
  const proofs = await evidence(tx, ctx, userId, extraHashes);
  return tx.query<Author>(
    `SELECT ${authorFields},a.commits_by_semester,
    CASE WHEN a.github_user_id=ANY($2::text[]) THEN 'github_noreply_id'
    WHEN a.email_hmac=ANY($1::text[]) THEN 'verified_email' ELSE 'admin_review' END AS evidence
    FROM git_authors a WHERE ${
      id
        ? 'a.id=$3'
        : `(a.email_hmac=ANY($1::text[]) OR a.github_user_id=ANY($2::text[])) AND NOT ${isClaimed}`
    }
    ORDER BY a.id ${lock ? 'FOR UPDATE OF a' : ''}`,
    id ? [...proofs, id] : proofs,
  );
}

// Use the same effective owner and reversal rules for list previews and locked decisions.
const earnedSql = (owner: '$1' | 'c.user_id') => `(
  SELECT coalesce(sum(e.points),0)::int FROM contribution_entries_effective e
  WHERE e.user_id=${owner} AND e.kind='legacy_award'
  AND NOT EXISTS(SELECT 1 FROM contribution_ledger r WHERE r.reverses_ledger_id=e.id)
)`;

function awardPlan(commits: Record<string, number>, earned: number) {
  const entries = legacyAwards(commits, earned);
  return { entries, total: entries.reduce((sum, entry) => sum + entry.points, 0) };
}

async function award(
  tx: Sql,
  userId: string,
  claimId: string,
  commits: Record<string, number>,
  reviewer: string | null,
  expectedPoints?: number,
) {
  const [{ earned }] = await tx.query<{ earned: number }>(`SELECT ${earnedSql('$1')} AS earned`, [
    userId,
  ]);
  const { entries, total } = awardPlan(commits, earned);
  if (expectedPoints !== undefined && total !== expectedPoints)
    fail('version_conflict', '预计补发的贡献值已变化，请刷新认领列表后重新审核。');
  for (const { semester, points } of entries) {
    await tx.query(
      `INSERT INTO contribution_ledger(user_id,kind,delta_points,semester_key,git_claim_id,reviewer_id)
      VALUES ($1,'legacy_award',$2,$3,$4,$5)`,
      [userId, points, semester, claimId, reviewer],
    );
  }
  return total;
}

async function notify(
  tx: Sql,
  userId: string,
  claimId: string,
  status: string,
  awardedPoints: number,
) {
  await tx.query(
    `INSERT INTO notifications(user_id,kind,dedupe_key,payload)
    VALUES($1,'git_claim.decided',$2,$3) ON CONFLICT(dedupe_key) DO NOTHING`,
    [userId, 'git_claim.decided:' + claimId, JSON.stringify({ claimId, status, awardedPoints })],
  );
}

async function readClaim(tx: Sql, id: string) {
  const [claim] = await tx.query<GitClaim>(`SELECT ${claimFields} ${claimFrom} WHERE c.id=$1`, [
    id,
  ]);
  return claim;
}

// Callers lock the owner, then authors in id order. The cap includes all
// earlier claims of the effective user, even after an account merge.
async function recordClaim(
  tx: Sql,
  userId: string,
  author: Author,
  automatic: boolean,
  statement?: string,
) {
  const existing = await tx.query<{ id: string; status: string }>(
    `SELECT id,status FROM git_identity_claims
    WHERE git_author_id=$1 AND (status='verified' OR (user_id=$2 AND status='pending')) FOR UPDATE`,
    [author.gitAuthorId, userId],
  );
  if (existing.some((row) => row.status === 'verified')) {
    if (automatic) return null;
    fail('already_claimed');
  }
  const verified = author.evidence !== 'admin_review';
  let claimId: string;
  if (existing.length) {
    if (!verified) fail('claim_pending');
    claimId = existing[0].id;
    await tx.query(
      `UPDATE git_identity_claims SET status='verified',evidence=$2,decided_at=now() WHERE id=$1`,
      [claimId, author.evidence],
    );
  } else {
    if (!verified && !statement) fail('statement_required');
    const [newClaim] = await tx.query<{ id: string }>(
      `INSERT INTO git_identity_claims
      (user_id,git_author_id,evidence,status,statement,decided_at)
      VALUES($1,$2,$3,$4,$5,CASE WHEN $6::boolean THEN now() END) RETURNING id`,
      [
        userId,
        author.gitAuthorId,
        author.evidence,
        verified ? 'verified' : 'pending',
        verified ? null : statement,
        verified,
      ],
    );
    claimId = newClaim.id;
  }
  const awardedPoints = verified
    ? await award(tx, userId, claimId, author.commits_by_semester, null)
    : 0;
  if (verified) await notify(tx, userId, claimId, 'verified', awardedPoints);
  return { claimId, awardedPoints };
}

export async function claimMatches(tx: Sql, ctx: Context, userId: string, extraHashes?: string[]) {
  if (!ctx.env.legacyCutoffAt) return;
  // Linking a login method must still succeed without automatically claiming its history.
  const [user] = await tx.query<{ handle: string }>('SELECT handle FROM users WHERE id=$1', [
    userId,
  ]);
  if (isReviewOnlyHandle(ctx, user.handle)) return;
  for (const author of await authors(tx, ctx, userId, true, undefined, extraHashes)) {
    await recordClaim(tx, userId, author, true);
  }
}

async function decide(
  tx: Sql,
  ctx: Context,
  req: FastifyRequest,
  id: string,
  adminId: string,
  input: z.infer<typeof adminGitClaimDecisionRequestSchema>,
) {
  const [owner] = await tx.query<{ user_id: string; git_author_id: string }>(
    'SELECT user_id,git_author_id FROM git_identity_claims WHERE id=$1',
    [id],
  );
  if (!owner) fail('not_found');
  if (owner.user_id === adminId) fail('self_award_forbidden');
  const users = await tx.query<{ id: string; handle: string }>(
    'SELECT id,handle FROM users WHERE id IN ($1,$2) ORDER BY id FOR UPDATE',
    [owner.user_id, adminId],
  );
  const [author] = await tx.query<{ commits_by_semester: Record<string, number> }>(
    'SELECT commits_by_semester FROM git_authors WHERE id=$1 FOR UPDATE',
    [owner.git_author_id],
  );
  const [claim] = await tx.query<{ status: string; user_id: string }>(
    'SELECT status,user_id FROM git_identity_claims WHERE id=$1 FOR UPDATE',
    [id],
  );
  if (!claim || claim.status !== 'pending' || claim.user_id !== owner.user_id)
    fail('invalid_state');
  if (input.decision === 'verified') {
    // The claimant may have become review-only since filing this request.
    assertCanContribute(ctx, users.find((user) => user.id === owner.user_id)!);
    const verified = await tx.query(
      "SELECT id FROM git_identity_claims WHERE git_author_id=$1 AND status='verified'",
      [owner.git_author_id],
    );
    if (verified.length) fail('already_claimed');
  }
  await tx.query(
    `UPDATE git_identity_claims SET status=$1,decided_by_user_id=$2,decided_at=now(),decision_note=$3 WHERE id=$4`,
    [input.decision, adminId, input.note ?? null, id],
  );
  const awardedPoints =
    input.decision === 'verified'
      ? await award(
          tx,
          owner.user_id,
          id,
          author.commits_by_semester,
          adminId,
          input.expectedPoints,
        )
      : 0;
  await notify(tx, owner.user_id, id, input.decision, awardedPoints);
  await audit(tx, adminId, req, 'git_claim.decide', 'git_identity_claim', id, {
    decision: input.decision,
    awardedPoints,
  });
  return { claim: await readClaim(tx, id), awardedPoints };
}

export function registerClaims(app: FastifyInstance, ctx: Context) {
  async function authorize(
    req: FastifyRequest,
    role: 'user' | 'contributor' | 'admin',
    max: number,
    seconds = 60,
  ) {
    const session = await guard(ctx, req, role);
    await limit(ctx, req.method + req.routeOptions.url, session.userId, max, seconds);
    if (!ctx.env.legacyCutoffAt) fail('not_configured');
    return session;
  }
  app.get(ROUTES.authGitClaims, async (req) => {
    const { userId, handle } = await authorize(req, 'user', 30);
    const page = z.object(pageQuery).parse(req.query);
    const claims = await recent<GitClaim>(
      ctx.db,
      `SELECT ${claimFields} ${claimFrom} WHERE c.user_id=$1`,
      [userId],
      page,
      'c.created_at',
      'c.id',
    );
    const candidates = isReviewOnlyHandle(ctx, handle)
      ? []
      : (await authors(ctx.db, ctx, userId, false)).map(({ commits_by_semester, ...item }) => item);
    return { ...claims, candidates };
  });
  app.get(ROUTES.authGitAuthors, async (req) => {
    await authorize(req, 'user', 20);
    const page = gitAuthorsQuerySchema.extend(pageQuery).parse(req.query);
    return recent(
      ctx.db,
      `SELECT ${authorFields},${isClaimed} AS "isClaimed"
      FROM git_authors a WHERE strpos(lower(a.author_name),lower($1))>0`,
      [page.q],
      page,
      'a.last_commit_at',
      'a.id',
    );
  });
  app.post(ROUTES.authGitClaims, async (req, reply) => {
    const { userId } = await authorize(req, 'contributor', 5, 86400);
    const input = createGitClaimRequestSchema.safeParse(req.body);
    if (!input.success) {
      if (input.error.issues.some((issue) => issue.path[0] === 'statement'))
        fail('statement_required');
      throw input.error;
    }
    const { gitAuthorId, statement } = input.data;
    const result = await ctx.db.tx(async (tx) => {
      assertCanContribute(ctx, await lockUser(tx, userId));
      const [author] = await authors(tx, ctx, userId, true, gitAuthorId);
      if (!author) fail('not_found');
      const { claimId, awardedPoints } = (await recordClaim(tx, userId, author, false, statement))!;
      return { ...(await readClaim(tx, claimId)), awardedPoints };
    });
    return reply.code(201).send(result);
  });
  app.get(ROUTES.adminGitClaims, async (req) => {
    await authorize(req, 'admin', 120);
    const page = adminGitClaimsQuerySchema.parse(req.query);
    type Row = Omit<AdminGitClaimItem, 'estimatedPoints'> & { earned: number };
    const { items, nextCursor } = await recent<Row>(
      ctx.db,
      `SELECT ${claimFields},c.statement,c.decided_at AS "decidedAt",c.decision_note AS "decisionNote",
      a.commits_by_semester AS "commitsBySemester",
      json_build_object('id',u.id,'handle',u.handle,'displayName',u.display_name) AS "user",
      CASE WHEN c.status='pending' THEN ${earnedSql('c.user_id')} ELSE 0 END AS earned,
      (SELECT coalesce(sum(l.delta_points),0)::int FROM contribution_ledger l WHERE l.git_claim_id=c.id) AS "awardedPoints"
      ${claimFrom} JOIN users u ON u.id=c.user_id WHERE ($1::claim_status IS NULL OR c.status=$1)`,
      [page.status ?? null],
      page,
      'c.created_at',
      'c.id',
    );
    return {
      nextCursor,
      items: items.map(({ earned, ...item }) => ({
        ...item,
        estimatedPoints:
          item.status === 'pending' ? awardPlan(item.commitsBySemester, earned).total : 0,
      })),
    };
  });
  app.post(ROUTES.adminGitClaimDecision(':id'), async (req) => {
    const { userId: adminId } = await authorize(req, 'admin', 60);
    const { id } = z.object({ id: uuidSchema }).parse(req.params);
    const input = adminGitClaimDecisionRequestSchema.parse(req.body);
    return ctx.db.tx((tx) => decide(tx, ctx, req, id, adminId, input));
  });
}
