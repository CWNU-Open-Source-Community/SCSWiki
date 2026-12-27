import {
  semesterKey,
  uuidSchema,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type PublicProfile,
} from '@scswiki/shared';
import type { Context } from '../../context';
import { fail } from '../../http/errors';
import { isReviewOnlyHandle } from '../../http/guards';
import { decodeCursor, encodeCursor } from '../../http/pagination';

export async function leaderboard(
  ctx: Context,
  semester: string | null,
  limit: number,
  cursor?: string,
): Promise<LeaderboardResponse> {
  const boundary = decodeCursor(cursor);
  let points: number | null = null,
    at: string | null = null;
  if (boundary) {
    const key =
      typeof boundary.key === 'string'
        ? boundary.key.match(
            /^(\d{1,10})\|(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?[+-]\d\d(?::\d\d)?)$/,
          )
        : null;
    if (
      !key ||
      !uuidSchema.safeParse(boundary.id).success ||
      !Number.isFinite(Date.parse(key[2])) ||
      Number(key[1]) > 2147483647
    ) {
      fail('validation_failed');
    }
    points = Number(key[1]);
    at = key[2];
  }
  type Row = LeaderboardEntry & { id: string; last_at: string };
  const rows = await ctx.db.query<Row>(
    `WITH scores AS (
    SELECT u.id,u.handle,u.display_name,u.avatar_url,sum(e.points)::int AS points,
       count(*) FILTER (WHERE e.kind='award')::int AS approved,max(e.created_at) AS latest
    FROM contribution_entries_effective e JOIN users u ON u.id=e.user_id
    WHERE u.status='active' AND u.is_on_leaderboard AND u.handle<>ALL($6::text[])
      AND ($1::text IS NULL OR e.semester_key=$1)
    GROUP BY u.id HAVING sum(e.points)>0
  ), ranked AS (
    SELECT *, rank() OVER(ORDER BY points DESC)::int AS rank FROM scores
  ) SELECT rank,points,approved AS "approvedCount",latest::text AS last_at,id,
      json_build_object('handle',handle,'displayName',display_name,'avatarUrl',avatar_url) AS "user"
    FROM ranked WHERE ($2::int IS NULL OR (-points,latest,id)>(-$2::int,$3::timestamptz,$4::uuid))
    ORDER BY points DESC,latest,id LIMIT $5`,
    [semester, points, at, boundary?.id ?? null, limit + 1, [...ctx.env.reviewOnlyHandles]],
  );
  const last = rows[limit - 1];
  return {
    scope: semester === null ? 'all' : 'semester',
    semester,
    generatedAt: new Date().toISOString(),
    items: rows.slice(0, limit).map(({ id, last_at, ...entry }) => entry),
    nextCursor:
      rows.length > limit ? encodeCursor(last.points + '|' + last.last_at, last.id) : null,
  };
}

export async function publicProfile(ctx: Context, handle: string): Promise<PublicProfile> {
  if (isReviewOnlyHandle(ctx, handle)) fail('not_found');
  const { db } = ctx;
  const [row] = await db.query<Omit<PublicProfile, 'contributions'> & { id: string }>(
    `SELECT
    u.id,u.handle,u.display_name AS "displayName",u.avatar_url AS "avatarUrl",u.bio,u.created_at AS "joinedAt",
    coalesce(sum(e.points),0)::int AS "totalPoints",
    coalesce(sum(e.points) FILTER (WHERE e.semester_key=$2),0)::int AS "semesterPoints",
    CASE WHEN count(*) FILTER (WHERE e.kind='legacy_award' AND NOT EXISTS
      (SELECT 1 FROM contribution_ledger r WHERE r.reverses_ledger_id=e.id))>0
      THEN ARRAY['legacy_contributor'] ELSE ARRAY[]::text[] END AS badges
    FROM users u LEFT JOIN contribution_entries_effective e ON e.user_id=u.id
    WHERE u.handle=$1 AND u.status='active' AND u.is_profile_public GROUP BY u.id`,
    [handle, semesterKey(new Date())],
  );
  if (!row) fail('not_found');
  const { id, ...profile } = row;
  const contributions = await db.query<PublicProfile['contributions'][number]>(
    `SELECT
      s.type,s.title,s.page_path AS "pagePath",sum(e.points)::int AS points,s.decided_at AS "approvedAt"
    FROM submissions s JOIN contribution_entries_effective e ON e.submission_id=s.id
    WHERE e.user_id=$1 AND s.status='approved' AND s.credit_mode='public'
      AND NOT EXISTS (SELECT 1 FROM knowledge_patches p WHERE p.submission_id=s.id
        AND (p.status='revoked' OR p.page_source=''))
    GROUP BY s.id ORDER BY s.decided_at DESC,s.id DESC LIMIT 20`,
    [id],
  );
  return { ...profile, contributions };
}

export async function contributors(ctx: Context, path: string) {
  // Resolve claims at read time, so a late claim immediately joins both credits.
  // All anonymous rows on a page share one bucket, without a public user key.
  const items = await ctx.db.query(
    `WITH resolved AS (
    SELECT p.*,u.display_name,u.handle,u.avatar_url,a.author_name,
       CASE WHEN p.credit_mode='anonymous' OR u.status<>'active' OR NOT u.is_profile_public
          OR u.handle=ANY($2::text[]) THEN 'anonymous'
         WHEN u.id IS NOT NULL THEN 'u:'||u.id ELSE 'a:'||p.git_author_id END AS bucket
    FROM page_contributors p
    LEFT JOIN git_identity_claims c ON c.git_author_id=p.git_author_id AND c.status='verified'
    LEFT JOIN git_authors a ON a.id=p.git_author_id
    LEFT JOIN users u ON u.id=coalesce(c.user_id,p.user_id)
    WHERE p.page_path=$1
  ) SELECT
    CASE WHEN bucket='anonymous' THEN '匿名同学'
         WHEN position('@' in coalesce(max(display_name),max(author_name)))>0 THEN '历史贡献者'
         ELSE coalesce(max(display_name),max(author_name)) END AS "displayName",
    CASE WHEN bucket<>'anonymous' THEN max(handle) END AS handle,
    CASE WHEN bucket<>'anonymous' THEN max(avatar_url) END AS "avatarUrl",
    CASE WHEN bool_or(source='submission') THEN 'submission' ELSE 'git_history' END AS source,
    sum(contribution_count)::int AS "contributionCount",max(last_contributed_at) AS "lastContributedAt"
    FROM resolved GROUP BY bucket ORDER BY max(last_contributed_at) DESC,bucket`,
    [path, [...ctx.env.reviewOnlyHandles]],
  );
  return { path, items };
}

export function checkName(input: string) {
  const name = input
    .normalize('NFKC')
    .replace(/[\s\p{Cf}]/gu, '')
    .toLowerCase();
  if (
    !name ||
    /管理员|管理组|管理团队|站长|维护组|官方|教务处|辅导员|学校领导|校长|admin|moderator|scswiki|staff|https?:|www\.|[a-z\d-]+\.[a-z]{2,}|@|微信|weixin|qq[:号\d]|[电话邮箱]号|[0-9]{6,}/iu.test(
      name,
    )
  ) {
    fail('name_not_allowed', '请勿冒充工作人员或在公开资料中留下网址和联系方式。');
  }
}
