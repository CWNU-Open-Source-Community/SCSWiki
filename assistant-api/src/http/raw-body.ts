import type { FastifyRequest } from 'fastify';
import { ApiError } from './errors';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody: Buffer;
  }
}

export function parseJsonKeepingRawBody(
  req: FastifyRequest,
  body: Buffer,
  done: (err: Error | null, value?: unknown) => void,
) {
  req.rawBody = body;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(body);
    done(
      null,
      JSON.parse(decoded, (name, value: unknown) => {
        if (
          name === '__proto__' ||
          (name === 'constructor' && value && typeof value === 'object' && 'prototype' in value)
        )
          throw new Error('Unsafe object');
        return value;
      }),
    );
  } catch {
    done(new ApiError('invalid_json'));
  }
}
