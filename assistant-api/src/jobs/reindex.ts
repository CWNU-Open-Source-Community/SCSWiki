import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from '../context';
import { retirePatches } from '../knowledge/retire';
const run = promisify(execFile);

export async function reindex(ctx: Context) {
  const { contentRepoDir, assistantIndexPath } = ctx.env;
  if (!contentRepoDir) throw new Error('Missing content clone');
  const cwd = await realpath(contentRepoDir);
  const serving = await realpath(process.cwd());
  const childEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CI: 'true',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd, env: childEnv, timeout: 60_000 })).stdout.trim();
  // An independent clone only. Never reset the serving checkout, a linked worktree or a nested repository.
  if (
    cwd === serving ||
    cwd.startsWith(serving + sep) ||
    serving.startsWith(cwd + sep) ||
    !(await stat(join(cwd, '.git'))).isDirectory() ||
    (await realpath(await git('rev-parse', '--show-toplevel'))) !== cwd ||
    (await git('branch', '--show-current')) !== 'main'
  )
    throw new Error('Unsafe content clone');
  await git('fetch', 'origin', 'main');
  const before = await git('rev-parse', 'HEAD:pnpm-lock.yaml');
  await git('reset', '--hard', 'origin/main');
  const head = await git('rev-parse', 'HEAD');
  if (
    before !== (await git('rev-parse', 'HEAD:pnpm-lock.yaml')) ||
    !(await stat(join(cwd, 'node_modules/.modules.yaml')).catch(() => false))
  )
    await run('pnpm', ['install', '--frozen-lockfile'], { cwd, env: childEnv, timeout: 180000 });
  const path = resolve(assistantIndexPath);
  await run('pnpm', ['assistant:index'], {
    cwd,
    env: {
      ...childEnv,
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => name.startsWith('SCS_ASSISTANT_EMBEDDING_')),
      ),
      SCS_ASSISTANT_INDEX_OUT: path,
    },
    timeout: 1800_000,
  });
  const index: { gitCommit?: string } = JSON.parse(await readFile(path, 'utf8'));
  if (index.gitCommit !== head) throw new Error('Index does not match clone');
  await retirePatches(ctx, head);
  await ctx.redis.publish('scs:events', JSON.stringify({ type: 'patch' }));
}
