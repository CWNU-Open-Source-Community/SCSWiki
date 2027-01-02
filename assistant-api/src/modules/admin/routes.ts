import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ROUTES,
  auditQuerySchema,
  emptyRequestSchema,
  gitSyncQuerySchema,
  jobsQuerySchema,
  uuidSchema,
} from '@scswiki/shared';
import { z } from 'zod';
import type { Context } from '../../context';
import { guard } from '../../http/guards';
import { fail } from '../../http/errors';
import { audit, jobColumns, page, syncColumns, syncFrom } from './repo';
import { detail, retrySync, system } from './service';
import { registerBotPush } from './bot-push';

const routeId = (req: FastifyRequest) => z.object({ id: uuidSchema }).parse(req.params).id;
export function registerRoutes(app: FastifyInstance, ctx: Context) {
  registerBotPush(app, ctx);
  app.get(ROUTES.adminSystem, async (req) => {
    await guard(ctx, req, 'admin');
    return system(ctx);
  });
  app.get(ROUTES.adminAudit, async (req) => {
    await guard(ctx, req, 'admin');
    const input = auditQuerySchema.parse(req.query);
    const columns = `id::float8 AS id,occurred_at AS "occurredAt",
      jsonb_build_object('type',actor_type,'id',coalesce(actor_user_id,actor_bot_client_id),'label',actor_label) AS actor,
      action,entity_type AS "entityType",entity_id AS "entityId","before","after",request_id AS "requestId"`;
    return page(
      ctx.db,
      input,
      columns,
      'FROM audit_logs a',
      {
        entity_type: input.entityType,
        entity_id: input.entityId,
        actor_user_id: input.actorUserId,
        action: input.action,
      },
      'a.occurred_at',
      'a.id',
      true,
    );
  });
  app.get(ROUTES.adminJobs, async (req) => {
    await guard(ctx, req, 'admin');
    const input = jobsQuerySchema.parse(req.query);
    return page(
      ctx.db,
      input,
      jobColumns,
      'FROM outbox_jobs',
      { status: input.status, topic: input.topic },
      'created_at',
      'id',
    );
  });
  app.post(ROUTES.adminJobRetry(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin');
    emptyRequestSchema.parse(req.body);
    const id = routeId(req);
    const job = await ctx.db.tx(async (tx) => {
      const [row] = await tx.query(
        `UPDATE outbox_jobs SET status='pending',attempts=0,finished_at=null,
        next_attempt_at=now(),locked_by=null,locked_until=null,last_error=null WHERE id=$1 AND status='dead' RETURNING ${jobColumns}`,
        [id],
      );
      if (!row)
        fail(
          (await tx.query('SELECT 1 FROM outbox_jobs WHERE id=$1', [id])).length
            ? 'invalid_state'
            : 'not_found',
        );
      await audit(tx, userId, req.id, 'job.retry', 'outbox_job', id);
      return row;
    });
    await ctx.redis.publish('scs:worker', '{"type":"wake"}');
    return { job };
  });
  app.get(ROUTES.adminGitSync, async (req) => {
    await guard(ctx, req, 'reviewer');
    const input = gitSyncQuerySchema.parse(req.query);
    const list = await page(
      ctx.db,
      input,
      syncColumns,
      syncFrom,
      { 'j.status': input.status },
      'j.updated_at',
      'j.id',
    );
    return {
      ...list,
      gitSync: {
        enabled: ctx.env.gitSyncEnabled,
        autoMerge: ctx.env.gitSyncAutoMerge,
        minIntervalSeconds: ctx.env.gitSyncMinIntervalSeconds,
      },
    };
  });
  app.get(ROUTES.adminGitSyncJob(':id'), async (req) => {
    await guard(ctx, req, 'reviewer');
    return detail(ctx, routeId(req));
  });
  app.post(ROUTES.adminGitSyncRetry(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin');
    emptyRequestSchema.parse(req.body);
    return retrySync(ctx, routeId(req), userId, req.id);
  });
  app.post(ROUTES.adminGitSyncResolve(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    if (req.body === undefined) fail('validation_failed');
    return retrySync(ctx, routeId(req), userId, req.id, req.body);
  });
  app.post(ROUTES.adminGitSyncRun, async (req, reply) => {
    const { userId } = await guard(ctx, req, 'admin');
    emptyRequestSchema.parse(req.body);
    if (!ctx.env.gitSyncEnabled) {
      fail(
        'not_configured',
        '当前未启用 Git 自动同步（请配置 SCS_GIT_SYNC_ENABLED=true 及 GitHub App 凭据）。',
      );
    }
    await ctx.db.tx(async (tx) => {
      if ((await tx.query("SELECT 1 FROM git_sync_batches WHERE status='open'")).length)
        fail('batch_open');
      await audit(tx, userId, req.id, 'git_sync.run', 'git_sync', 'manual');
    });
    await ctx.redis.publish('scs:worker', '{"type":"wake"}');
    return reply.code(202).send({ ok: true });
  });
}
