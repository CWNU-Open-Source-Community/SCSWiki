import {
  ROUTES,
  createSubmissionSchema,
  updateSubmissionSchema,
  submitSubmissionSchema,
  emptyRequestSchema,
  submissionsQuerySchema,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../../context';
import { access, contributionAccess, limit, origin, readsAll } from '../../http/guards';
import { fail } from '../../http/errors';
import { idempotent } from '../../http/idempotency';
import { encodeCursor } from '../../http/pagination';
import { paramId, audit, prepared, timeCursor } from '../../content/actions';
import { discard, files } from '../attachments/repo';
import { submission, version, detail, type Sub } from './repo';
import { draftFields, prepareSubmit, limitOpen } from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.post(ROUTES.submissions, async (req, reply) => {
    const who = await contributionAccess(ctx, req);
    const { userId } = who;
    const { creditMode, payload } = createSubmissionSchema.parse(req.body);
    const fields = draftFields(payload);
    const result = await idempotent(ctx, req, 'user:' + userId, 201, async (tx) => {
      await limitOpen(tx, userId, true);
      await limit(ctx, 'submission.create', userId, 20, 86400);
      const [row] = await tx.query<Sub>(
        `INSERT INTO submissions(author_user_id,type,credit_mode,payload,title,target_key,page_path,submitted_via) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [userId, payload.type, creditMode, JSON.stringify(payload), ...fields, who.via],
      );
      await audit(
        tx,
        userId,
        'submission.create',
        'submission',
        row.id,
        { status: row.status, ...origin(who) },
        req.id,
      );
      return detail(ctx, tx, row);
    });
    return reply.code(201).send(result);
  });
  app.patch(ROUTES.submission(':id'), async (req) => {
    const who = await contributionAccess(ctx, req);
    const { userId } = who;
    await limit(ctx, 'submission.edit', userId, 60, 3600);
    const body = updateSubmissionSchema.parse(req.body);
    const id = paramId(req);
    return ctx.db.tx(async (tx) => {
      const current = await submission(tx, id, userId, true);
      version(current, body.lockVersion);
      const payload = body.payload ?? current.payload;
      if (payload.type !== current.type) fail('validation_failed', '草稿类型不能修改。');
      const [title, target, path] = draftFields(payload);
      const [row] = await tx.query<Sub>(
        `UPDATE submissions SET payload=$3,title=$4,target_key=$5,page_path=$6,credit_mode=$7,
        submitted_via=greatest(submitted_via,$9::submission_channel),lock_version=lock_version+1,updated_at=now()
        WHERE id=$1 AND status=$2 AND lock_version=$8 RETURNING *`,
        [
          id,
          current.status,
          JSON.stringify(payload),
          title,
          target ?? current.target_key,
          path ?? current.page_path,
          body.creditMode ?? current.credit_mode,
          body.lockVersion,
          who.via,
        ],
      );
      if (!row) fail('version_conflict');
      await audit(
        tx,
        userId,
        'submission.edit',
        'submission',
        id,
        { lockVersion: row.lock_version, ...origin(who) },
        req.id,
      );
      return detail(ctx, tx, row, null);
    });
  });
  app.post(ROUTES.submissionSubmit(':id'), async (req) => {
    const who = await contributionAccess(ctx, req);
    const { userId } = who;
    const { lockVersion } = submitSubmissionSchema.parse(req.body);
    const result = await prepared(ctx, req, userId, 200, async () => {
      const write = await prepareSubmit(
        ctx,
        paramId(req),
        userId,
        lockVersion,
        origin(who),
        req.id,
      );
      await limit(ctx, 'submission.submit', userId, 10, 3600);
      return write;
    });
    if (ctx.env.aiPrereviewEnabled) {
      void ctx.redis.publish('scs:worker', '{"type":"wake"}').catch(() => {});
    }
    return result;
  });
  app.post(ROUTES.submissionWithdraw(':id'), async (req) => {
    const who = await access(ctx, req);
    const { userId } = who;
    await limit(ctx, 'submission.withdraw', userId, 20, 3600);
    emptyRequestSchema.parse(req.body);
    const id = paramId(req);
    return ctx.db.tx(async (tx) => {
      const current = await submission(tx, id, userId, true);
      if (!['draft', 'submitted', 'changes_requested'].includes(current.status))
        fail('invalid_state');
      const [row] = await tx.query<Sub>(
        `UPDATE submissions SET status='withdrawn',lock_version=lock_version+1,updated_at=now() WHERE id=$1 AND status=$2 RETURNING *`,
        [id, current.status],
      );
      if (!row) fail('invalid_state');
      for (const a of await files(tx, id, true))
        await discard(tx, a, 'deleted', userId, undefined, origin(who));
      await audit(tx, userId, 'submission.withdraw', 'submission', id, origin(who), req.id);
      return detail(ctx, tx, row);
    });
  });
  app.get(ROUTES.submission(':id'), async (req) => {
    const who = await access(ctx, req);
    await limit(ctx, 'submission.get', who.userId, 120, 60);
    return detail(
      ctx,
      ctx.db,
      await submission(ctx.db, paramId(req), readsAll(who) ? undefined : who.userId),
    );
  });
  app.get(ROUTES.submissions, async (req) => {
    const { userId } = await access(ctx, req);
    await limit(ctx, 'submission.list', userId, 60, 60);
    const q = submissionsQuerySchema.parse(req.query);
    const rows = await ctx.db.query<Sub & { sort: string }>(
      `SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') sort FROM submissions
      WHERE author_user_id=$1 AND ($2::text IS NULL OR status::text=$2) AND ($3::text IS NULL OR type::text=$3)
      AND ($4::timestamptz IS NULL OR (created_at,id)<($4::timestamptz,$5::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $6`,
      [userId, q.status ?? null, q.type ?? null, ...timeCursor(q.cursor), q.limit + 1],
    );
    const items = await Promise.all(
      rows.slice(0, q.limit).map(async (s) => {
        const { payload, ...item } = await detail(ctx, ctx.db, s);
        return item;
      }),
    );
    const last = rows[q.limit - 1];
    return { items, nextCursor: rows.length > q.limit ? encodeCursor(last.sort, last.id) : null };
  });
}
