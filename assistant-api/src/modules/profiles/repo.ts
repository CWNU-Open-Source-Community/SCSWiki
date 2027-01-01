import { updateProfileRequestSchema } from '@scswiki/shared';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { isReviewOnlyHandle } from '../../http/guards';
import { audit, lockUser, lockAdmins, userFields } from '../auth/repo';
import { checkName } from './service';

export async function updateProfile(
  tx: Sql,
  ctx: Context,
  userId: string,
  body: z.infer<typeof updateProfileRequestSchema>,
) {
  const current = await lockUser(tx, userId);
  const isReviewOnly = isReviewOnlyHandle(ctx, current.handle);
  const newHandle = body.handle === current.handle ? undefined : body.handle;
  if (isReviewOnly && (newHandle || body.isOnLeaderboard || body.isProfilePublic))
    fail('review_only_account');
  if (newHandle && isReviewOnlyHandle(ctx, newHandle)) fail('name_not_allowed');
  for (const name of [body.displayName, newHandle, body.bio]) if (name) checkName(name);
  if (body.gitAttribution === 'github') {
    const github = await tx.query(
      "SELECT id FROM user_identities WHERE user_id=$1 AND provider='github'",
      [userId],
    );
    if (!github.length) fail('github_not_linked');
  }
  if (newHandle) {
    const rows = await tx.query(
      `SELECT id FROM users WHERE id=$1 AND handle_changed_at>now()-interval '30 days'`,
      [userId],
    );
    if (rows.length) fail('handle_change_too_soon');
  }
  await tx.query(
    `UPDATE users SET display_name=coalesce($2,display_name),handle=coalesce($3,handle),
    handle_changed_at=CASE WHEN $3 IS NOT NULL AND handle<>$3 THEN now() ELSE handle_changed_at END,
    bio=CASE WHEN $4::boolean THEN $5 ELSE bio END,is_profile_public=coalesce($6,is_profile_public),
    is_on_leaderboard=coalesce($7,is_on_leaderboard),git_attribution=coalesce($8,git_attribution),
    qq_group_notify_enabled=coalesce($9,qq_group_notify_enabled),updated_at=now()
    WHERE id=$1`,
    [
      userId,
      body.displayName ?? null,
      newHandle ?? null,
      'bio' in body,
      body.bio ?? null,
      body.isProfilePublic ?? null,
      body.isOnLeaderboard ?? null,
      body.gitAttribution ?? null,
      body.qqGroupNotifyEnabled ?? null,
    ],
  );
  const [user] = await tx.query(
    `SELECT ${userFields},u.bio,u.is_profile_public AS "isProfilePublic",
    u.is_on_leaderboard AS "isOnLeaderboard" FROM users u WHERE id=$1`,
    [userId],
  );
  return { user: { ...user, isReviewOnly } };
}

export async function deleteAccount(tx: Sql, req: FastifyRequest, userId: string) {
  const admins = await lockAdmins(tx);
  const user = await lockUser(tx, userId);
  if (user.role === 'admin' && admins <= 1) fail('last_admin');
  const pending = await tx.query(
    `SELECT id FROM submissions WHERE author_user_id=$1
    AND status IN('submitted','in_review','changes_requested') LIMIT 1 FOR UPDATE`,
    [userId],
  );
  if (pending.length) fail('pending_submissions');
  await tx.query(
    `DELETE FROM email_otps WHERE user_id=$1 OR email_normalized IN
    (SELECT email_normalized FROM user_identities WHERE user_id=$1 AND provider='email')`,
    [userId],
  );
  await tx.query('DELETE FROM identity_tickets WHERE source_user_id=$1 OR target_user_id=$1', [
    userId,
  ]);
  await tx.query('DELETE FROM user_identities WHERE user_id=$1', [userId]);
  await tx.query('DELETE FROM sessions WHERE user_id=$1', [userId]);
  await tx.query('DELETE FROM device_auth_requests WHERE user_id=$1', [userId]);
  await tx.query('DELETE FROM personal_access_tokens WHERE user_id=$1', [userId]);
  await tx.query('DELETE FROM qq_bind_codes WHERE user_id=$1', [userId]);
  await tx.query('DELETE FROM qq_bindings WHERE user_id=$1', [userId]);
  await tx.query(
    `UPDATE users SET status='deleted',display_name='已注销用户',handle='u-'||left(replace(id::text,'-',''),26),
    bio=NULL,avatar_url=NULL,is_profile_public=false,is_on_leaderboard=false,qq_group_notify_enabled=false,password_hash=NULL,password_updated_at=NULL,
    git_attribution='alias',updated_at=now() WHERE id=$1`,
    [userId],
  );
  await audit(tx, userId, req, 'user.delete', 'user', userId);
}
