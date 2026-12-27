import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  commitSchema,
  docFileOf,
  pagePathOf,
  type PayloadOf,
  type SubmissionPayload,
  type SubmissionDetail,
} from '@scswiki/shared';
import matter from 'gray-matter';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { fail } from '../http/errors';
import { sha256 } from '../lib/hmac';
import {
  mutate,
  MutationError,
  type ApprovedSubmission,
  type RepoReader,
} from '../git-sync/render';
import { splitPage } from './front-matter';
import { matches, mergeBody } from './base-state';
import { assertPage, assertPayload } from './markdown-worker';

const run = promisify(execFile);
export type Edit = PayloadOf<'page_revision'> | PayloadOf<'quick_fix'>;
export const normalized = (url: string) =>
  url
    .split(/[?#]/)[0]
    .replace(/\.html$/, '')
    .replace(/\/$/, '') || '/';

export async function git(root: string, args: string[]) {
  return (await run('git', args, { cwd: root, timeout: 4000, maxBuffer: 2 * 1024 * 1024 })).stdout;
}
export async function contains(root: string, commit: string, head = 'main') {
  if (
    !commitSchema.safeParse(commit).success ||
    !(head === 'main' || commitSchema.safeParse(head).success)
  )
    return false;
  try {
    await git(root, ['merge-base', '--is-ancestor', commit, head]);
    return true;
  } catch {
    return false;
  }
}
export async function removalValid(root: string, merged: string, commit: string, path: string) {
  if (
    merged === commit ||
    !(await contains(root, commit)) ||
    !(await contains(root, merged, commit))
  )
    return false;
  return (
    (
      await git(root, [
        'diff-tree',
        '-m',
        '--name-only',
        '--no-commit-id',
        '-r',
        commit,
        '--',
        docFileOf(path),
      ])
    ).trim().length > 0
  );
}

export async function original(ctx: Context, p: Edit) {
  const root = ctx.env.contentRepoDir;
  if (!root) fail('not_configured');
  if (!(await contains(root, p.baseCommit))) fail('base_mismatch');
  const source = await git(root, ['show', p.baseCommit + ':' + docFileOf(p.pagePath)]).catch(() =>
    fail('page_not_found'),
  );
  if (
    p.pagePath === '/events/' ||
    p.pagePath.endsWith('/index') ||
    matter(source).data.meta_exempt === true
  )
    fail('page_not_found');
  if (sha256(source) !== p.baseSha256) fail('base_mismatch');
  return source;
}

type PagePatch = { target_url: string; page_path: string; page_source: string };
export async function effectiveSource(tx: Sql, pagePath: string, root: string | undefined) {
  const [patch] = await tx.query<PagePatch>(
    `SELECT page_source FROM knowledge_patches WHERE op='replace_page' AND status='active' AND target_url=$1`,
    [normalized(pagePath)],
  );
  return patch?.page_source || (await localReader(root).read(docFileOf(pagePath)));
}
export async function baseState(ctx: Context, p: Edit, db: Sql = ctx.db) {
  const source = await original(ctx, p);
  const current = await effectiveSource(db, p.pagePath, ctx.env.contentRepoDir);
  if (current === null) fail('page_not_found');
  const base = splitPage(source).body;
  const body = splitPage(current).body;
  const count = p.type === 'quick_fix' && p.quote ? matches(body, p.quote, p.anchor).length : 0;
  let state: SubmissionDetail['baseState'] = 'current';
  if (sha256(current) !== p.baseSha256) {
    const clean =
      p.type === 'page_revision'
        ? (await mergeBody(
            body,
            base,
            p.proposedBody.replace(/\r\n/g, '\n').replace(/\n*$/, '\n'),
          )) !== null
        : count === 1;
    state = clean ? 'mergeable' : 'conflict';
  }
  return { state, base, body, count, current, currentSha256: sha256(current) };
}

function allowedFile(path: string) {
  if (
    !/^(?:docs\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md|docs\/\.vitepress\/data\/community-(?:materials|pages)\.json|packages\/shared\/src\/data\/quick-codes\.json)$/.test(
      path,
    )
  )
    fail('page_not_found');
}
export function localReader(root = process.cwd()): RepoReader {
  return {
    async read(path) {
      allowedFile(path);
      try {
        return await readFile(resolve(root, path), 'utf8');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async list(prefix) {
      if (!/^docs\/(?:[a-z0-9-]+\/)+$/.test(prefix)) fail('page_not_found');
      try {
        return (await readdir(resolve(root, prefix))).map((f) => prefix + f);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
      }
    },
  };
}
export function overlayReader(base: RepoReader, files: Map<string, string>): RepoReader {
  return {
    async read(path) {
      return files.get(path) ?? (await base.read(path));
    },
    async list(prefix) {
      return [
        ...new Set([
          ...(await base.list(prefix)),
          ...[...files.keys()].filter((path) => path.startsWith(prefix)),
        ]),
      ];
    },
  };
}
export async function effectiveReader(ctx: Context) {
  const rows = await ctx.db.query<PagePatch>(
    `SELECT k.target_url,k.page_source,s.page_path FROM knowledge_patches k JOIN submissions s ON s.id=k.submission_id WHERE k.status='active' AND k.op='replace_page' AND k.page_source<>''`,
  );
  return overlayReader(
    localReader(ctx.env.contentRepoDir),
    new Map(rows.map((p) => [docFileOf(p.page_path), p.page_source])),
  );
}

export async function checkedMutation(s: ApprovedSubmission, repo: RepoReader) {
  const path = pagePathOf(s.payload);
  const before = await repo.read(docFileOf(path));
  await assertPayload(s.payload, s.baseBody ?? '', s.resolution);
  try {
    const files = await mutate(s, repo);
    for (const file of files) {
      if (file.path.endsWith('.md')) await assertPage(file.content, before, path);
    }
    return files;
  } catch (error) {
    if (error instanceof MutationError) fail(error.code);
    throw error;
  }
}
export async function checkSubmission(ctx: Context, id: string, p: SubmissionPayload) {
  if (p.type === 'course_material') return null;
  const repo = await effectiveReader(ctx);
  if (p.type === 'quick_fix' || p.type === 'page_revision') {
    const { state, base } = await baseState(ctx, p);
    if (p.type === 'page_revision') {
      if (/^\/(?:start|services|campus|career|research)\//.test(p.pagePath) && !p.sourceUrls.length)
        fail('source_required');
      if (base.trim().replace(/\r\n/g, '\n') === p.proposedBody.trim().replace(/\r\n/g, '\n'))
        fail('no_change');
    } else {
      if (p.quote && !matches(base, p.quote, p.anchor).length) fail('quote_not_found');
      if (!p.quote || !p.replacement || matches(base, p.quote, p.anchor).length !== 1) {
        await assertPayload(p, base);
        return state;
      }
    }
    // A conflict is reviewable. Check the whole proposed file against the author's
    // base as well, including replacements that can join surrounding markup.
    const baseRepo = overlayReader(
      repo,
      new Map([[docFileOf(p.pagePath), await original(ctx, p)]]),
    );
    await checkedMutation({ id, payload: p, baseBody: base }, baseRepo);
    if (state === 'mergeable') await checkedMutation({ id, payload: p, baseBody: base }, repo);
    return state;
  }
  await checkedMutation({ id, payload: p }, repo);
  return null;
}
