import type { FastifyRequest } from 'fastify';
import type { Context } from '../context';
import { readSession, type Session } from './session';
import { fail } from './errors';
import { checkCsrf } from './csrf';
import { limit } from './rate-limit';
export { limit };

export async function guard(
  ctx: Context,
  req: FastifyRequest,
  role: 'user' | 'reviewer' | 'admin' = 'user',
  stepUp = false,
): Promise<Session> {
  const session = await readSession(ctx, req);
  if (!session) fail('unauthenticated');
  const write = !['GET', 'HEAD'].includes(req.method);
  if (write) checkCsrf(ctx, req, session.sessionId);
  if (
    (role === 'admin' && session.role !== 'admin') ||
    (role === 'reviewer' && session.role === 'student')
  )
    fail('forbidden');
  if (stepUp && Date.now() - session.authenticatedAt.getTime() > 600000) fail('step_up_required');
  if (req.url.startsWith('/api/v1/admin/'))
    await limit(ctx, 'admin-' + (write ? 'write' : 'read'), session.userId, write ? 60 : 120, 60);
  return session;
}
