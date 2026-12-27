import {
  createAssistantRuntime,
  type AssistantApiServerOptions,
  type AssistantRuntime,
} from './assistant/runtime';
import { createDatabase, type Database } from './db/client';
import { readEnv, type Env } from './env';
import { createOverlay, type KnowledgeOverlay } from './knowledge/overlay';
import { createRedis, type RedisStore } from './lib/redis';
import { createStorage, type Storage } from './lib/storage';

export interface Context {
  env: Env;
  db: Database;
  redis: RedisStore;
  storage: Storage;
  assistant: AssistantRuntime;
  overlay: KnowledgeOverlay;
}
export type AppDeps = Partial<Context> & { assistantOptions?: AssistantApiServerOptions };

export async function createContext(options: AppDeps = {}): Promise<Context> {
  const env = options.env ?? readEnv();
  const overlay = options.overlay ?? createOverlay();
  const assistant =
    options.assistant ??
    (await createAssistantRuntime({
      allowedOrigins: env.allowedOrigins,
      trustedProxies: env.trustedProxies,
      indexPath: env.assistantIndexPath,
      embeddingModel: env.assistantEmbeddingModel,
      embeddingDimensions: env.assistantEmbeddingDimensions,
      ...options.assistantOptions,
      overlay,
    }));
  return {
    env,
    overlay,
    assistant,
    db: options.db ?? createDatabase(env.databaseUrl),
    redis: options.redis ?? createRedis(env.redisUrl),
    storage: options.storage ?? createStorage(env),
  };
}

export async function closeContext(ctx: Context) {
  ctx.redis.close();
  ctx.storage.close?.();
  await ctx.db.close();
}
