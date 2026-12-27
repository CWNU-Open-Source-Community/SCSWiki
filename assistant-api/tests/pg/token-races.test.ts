import { randomUUID } from 'node:crypto';
import {
  ROUTES,
  createTokenResponseSchema,
  deviceAuthorizeResponseSchema,
  devicePollResponseSchema,
  deviceStartResponseSchema,
  errorEnvelopeSchema,
} from '@scswiki/shared';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { closeContext, type Context } from '../../src/context';
import { sha256 } from '../../src/lib/hmac';
import { testContext, testUser } from '../fixtures/app';

const scopes = ['contribute:read'];

describe('G4 — PostgreSQL token issuance races', () => {
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    if (!process.env.SCS_TEST_DATABASE_URL?.trim()) throw new Error('G4 races require PostgreSQL');
    ctx = await testContext();
    app = await buildApp(ctx);
  }, 30000);

  afterAll(async () => {
    await app?.close();
    if (ctx) await closeContext(ctx);
  });

  // Start both requests behind the same row lock. Checking from a separate connection
  // avoids a cached statistics snapshot and ensures this isn't two sequential requests.
  async function race(userId: string, first: InjectOptions, second: InjectOptions) {
    let responses: Promise<LightMyRequestResponse[]>;
    await ctx.db.tx(async (tx) => {
      await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
      responses = Promise.all([app.inject(first), app.inject(second)]);
      await expect
        .poll(
          async () => {
            const [row] = await ctx.db.query<{ waiting: number }>(
              `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`,
            );
            return row.waiting;
          },
          { interval: 10, timeout: 1500 },
        )
        .toBe(2);
    });
    return responses!;
  }

  async function start() {
    const res = await app.inject({
      method: 'POST',
      url: ROUTES.authDeviceStart,
      payload: { scopes, client: { name: 'scswiki', version: '0.1.0', os: 'linux' } },
    });
    expect(res.statusCode).toBe(201);
    return deviceStartResponseSchema.parse(res.json());
  }

  async function tokens(userId: string) {
    return ctx.db.query<{ id: string; token_hash: string }>(
      'SELECT id, token_hash FROM personal_access_tokens WHERE user_id=$1 AND revoked_at IS NULL',
      [userId],
    );
  }

  it.each(['manual', 'device'])(
    'reserves the last slot once across manual and %s issuance',
    async (kind) => {
      const { id, headers } = await testUser(ctx);
      // Seeding directly keeps both competing requests under the 10-per-hour creation limit.
      for (let i = 0; i < 9; i++) {
        await ctx.db.query(
          `INSERT INTO personal_access_tokens(user_id,name,kind,token_hash,token_prefix,scopes)
         VALUES($1,'existing','manual',$2,'scs_pat_Test',ARRAY['contribute:read'])`,
          [id, sha256(randomUUID())],
        );
      }
      const manual: InjectOptions = {
        method: 'POST',
        url: ROUTES.meTokens,
        headers,
        payload: { name: 'manual', scopes },
      };
      const device = kind === 'device' ? await start() : null;
      const competitor: InjectOptions = device
        ? {
            method: 'POST',
            url: ROUTES.authDeviceAuthorize,
            headers,
            payload: { userCode: device.userCode, scopes },
          }
        : { ...manual, payload: { name: 'second', scopes } };
      const [a, b] = await race(id, manual, competitor);
      const [winner, loser] = a.statusCode === 201 ? [a, b] : [b, a];
      expect(loser.statusCode).toBe(409);
      expect(errorEnvelopeSchema.parse(loser.json()).error.code).toBe('token_limit');

      if (device && winner === b) {
        expect(winner.statusCode).toBe(200);
        deviceAuthorizeResponseSchema.parse(winner.json());
        const poll = await app.inject({
          method: 'POST',
          url: ROUTES.authDevicePoll,
          payload: { deviceCode: device.deviceCode },
        });
        expect(poll.statusCode).toBe(200);
        expect(devicePollResponseSchema.parse(poll.json()).status).toBe('approved');
      } else {
        expect(winner.statusCode).toBe(201);
        createTokenResponseSchema.parse(winner.json());
      }
      expect(await tokens(id)).toHaveLength(10);
      expect(
        await ctx.db.query(
          "SELECT 1 FROM device_auth_requests WHERE user_id=$1 AND status='approved'",
          [id],
        ),
      ).toEqual([]);
    },
  );

  it('gives exactly one of two concurrent collectors a token and writes one audit row', async () => {
    const { id, headers } = await testUser(ctx);
    const { userCode, deviceCode } = await start();
    const res = await app.inject({
      method: 'POST',
      url: ROUTES.authDeviceAuthorize,
      headers,
      payload: { userCode, scopes },
    });
    expect(res.statusCode).toBe(200);
    const poll: InjectOptions = {
      method: 'POST',
      url: ROUTES.authDevicePoll,
      payload: { deviceCode },
    };
    const responses = await race(id, poll, poll);
    const results = responses.map((response) => {
      expect(response.statusCode).toBe(200);
      const body = response.json();
      const parsed = devicePollResponseSchema.parse(body);
      expect(body).toEqual(parsed);
      return parsed;
    });
    expect(results.map((r) => r.status).sort()).toEqual(['approved', 'expired']);
    const approved = results.find((r) => r.status === 'approved')!;
    expect(await tokens(id)).toEqual([
      { id: approved.tokenId, token_hash: sha256(approved.token) },
    ]);
    expect(
      await ctx.db.query(`SELECT status, token_id FROM device_auth_requests WHERE user_id=$1`, [
        id,
      ]),
    ).toEqual([{ status: 'consumed', token_id: approved.tokenId }]);
    expect(
      await ctx.db.query(
        `SELECT entity_id FROM audit_logs WHERE actor_user_id=$1 AND action='token.create'`,
        [id],
      ),
    ).toEqual([{ entity_id: approved.tokenId }]);
  });
});
