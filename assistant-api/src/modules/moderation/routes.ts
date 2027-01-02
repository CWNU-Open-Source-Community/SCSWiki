import { ROUTES, emptyRequestSchema, queueQuerySchema } from '@scswiki/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { paramId, prepared } from '../../content/actions';
import type { Context } from '../../context';
import { guard, limit } from '../../http/guards';
import { idempotent } from '../../http/idempotency';
import { changed } from '../../knowledge/patch-store';
import { listQueue } from './repo';
import {
  addReviewComment,
  claimSubmission,
  decideNegative,
  getAdminSubmission,
  prepareApprove,
  prepareTakedown,
  recordRemovalPublished,
  releaseSubmission,
  supersedeSubmission,
  triggerAiPrereview,
} from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  const handleListQueue = async (req: FastifyRequest) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const query = queueQuerySchema.parse(req.query);
    return listQueue(ctx.db, userId, query);
  };

  app.get(ROUTES.adminQueue, handleListQueue);
  app.get(ROUTES.adminSubmissions, handleListQueue);

  app.get(ROUTES.adminSubmission(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    return getAdminSubmission(ctx, paramId(req), userId);
  });

  app.post(ROUTES.adminSubmissionAiPrereview(':id'), async (req, reply) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    await limit(ctx, 'admin.ai_prereview', userId, 10, 60);
    emptyRequestSchema.parse(req.body);
    const result = await triggerAiPrereview(ctx, paramId(req), userId, req.id);
    return reply.code(202).send(result);
  });

  app.post(ROUTES.adminSubmissionClaim(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    emptyRequestSchema.parse(req.body);
    return claimSubmission(ctx, paramId(req), userId, req.id);
  });

  app.post(ROUTES.adminSubmissionRelease(':id'), async (req) => {
    const { userId, role } = await guard(ctx, req, 'reviewer');
    emptyRequestSchema.parse(req.body);
    return releaseSubmission(ctx, paramId(req), userId, role, req.id);
  });

  app.post(ROUTES.adminSubmissionApprove(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const id = paramId(req);
    let committed = false;
    const result = await prepared(ctx, req, userId, 200, () =>
      prepareApprove(ctx, id, userId, req.body, req.id, () => {
        committed = true;
      }),
    );
    if (committed) await changed(ctx);
    return result;
  });

  app.post(ROUTES.adminSubmissionReject(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const id = paramId(req);
    const result = await idempotent(ctx, req, 'user:' + userId, 200, (tx) =>
      decideNegative(tx, id, userId, 'reject', req.body, req.id),
    );
    void ctx.redis.publish('scs:worker', '{"type":"wake"}').catch(() => {});
    return result;
  });

  app.post(ROUTES.adminSubmissionRequestChanges(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const id = paramId(req);
    const result = await idempotent(ctx, req, 'user:' + userId, 200, (tx) =>
      decideNegative(tx, id, userId, 'request_changes', req.body, req.id),
    );
    void ctx.redis.publish('scs:worker', '{"type":"wake"}').catch(() => {});
    return result;
  });

  app.post(ROUTES.adminSubmissionSupersede(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const id = paramId(req);
    const result = await idempotent(ctx, req, 'user:' + userId, 200, (tx) =>
      supersedeSubmission(tx, id, userId, req.body, req.id),
    );
    void ctx.redis.publish('scs:worker', '{"type":"wake"}').catch(() => {});
    return result;
  });

  app.post(ROUTES.adminSubmissionComments(':id'), async (req, reply) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const result = await addReviewComment(ctx, paramId(req), userId, req.body, req.id);
    return reply.code(201).send(result);
  });

  app.post(ROUTES.adminSubmissionRemovalPublished(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin');
    return recordRemovalPublished(ctx, paramId(req), userId, req.body, req.id);
  });

  app.post(ROUTES.adminSubmissionTakedown(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const id = paramId(req);
    let committed = false;
    const result = await prepared(ctx, req, userId, 200, () =>
      prepareTakedown(ctx, req, id, userId, () => {
        committed = true;
      }),
    );
    if (committed) await changed(ctx);
    return result;
  });
}
