import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { semesterKey, pagePathOfDocFile } from '@scswiki/shared';
import type { Context } from '../context';
import { hmac } from '../lib/hmac';

type Author = {
  name: string;
  mask: string;
  githubId: string | null;
  start: Date;
  end: Date;
  count: number;
  terms: Record<string, number>;
  pages: Map<string, { count: number; last: Date }>;
};

export async function refreshAuthors(ctx: Context) {
  const { contentRepoDir, legacyCutoffAt, piiHmacKey } = ctx.env;
  if (!legacyCutoffAt || !contentRepoDir || !piiHmacKey) throw new Error('Git history unavailable');
  const cutoff = new Date(legacyCutoffAt);
  const { stdout } = await promisify(execFile)(
    'git',
    [
      '-c',
      'core.quotepath=false',
      'log',
      '--no-merges',
      '--before=' + cutoff.toISOString(),
      '--name-only',
      '--format=%x1e%aI%x00%an%x00%ae%x00%(trailers:key=Co-authored-by,valueonly)%x00%(trailers:key=SCS-Contributor,valueonly)%x00',
      'HEAD',
    ],
    { cwd: contentRepoDir, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
  );
  const authors = new Map<string, Author>();
  for (const raw of stdout.split('\x1e').slice(1)) {
    const [iso, name, email, trailers, credit, files] = raw.split('\0');
    const at = new Date(iso);
    if (!files || credit.trim() === 'anonymous' || !(at < cutoff)) continue;
    const coauthors = [...trailers.matchAll(/^(.+?)\s*<([^<>\s]+)>$/gm)].map((m) => [m[1], m[2]]);
    const seen = new Set<string>();
    for (const [label, address] of [[name, email], ...coauthors]) {
      const normalized = address.normalize('NFKC').trim().toLowerCase();
      if (
        !normalized.includes('@') ||
        /\[bot\]|@users\.noreply\.scswiki\.com$/i.test(label + ' ' + normalized)
      )
        continue;
      const key = hmac(piiHmacKey, normalized);
      if (seen.has(key)) continue;
      seen.add(key);
      const person: Author = authors.get(key) ?? {
        name: label
          .replace(/[^\s]+@[^\s]+/g, '贡献者')
          .trim()
          .slice(0, 80),
        mask: normalized.slice(0, 1) + '***@' + normalized.split('@').pop(),
        githubId: normalized.match(/^(\d+)\+[^@]+@users\.noreply\.github\.com$/)?.[1] ?? null,
        start: at,
        end: at,
        count: 0,
        terms: {},
        pages: new Map(),
      };
      const term = semesterKey(at);
      person.count++;
      person.terms[term] = (person.terms[term] ?? 0) + 1;
      if (at < person.start) person.start = at;
      if (at > person.end) person.end = at;
      for (const path of files.trim().split('\n')) {
        if (!/^docs\/[a-z0-9/-]+\.md$/.test(path)) continue;
        const page = pagePathOfDocFile(path.slice(5));
        const current = person.pages.get(page) ?? { count: 0, last: at };
        current.count++;
        if (at > current.last) current.last = at;
        person.pages.set(page, current);
      }
      authors.set(key, person);
    }
  }
  for (const [key, a] of authors)
    await ctx.db.tx(async (tx) => {
      const [{ id }] = await tx.query<{ id: string }>(
        `INSERT INTO git_authors(email_hmac,email_masked,author_name,github_user_id,commit_count,commits_by_semester,first_commit_at,last_commit_at)
  VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(email_hmac) DO UPDATE SET author_name=excluded.author_name,github_user_id=excluded.github_user_id,
  commit_count=excluded.commit_count,commits_by_semester=excluded.commits_by_semester,first_commit_at=excluded.first_commit_at,last_commit_at=excluded.last_commit_at,refreshed_at=now() RETURNING id`,
        [key, a.mask, a.name, a.githubId, a.count, JSON.stringify(a.terms), a.start, a.end],
      );
      for (const [page, rec] of a.pages)
        await tx.query(
          `INSERT INTO page_contributors(page_path,source,git_author_id,contribution_count,last_contributed_at)
  VALUES($1,'git_history',$2,$3,$4) ON CONFLICT(page_path,git_author_id) WHERE source='git_history' DO UPDATE
  SET contribution_count=excluded.contribution_count,last_contributed_at=excluded.last_contributed_at`,
          [page, id, rec.count, rec.last],
        );
    });
}
