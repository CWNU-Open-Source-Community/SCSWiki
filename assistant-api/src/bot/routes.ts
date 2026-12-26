import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  API_PREFIX,
  ROUTES,
  botCommandRequestSchema,
  botMaterialsQuerySchema,
  botEventsQuerySchema,
  botPageLookupQuerySchema,
  botLeaderboardQuerySchema,
  botQqBindingQuerySchema,
  botBindRequestSchema,
  botUnbindRequestSchema,
  botAskRequestSchema,
} from '@scswiki/shared';
import type { Context } from '../context';
import { fail } from '../http/errors';
import { hmac, safeEqual, sha256 } from '../lib/hmac';
import { authenticate } from './auth';
import { dispatch, parseCommand, type Input } from './dispatcher';
import { registerQqWebhook } from './qq-webhook';

function parse(route: string, req: FastifyRequest): [Parameters<typeof dispatch>[2], Input] {
  switch (route) {
    case ROUTES.botMaterials:
    case ROUTES.botEvents:
    case ROUTES.botPageLookup: {
      const event = route === ROUTES.botEvents,
        materials = route === ROUTES.botMaterials;
      const caller = (
        event
          ? botEventsQuerySchema
          : materials
            ? botMaterialsQuerySchema
            : botPageLookupQuerySchema
      ).parse(req.query);
      return [
        caller,
        {
          command: event ? 'events' : materials ? 'materials' : 'page_lookup',
          arg: caller.q,
          limit: caller.limit,
        },
      ];
    }
    case ROUTES.botLeaderboard: {
      const result = botLeaderboardQuerySchema.safeParse(req.query);
      if (!result.success) {
        if (result.error.issues.some((e) => e.path[0] === 'semester'))
          fail('invalid_semester', '学期格式不正确。');
        throw result.error;
      }
      return [
        result.data,
        { command: 'leaderboard', all: result.data.scope === 'all', arg: result.data.semester },
      ];
    }
    case ROUTES.botQqBinding: {
      if (req.method === 'GET')
        return [botQqBindingQuerySchema.parse(req.query), { command: 'qq_binding' }];
      const result = botBindRequestSchema.safeParse(req.body);
      if (!result.success) {
        if (result.error.issues.every((e) => e.path[0] === 'code')) {
          return [
            botUnbindRequestSchema.parse(
              Object.fromEntries(
                Object.entries(req.body as Record<string, unknown>).filter(([k]) => k !== 'code'),
              ),
            ),
            { command: 'bind', arg: '' },
          ];
        }
        throw result.error;
      }
      return [result.data, { command: 'bind', arg: result.data.code }];
    }
    case ROUTES.botQqUnbind:
      return [botUnbindRequestSchema.parse(req.body), { command: 'unbind' }];
    case ROUTES.botAsk: {
      const result = botAskRequestSchema.safeParse(req.body);
      if (!result.success) {
        if (result.error.issues.some((e) => e.path[0] === 'question'))
          fail('question_invalid', '问题长度应为 2 到 200 字。');
        throw result.error;
      }
      return [result.data, { command: 'ask', arg: result.data.question }];
    }
    default: {
      const caller = botCommandRequestSchema.parse(req.body);
      return [caller, parseCommand(caller.text)];
    }
  }
}

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  const starts = new WeakMap<FastifyRequest, number>();
  function register(method: 'GET' | 'POST', route: string, alias?: string) {
    app.route({
      method,
      url: alias ?? route,
      onRequest: async (req) => {
        starts.set(req, Date.now());
      },
      handler: async (req, reply) => {
        const client = await authenticate(ctx, req);
        const [caller, input] = parse(route, req);
        const controller = new AbortController();
        const disconnected = () => controller.abort();
        reply.raw.once('close', disconnected);
        try {
          const result = await dispatch(ctx, client, caller, input, {
            requestId: req.id,
            hash: sha256(req.rawBody),
            route: method + ' ' + route,
            start: starts.get(req)!,
            signal: controller.signal,
            command: route === ROUTES.botCommand,
          });
          if (!result) return reply.code(204).send();
          return reply.type('application/json; charset=utf-8').send(result.body);
        } finally {
          reply.raw.off('close', disconnected);
        }
      },
    });
  }
  for (const route of [
    ROUTES.botMaterials,
    ROUTES.botEvents,
    ROUTES.botPageLookup,
    ROUTES.botLeaderboard,
    ROUTES.botQqBinding,
  ])
    register('GET', route);
  for (const route of [ROUTES.botCommand, ROUTES.botQqBinding, ROUTES.botQqUnbind, ROUTES.botAsk])
    register('POST', route);
  register('GET', ROUTES.botPageLookup, API_PREFIX + '/bot/page');
  register('GET', ROUTES.botQqBinding, API_PREFIX + '/bot/qq/me');
  register('POST', ROUTES.botQqBinding, API_PREFIX + '/bot/qq/bind');
  registerQqWebhook(app, ctx);
  app.post(ROUTES.webhookGithub, async (req, reply) => {
    const secret = ctx.env.githubWebhookSecret;
    if (!secret) fail('not_found');
    if (
      !safeEqual(
        String(req.headers['x-hub-signature-256'] ?? ''),
        'sha256=' + hmac(secret, req.rawBody),
      )
    )
      fail('signature_invalid');
    const event = z
      .object({ action: z.literal('closed'), number: z.number().int().positive() })
      .safeParse(req.body);
    if (req.headers['x-github-event'] === 'pull_request' && event.success) {
      const jobs = await ctx.db.query(
        `UPDATE git_sync_jobs SET next_attempt_at=now() WHERE status='pr_open' AND batch_id IN
   (SELECT id FROM git_sync_batches WHERE status='open' AND pr_number=$1) RETURNING id`,
        [event.data.number],
      );
      if (jobs.length) await ctx.redis.publish('scs:worker', 'reconcile');
    }
    return reply.code(202).send({ ok: true });
  });
}
