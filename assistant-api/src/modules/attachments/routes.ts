import { randomUUID } from 'node:crypto';
import { ROUTES, createAttachmentRequestSchema, emptyRequestSchema } from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../../context';
import { access, contributionAccess, guard, limit, origin, readsAll } from '../../http/guards';
import { fail } from '../../http/errors';
import { paramId, audit, job, prepared } from '../../content/actions';
import { attachment, discard, file, type FileRow } from './repo';
import { editable, prepareUpload, complete, storage } from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.post(ROUTES.attachments, async (req, reply) => {
    const who = await contributionAccess(ctx, req);
    const { userId } = who;
    const body = createAttachmentRequestSchema.parse(req.body);
    const result = await prepared(ctx, req, userId, 201, () =>
      prepareUpload(ctx, body, userId, origin(who)),
    );
    return reply.code(201).send(result);
  });
  app.post(ROUTES.attachmentComplete(':id'), async (req, reply) => {
    const who = await contributionAccess(ctx, req);
    const { userId } = who;
    await limit(ctx, 'attachment.complete', userId, 60, 3600);
    emptyRequestSchema.parse(req.body);
    return reply
      .code(202)
      .send({ attachment: await complete(ctx, paramId(req), userId, origin(who)) });
  });
  app.get(ROUTES.attachment(':id'), async (req) => {
    const who = await access(ctx, req);
    const { userId } = who;
    await limit(ctx, 'attachment.get', userId, 120, 60);
    const a = await file(ctx.db, paramId(req));
    if (a.uploader_user_id !== userId && !readsAll(who)) fail('not_found');
    return { attachment: attachment(ctx, a) };
  });
  app.delete(ROUTES.attachment(':id'), async (req) => {
    const who = await access(ctx, req);
    const { userId } = who;
    await limit(ctx, 'attachment.delete', userId, 60, 3600);
    return ctx.db.tx(async (tx) => {
      const a = await file(tx, paramId(req));
      if (a.uploader_user_id !== userId) fail('not_found');
      await editable(tx, a.submission_id, userId);
      const current = await file(tx, a.id, true);
      if (!current.submission_id || ['promoting', 'public'].includes(current.status))
        fail('invalid_state');
      await discard(tx, current, 'deleted', userId, undefined, origin(who));
      return { ok: true };
    });
  });
  app.get(ROUTES.adminAttachmentDownload(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    await limit(ctx, 'attachment.download', userId, 60, 3600);
    const a = await file(ctx.db, paramId(req));
    if (!['quarantined', 'promoting', 'public'].includes(a.status)) fail('invalid_state');
    const key = a.status === 'public' ? a.public_key! : a.quarantine_key!;
    const url = await storage(() => ctx.storage.presignGet(key, a.original_name));
    await audit(ctx.db, userId, 'attachment.download', 'attachment', a.id, undefined, req.id);
    return { url, expiresAt: new Date(Date.now() + 300000).toISOString() };
  });
  app.post(ROUTES.adminAttachmentRescan(':id'), async (req, reply) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    await limit(ctx, 'attachment.rescan', userId, 15, 60);
    emptyRequestSchema.parse(req.body);
    const id = paramId(req);
    const updated = await ctx.db.tx(async (tx) => {
      const current = await file(tx, id, true);
      if (current.status === 'scanning') {
        fail('request_in_progress', '该附件正在执行安全扫描，请稍候刷新查看。');
      }
      if (!['quarantined', 'uploaded'].includes(current.status) || !current.quarantine_key) {
        fail('invalid_state');
      }
      if (current.submission_id) {
        const [parent] = await tx.query<{ status: string }>(
          'SELECT status FROM submissions WHERE id=$1',
          [current.submission_id],
        );
        if (parent && ['approved', 'rejected', 'withdrawn'].includes(parent.status)) {
          fail('invalid_state');
        }
      }
      const [row] = await tx.query<FileRow>(
        `UPDATE attachments
         SET status='uploaded', source_etag=NULL, scan_result=NULL, updated_at=now()
         WHERE id=$1 AND status IN ('quarantined', 'uploaded')
         RETURNING *`,
        [id],
      );
      if (!row) fail('invalid_state');
      await job(tx, 'attachment.scan', { attachmentId: id }, ':rescan:' + randomUUID());
      await audit(tx, userId, 'attachment.rescan', 'attachment', id, undefined, req.id);
      return row;
    });
    await ctx.redis.publish('scs:worker', '{"type":"wake"}');
    return reply.code(202).send({
      attachment: {
        ...attachment(ctx, updated),
        scan: null,
      },
    });
  });
}
