import type { FastifyInstance } from 'fastify';
import { fail } from './errors';
import { ROUTES, TOKEN_PATTERN, type TokenScope } from '@scswiki/shared';

// The complete list. A route that is not here cannot be reached with a token.
export const TOKEN_ROUTES: ReadonlyMap<string, TokenScope | 'any'> = new Map([
  ['GET ' + ROUTES.meWhoami, 'contribute:read'],
  ['GET ' + ROUTES.catalogCourses, 'contribute:read'],
  ['GET ' + ROUTES.catalogSearch, 'contribute:read'],
  ['GET ' + ROUTES.pageSource, 'contribute:read'],
  ['GET ' + ROUTES.submissions, 'contribute:read'],
  ['GET ' + ROUTES.submission(':id'), 'contribute:read'],
  ['GET ' + ROUTES.attachment(':id'), 'contribute:read'],
  ['POST ' + ROUTES.submissions, 'contribute:write'],
  ['PATCH ' + ROUTES.submission(':id'), 'contribute:write'],
  ['POST ' + ROUTES.submissionSubmit(':id'), 'contribute:write'],
  ['POST ' + ROUTES.submissionWithdraw(':id'), 'contribute:write'],
  ['POST ' + ROUTES.attachments, 'contribute:write'],
  ['POST ' + ROUTES.attachmentComplete(':id'), 'contribute:write'],
  ['DELETE ' + ROUTES.attachment(':id'), 'contribute:write'],
  ['POST ' + ROUTES.authTokenRevoke, 'any'],
]);

declare module 'fastify' {
  interface FastifyRequest {
    bearer: { token: string; scope: TokenScope | 'any' } | null;
  }
  interface FastifyInstance {
    routeKeys: ReadonlySet<string>;
  }
}

export function registerTokenGate(app: FastifyInstance) {
  app.decorateRequest('bearer', null);
  const routeKeys = new Set<string>(); // every 'METHOD pattern' registered after the gate
  app.decorate('routeKeys', routeKeys);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) routeKeys.add(method + ' ' + route.url);
  });
  app.addHook('onRequest', async (req) => {
    const header = req.headers.authorization;
    if (header === undefined) return;
    req.cookies = Object.create(null); // a request is authenticated by one mechanism only
    const scope = TOKEN_ROUTES.get(req.method + ' ' + req.routeOptions.url);
    if (!scope) fail('token_scope_forbidden');
    const token = /^bearer +(\S+)$/i.exec(header)?.[1];
    if (!token || !TOKEN_PATTERN.test(token)) fail('token_invalid');
    req.bearer = { token, scope };
  });
}
