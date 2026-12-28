import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { commitSchema, pagePathOfDocFile, quickCodeOf } from '@scswiki/shared';
import { git } from '../content/page-source';
import type { Sql } from '../db/client';
import { communityMaterials } from '../git-sync/render';

export async function contentHead(root: string) {
  // Git sync only refreshes the clone when it has work. Also see direct pushes on
  // quiet days, without checking out files or moving the worker's local branch.
  let ref = 'HEAD';
  if (
    (await realpath(root)) !== (await realpath(process.cwd())) &&
    (await git(root, ['remote'])).split('\n').includes('origin')
  ) {
    ref = 'refs/remotes/origin/main';
    await promisify(execFile)(
      'git',
      ['fetch', '--no-tags', '--no-recurse-submodules', 'origin', '+refs/heads/main:' + ref],
      {
        cwd: root,
        timeout: 60_000,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0' },
      },
    );
  }
  return commitSchema.parse((await git(root, ['rev-parse', '--verify', ref])).trim());
}

type DocCommit = { sha: string; pr: number | null; title: string };

function pageTitle(file: string) {
  if (!file.endsWith('.md')) return '课程资料库';
  const path = pagePathOfDocFile(file.slice(5));
  return quickCodeOf(path)?.title ?? (path.split('/').filter(Boolean).pop() || '首页');
}

export async function docHistory(root: string, from: string, head: string) {
  if (from === head) return [];
  commitSchema.parse(from);
  commitSchema.parse(head);
  // Abort on missing history, force-push or a stale clone. Never replay unrelated history.
  await git(root, ['merge-base', '--is-ancestor', from, head]);
  const log = await git(root, [
    'log',
    '--first-parent',
    '--name-only',
    '--no-renames',
    '--format=%x00%H%x00%an <%ae> %cn <%ce>%x00%B%x00',
    from + '..' + head,
    '--',
    ':(glob)docs/**/*.md',
    ':(exclude)docs/.vitepress/**/tests/**',
    'docs/.vitepress/materials.ts',
    communityMaterials,
    'docs/public/materials/',
  ]);
  // NUL cannot occur in a path or normal git commit text. Never put author addresses,
  // commit messages or review notes into a public card.
  const fields = log.split('\0');
  const commits: DocCommit[] = [];
  for (let i = 1; i < fields.length; i += 4) {
    const [sha, author, message, files] = fields.slice(i, i + 4);
    if (
      /scswiki-sync-bot/i.test(author) ||
      /^SCS-Submission:/im.test(message) ||
      /^Merge pull request #\d+ from \S+\/content-sync\//i.test(message)
    )
      continue;
    const subject = message.split('\n')[0];
    const pr = /^Merge pull request #(\d+)\b|\(#(\d+)\)\s*$/i.exec(subject);
    const file = files.trim().split('\n')[0];
    if (!file) continue;
    const number = pr ? Number(pr[1] ?? pr[2]) : 0;
    commits.push({
      sha,
      pr: number > 0 && number <= 2147483647 ? number : null,
      title: pageTitle(file),
    });
  }
  return commits;
}

export async function directDocs(tx: Sql, commits: DocCommit[]) {
  if (!commits.length) return { count: 0, titles: [] };
  const shas = commits.map((c) => c.sha);
  const prs = commits.flatMap((c) => (c.pr === null ? [] : [c.pr]));
  // Match all batches, even if their submissions were announced on a previous day.
  const known = await tx.query<{ sha: string | null; pr: number | null }>(
    `
    SELECT commit_sha AS sha,NULL::int AS pr FROM git_sync_jobs WHERE commit_sha=ANY($1::text[])
    UNION SELECT merge_commit_sha,NULL FROM git_sync_jobs WHERE merge_commit_sha=ANY($1)
    UNION SELECT merge_commit_sha,pr_number FROM git_sync_batches
      WHERE merge_commit_sha=ANY($1) OR pr_number=ANY($2::int[])
    UNION SELECT synced_commit,NULL FROM knowledge_patches WHERE synced_commit=ANY($1)`,
    [shas, prs],
  );
  const synced = new Set(known.map((row) => row.sha));
  const batches = new Set(known.map((row) => row.pr));
  const direct = commits.filter((c) => !synced.has(c.sha) && (c.pr === null || !batches.has(c.pr)));
  return { count: direct.length, titles: [...new Set(direct.map((c) => c.title))].slice(0, 3) };
}
