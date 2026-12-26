import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssistantRuntime, type AssistantApiServerOptions } from './assistant/runtime';
import { logEvent } from './lib/logger';
export type { AssistantApiServerOptions } from './assistant/runtime';

export async function createAssistantApiServer(options: AssistantApiServerOptions = {}) {
  const {
    getDailyUsageCount,
    getRateLimitStoreSize,
    loadIndex,
    reloadIndexIfChanged,
    handleRequest,
  } = await createAssistantRuntime(options);
  return {
    getDailyUsageCount,
    getRateLimitStoreSize,
    loadIndex,
    reloadIndexIfChanged,
    server: http.createServer(handleRequest),
  };
}

async function startCliServer() {
  const { buildApp } = await import('./app');
  const host = process.env.SCS_ASSISTANT_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.SCS_ASSISTANT_PORT) || 8787;
  const app = await buildApp();
  await app.listen({ host, port });
  logEvent('api.started');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => {
      app.server.closeAllConnections();
      process.exit(1);
    }, 10_000);
    timeout.unref();
    await app.close();
    clearTimeout(timeout);
    logEvent('api.stopped');
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  await startCliServer();
