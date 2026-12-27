import {
  ROUTES,
  updateUserRoleRequestSchema,
  updateUserStatusRequestSchema,
  usersQuerySchema,
  uuidSchema,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../../context';
import { fail } from '../../http/errors';
import { guard } from '../../http/guards';
import { audit, lockAdmins, recent, revoke, revokeTokens } from './repo';

const userList = `SELECT u.id,u.handle,u.display_name AS "displayName",u.role,u.status,u.created_at AS "createdAt",
 (SELECT coalesce(sum(e.points),0)::int FROM contribution_entries_effective e WHERE e.user_id=u.id) AS "totalPoints"
 FROM users u`;

export function registerUsers(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.adminUsers, async (req) => {
    await guard(ctx, req, 'admin');
    const q = usersQuerySchema.parse(req.query);
    return recent(
      ctx.db,
      `${userList} WHERE ($1::user_role IS NULL OR u.role=$1)
      AND (strpos(lower(u.handle),lower($2))>0 OR strpos(lower(u.display_name),lower($2))>0)`,
      [q.role ?? null, q.q ?? ''],
      q,
      'u.created_at',
      'u.id',
    );
  });
  for (const changeRole of [true, false]) {
    const route = changeRole ? ROUTES.adminUserRole : ROUTES.adminUserStatus;
    app.patch(route(':id'), async (req) => {
      const { userId } = await guard(ctx, req, 'admin', true);
      const { id } = z.object({ id: uuidSchema }).parse(req.params);
      const update = changeRole
        ? updateUserRoleRequestSchema.parse(req.body)
        : updateUserStatusRequestSchema.parse(req.body);
      return ctx.db.tx(async (tx) => {
        const admins = await lockAdmins(tx);
        const [old] = await tx.query<{ status: string; role: string }>(
          'SELECT role,status FROM users WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!old) fail('not_found');
        if (!['active', 'suspended'].includes(old.status)) fail('invalid_state');
        if (
          old.role === 'admin' &&
          old.status === 'active' &&
          admins <= 1 &&
          ('role' in update ? update.role !== 'admin' : update.status !== 'active')
        )
          fail('last_admin');
        if (id === userId) fail('cannot_change_self');
        if ('role' in update) {
          await tx.query('UPDATE users SET role=$2,updated_at=now() WHERE id=$1', [
            id,
            update.role,
          ]);
          await revoke(tx, id, 'role_changed');
          await revokeTokens(tx, id, 'role_changed');
        } else {
          await tx.query('UPDATE users SET status=$2,updated_at=now() WHERE id=$1', [
            id,
            update.status,
          ]);
          if (update.status === 'suspended') {
            await revoke(tx, id, 'suspended');
            await revokeTokens(tx, id, 'suspended');
          }
        }
        await audit(
          tx,
          userId,
          req,
          changeRole ? 'user.role' : 'user.status',
          'user',
          id,
          update,
          old,
        );
        const [user] = await tx.query(userList + ' WHERE u.id=$1', [id]);
        return { user };
      });
    });
  }
}
