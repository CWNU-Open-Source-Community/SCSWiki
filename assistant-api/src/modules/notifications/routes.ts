import { ROUTES, notificationsQuerySchema, readNotificationsRequestSchema } from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../../context';
import { guard, limit } from '../../http/guards';
import { inbox, markRead } from './repo';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.meNotifications, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'notifications', userId, 60, 60);
    return inbox(ctx.db, userId, notificationsQuerySchema.parse(req.query));
  });
  app.post(ROUTES.meNotificationsRead, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'notifications-read', userId, 60, 60);
    const input = readNotificationsRequestSchema.parse(req.body);
    return markRead(ctx.db, userId, 'ids' in input ? input.ids : null);
  });
}
