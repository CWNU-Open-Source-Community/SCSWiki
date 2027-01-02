import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeContext, createContext, type AppDeps, type Context } from './context';
import { planNextBatch, type GitSyncDeps } from './git-sync/planner';
import { reconcileOpenBatch } from './git-sync/reconcile';
import { deliver } from './jobs/fanout';
import { claimJobs, holdLeases, releaseLeases, runJob } from './jobs/runner';
import { sweep } from './jobs/sweep';
import { logEvent } from './lib/logger';
import { runDailyDigest } from './worker/digest';

export interface WorkerOptions extends AppDeps {
  gitSyncDeps?: GitSyncDeps;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  reconcileIntervalMs?: number;
  idleGitSyncIntervalMs?: number;
  drainTimeoutMs?: number;
  closeInjected?: boolean;
}

export interface WorkerHandle {
  ctx: Context;
  tick(): Promise<void>;
  stop(): Promise<void>;
}

export async function recordWorkerHeartbeat(ctx: Context): Promise<void> {
  await ctx.db.query(
    `INSERT INTO audit_logs(actor_type, actor_label, action, entity_type, entity_id)
     VALUES ('system', $1, 'worker.heartbeat', 'worker', $1)`,
    [ctx.env.workerId],
  );
}

export async function startWorker(options: WorkerOptions = {}): Promise<WorkerHandle> {
  const ctx = await createContext(options);
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 60_000;
  const reconcileIntervalMs = options.reconcileIntervalMs ?? 60_000;
  const idleGitSyncIntervalMs = options.idleGitSyncIntervalMs ?? 15 * 60_000;
  const drainTimeoutMs = options.drainTimeoutMs ?? 10_000;

  let stopping = false;
  let stopPromise: Promise<void> | null = null;
  let lastGitSyncAt = 0;
  const inflight = new Set<Promise<unknown>>();

  function track<T>(promise: Promise<T>): Promise<T> {
    inflight.add(promise);
    void promise.finally(() => {
      inflight.delete(promise);
    });
    return promise;
  }

  function createLane(
    failureEvent:
      | 'worker.heartbeat_lane_failed'
      | 'worker.digest_lane_failed'
      | 'worker.queue_lane_failed'
      | 'worker.git_sync_lane_failed',
    work: () => Promise<void>,
  ): () => Promise<void> {
    let active: Promise<void> | null = null;
    let rerun = false;

    const execute = async (): Promise<void> => {
      do {
        rerun = false;
        if (stopping) break;
        try {
          await work();
        } catch {
          // Individual lanes log structured event and retry on the next tick.
          logEvent(failureEvent);
        }
      } while (rerun && !stopping);
    };

    return () => {
      if (stopping) return active ?? Promise.resolve();
      if (active) {
        rerun = true;
        return active;
      }
      const run = track(
        execute().finally(() => {
          active = null;
        }),
      );
      active = run;
      return run;
    };
  }

  const runHeartbeatLane = createLane('worker.heartbeat_lane_failed', async () => {
    if (stopping || !ctx.env.configured) return;
    await recordWorkerHeartbeat(ctx).catch(() => {});
    if (stopping) return;
    await sweep(ctx).catch(() => {});
  });

  const runDigestLane = createLane('worker.digest_lane_failed', async () => {
    if (stopping || !ctx.env.configured) return;
    await runDailyDigest(ctx).catch(() => logEvent('worker.digest_failed'));
  });

  const runQueueLane = createLane('worker.queue_lane_failed', async () => {
    if (stopping || !ctx.env.configured) return;
    while (!stopping) {
      const jobs = await claimJobs(ctx.db, ctx.env.workerId);
      const letGo = holdLeases(ctx, jobs);
      try {
        for (const job of jobs) {
          if (stopping) break;
          await runJob(ctx, job);
        }
      } finally {
        letGo();
      }
      if (!stopping) {
        await deliver(ctx);
      }
      if (jobs.length < 5 || stopping) break;
    }
  });

  const runGitSyncLane = createLane('worker.git_sync_lane_failed', async () => {
    if (stopping || !ctx.env.configured || !ctx.env.gitSyncEnabled) return;
    lastGitSyncAt = Date.now();
    await ctx.db.withLock('scs:git-sync', async () => {
      if (stopping) return;
      await reconcileOpenBatch(ctx, options.gitSyncDeps);
      if (stopping) return;
      await planNextBatch(ctx, options.gitSyncDeps);
    });
  });

  async function maybeRunScheduledGitSync(force: boolean): Promise<void> {
    if (stopping || !ctx.env.configured || !ctx.env.gitSyncEnabled) return;
    if (force || Date.now() - lastGitSyncAt >= idleGitSyncIntervalMs) {
      await runGitSyncLane();
      return;
    }
    const hasOpenOrDue = await ctx.db
      .query(
        `SELECT 1 FROM git_sync_batches WHERE status = 'open'
         UNION ALL
         SELECT 1 FROM git_sync_jobs
         WHERE (
             status IN ('pending', 'failed_retryable')
             AND next_attempt_at <= now()
             AND (locked_until IS NULL OR locked_until < now())
           )
           OR (
             status = 'syncing'
             AND batch_id IS NULL
             AND (locked_until IS NULL OR locked_until < now())
           )
         LIMIT 1`,
      )
      .catch(() => []);
    if (hasOpenOrDue.length > 0) {
      await runGitSyncLane();
    }
  }

  const unsubscribe = ctx.redis.subscribe('scs:worker', () => {
    if (stopping) return;
    void runQueueLane();
    if (ctx.env.gitSyncEnabled) {
      void runGitSyncLane();
    }
  });

  const pollTimer = setInterval(() => {
    if (stopping) return;
    void runQueueLane();
    if (ctx.env.gitSyncEnabled && !ctx.redis.available) {
      void maybeRunScheduledGitSync(false);
    }
  }, pollIntervalMs);

  const heartbeatTimer = setInterval(() => {
    if (stopping) return;
    void runHeartbeatLane();
    void runDigestLane();
  }, heartbeatIntervalMs);

  const reconcileTimer = setInterval(() => {
    if (stopping) return;
    void maybeRunScheduledGitSync(false);
  }, reconcileIntervalMs);

  const onSignal = () => {
    void stop();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  async function tick(): Promise<void> {
    if (stopping) return;
    await Promise.all([
      runHeartbeatLane(),
      runDigestLane(),
      runQueueLane(),
      ctx.env.gitSyncEnabled ? runGitSyncLane() : Promise.resolve(),
    ]);
  }

  async function stop(): Promise<void> {
    if (stopPromise) return stopPromise;
    stopping = true;
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    clearInterval(reconcileTimer);
    unsubscribe();

    stopPromise = (async () => {
      if (inflight.size > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, drainTimeoutMs);
          timer.unref?.();
        });
        await Promise.race([Promise.allSettled([...inflight]), deadline]);
        clearTimeout(timer);
      }

      if (ctx.env.configured) {
        await releaseLeases(ctx).catch(() => {});
      }

      if (options.closeInjected || (!options.db && !options.redis && !options.storage)) {
        await closeContext(ctx);
      } else {
        if (!options.redis) ctx.redis.close();
        if (!options.storage) ctx.storage.close?.();
        if (!options.db) await ctx.db.close();
      }
      logEvent('worker.stopped');
    })();

    return stopPromise;
  }

  logEvent('worker.started');
  // Write initial heartbeat & run initial sweep/work immediately on startup.
  await runHeartbeatLane();
  void runDigestLane();
  void runQueueLane();
  if (ctx.env.gitSyncEnabled) {
    void maybeRunScheduledGitSync(true);
  }

  return { ctx, tick, stop };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startWorker().catch(() => {
    logEvent('worker.failed');
    process.exitCode = 1;
  });
}
