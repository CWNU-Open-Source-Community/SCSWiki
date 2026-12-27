import {
  ROUTES,
  contributionsQuerySchema,
  ledgerAdjustmentRequestSchema,
  ledgerQuerySchema,
  ledgerReversalRequestSchema,
  semesterKey,
  uuidSchema,
} from '@scswiki/shared';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../../context';
import { guard, limit } from '../../http/guards';
import { idempotent } from '../../http/idempotency';
import { entries, totals } from './repo';
import { adjust, reverse } from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.meContributions, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'contributions', userId, 60, 60);
    const page = contributionsQuerySchema.parse(req.query);
    return { ...(await entries(ctx.db, page, userId)), ...(await totals(ctx.db, userId)) };
  });
  app.get(ROUTES.adminLedger, async (req) => {
    await guard(ctx, req, 'admin');
    return entries(ctx.db, ledgerQuerySchema.parse(req.query));
  });
  app.post(ROUTES.adminLedgerAdjustments, async (req, reply) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const q = ledgerAdjustmentRequestSchema.parse(req.body);
    const result = await idempotent(ctx, req, 'user:' + userId, 201, (tx) =>
      adjust(tx, req, userId, q.userId, q.points, q.note, q.semester ?? semesterKey(new Date())),
    );
    return reply.code(201).send(result);
  });
  app.post(ROUTES.adminLedgerReversal(':id'), async (req, reply) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const { id } = z.object({ id: uuidSchema }).parse(req.params);
    const { note } = ledgerReversalRequestSchema.parse(req.body);
    const result = await idempotent(ctx, req, 'user:' + userId, 201, (tx) =>
      reverse(tx, req, userId, id, note),
    );
    return reply.code(201).send(result);
  });
}
