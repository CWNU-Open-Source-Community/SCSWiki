import { Redis } from 'ioredis';

const rateScript = `local n=redis.call('INCR',KEYS[1])
if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end
return {n,redis.call('TTL',KEYS[1])}`;

export function createRedis(url?: string) {
  const memory = new Map<string, { count: number; until: number }>();
  const subscribers = new Map<string, Set<(message: string) => void>>();
  const connect = () => {
    if (!url) return;
    try {
      const client = new Redis(url, {
        connectTimeout: 750,
        commandTimeout: 200,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        retryStrategy: () => 5000,
      });
      client.on('error', () => {
        /* fail over without logging connection details */
      });
      return client;
    } catch {
      return;
    }
  };
  const client = connect();
  const sub = connect();
  sub?.on('ready', () => {
    for (const channel of subscribers.keys()) void sub.subscribe(channel).catch(() => {});
  });
  sub?.on('message', (channel: string, message: string) => {
    for (const receive of subscribers.get(channel) ?? []) receive(message);
  });
  let nextSweep = 0;
  function countLocal(key: string, seconds: number) {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [k, row] of memory) if (row.until <= now) memory.delete(k);
      nextSweep = now + 30_000;
    }
    const row = memory.get(key);
    const current = row && row.until > now ? row : { count: 0, until: now + seconds * 1000 };
    current.count++;
    memory.set(key, current);
    return { count: current.count, ttl: Math.ceil((current.until - now) / 1000) };
  }
  return {
    get available() {
      return client?.status === 'ready';
    },
    async count(key: string, seconds: number) {
      if (client?.status === 'ready') {
        try {
          const [count, ttl] = (await client.eval(rateScript, 1, key, seconds)) as [number, number];
          return { count, ttl: Math.max(1, ttl) };
        } catch {
          /* memory fallback */
        }
      }
      return countLocal(key, seconds);
    },
    async claim(key: string, seconds: number) {
      // Mirror accepted nonces locally so a subsequent Redis outage cannot replay them.
      if (countLocal(key, seconds).count > 1) return false;
      if (client?.status === 'ready') {
        try {
          return (await client.set(key, '1', 'EX', seconds, 'NX')) === 'OK';
        } catch {
          /* local claim won */
        }
      }
      return true;
    },
    async publish(channel: string, message: string) {
      if (client?.status === 'ready') await client.publish(channel, message).catch(() => {});
    },
    subscribe(channel: string, receive: (message: string) => void) {
      const handlers = subscribers.get(channel) ?? new Set();
      handlers.add(receive);
      subscribers.set(channel, handlers);
      if (sub?.status === 'ready') void sub.subscribe(channel).catch(() => {});
      return () => {
        handlers.delete(receive);
        if (!handlers.size) {
          subscribers.delete(channel);
          if (sub?.status === 'ready') void sub.unsubscribe(channel).catch(() => {});
        }
      };
    },
    close() {
      subscribers.clear();
      client?.disconnect();
      sub?.disconnect();
    },
  };
}
export type RedisStore = ReturnType<typeof createRedis>;
