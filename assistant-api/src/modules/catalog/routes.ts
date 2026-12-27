import {
  ROUTES,
  catalogSearchQuerySchema,
  commitSchema,
  docFileOf,
  pagePathSchema,
  pageSourceQuerySchema,
  type catalogItemSchema,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import matter from 'gray-matter';
import { z } from 'zod';
import { courseMaterials } from '../../../../docs/.vitepress/materials';
import { catalog } from '../../content/catalog';
import { splitPage } from '../../content/front-matter';
import { git, normalized } from '../../content/page-source';
import type { Context } from '../../context';
import { fail } from '../../http/errors';
import { publicRead } from '../../http/guards';
import { sha256 } from '../../lib/hmac';

type Item = z.infer<typeof catalogItemSchema>;
function place({ title, url, searchCode }: { title: string; url: string; searchCode: string }) {
  const path = new URL(url).pathname.replace(/\.html$/, '');
  const editable = path !== '/events/' && pagePathSchema.safeParse(path).success;
  return { title, url, code: searchCode, path, editable };
}

function search(ctx: Context, { q, kind, limit }: z.infer<typeof catalogSearchQuerySchema>) {
  const index = catalog(ctx);
  const groups: Item[][] = [];
  let total = 0;
  function collect<T>(matches: T[], convert: (match: T) => Item) {
    total += matches.length;
    groups.push(matches.slice(0, limit).map(convert));
  }
  if (kind === 'all' || kind === 'page')
    collect(index.pages(q), (p) => ({ kind: 'page', ...place(p), summary: p.summary }));
  if (kind === 'all' || kind === 'material')
    collect(index.materials(q), (m) => {
      const info = place(m);
      return {
        kind: 'material',
        ...info,
        courseKey: info.path.split('/').filter(Boolean).at(-1)!,
        course: m.course,
        format: m.format,
        sizeLabel: m.sizeLabel,
      };
    });
  if (kind === 'all' || kind === 'event')
    collect(index.events(q), (e) => ({
      kind: 'event',
      ...place(e),
      eventKind: e.kind,
      topic: e.topic,
      schedule: e.schedule,
      needsReview: e.needsReview,
      officialUrl: e.officialUrl,
    }));

  // Preserve each index's ranking while giving every matching kind a turn.
  const items: Item[] = [];
  for (let rank = 0; items.length < Math.min(limit, total); rank++) {
    for (const group of groups) {
      if (group[rank]) items.push(group[rank]);
      if (items.length === limit) break;
    }
  }
  return { items, total, degraded: ctx.overlay.effectiveChunks().length === 0 };
}

const source = z.object({ name: z.string().min(1), url: z.string().nullable().catch(null) });

async function readPage(root: string, baseCommit: string, path: string) {
  const file = await git(root, ['show', baseCommit + ':' + docFileOf(path)]).catch(() =>
    fail('page_not_found'),
  );
  const { front, body } = splitPage(file);
  // Explicit options bypass gray-matter's unbounded process-wide file cache.
  const { data } = matter(front, {});
  if (data.meta_exempt === true) fail('page_not_found');
  const sources = Array.isArray(data.sources)
    ? data.sources.flatMap((entry: unknown) => {
        const parsed = source.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return {
    path,
    title: typeof data.title === 'string' ? data.title : path,
    status: typeof data.status === 'string' ? data.status : null,
    contentType: typeof data.content_type === 'string' ? data.content_type : null,
    sources,
    baseCommit,
    baseSha256: sha256(file),
    body,
  };
}

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.catalogCourses, async (req) => {
    await publicRead(ctx, req, 'catalog.courses', 120);
    return {
      items: Object.entries(courseMaterials).map(([courseKey, course]) => ({
        courseKey,
        title: course.title,
        path: '/materials/' + courseKey,
        categories: course.categories.map(({ title, resources }) => ({
          title,
          resources: resources.map((r) => r.title),
        })),
      })),
    };
  });
  app.get(ROUTES.catalogSearch, async (req) => {
    await publicRead(ctx, req, 'catalog.search', 120);
    return search(ctx, catalogSearchQuerySchema.parse(req.query));
  });

  const cache = new Map<string, Awaited<ReturnType<typeof readPage>>>();
  app.get(ROUTES.pageSource, async (req) => {
    await publicRead(ctx, req, 'pages.source', 60);
    const { path } = pageSourceQuerySchema.parse(req.query);
    if (path === '/events/' || path.endsWith('/index')) fail('page_not_found');
    const root = ctx.env.contentRepoDir;
    if (!root) fail('not_configured');
    const head = await git(root, ['rev-parse', 'main^{commit}']).catch(() =>
      fail('not_configured'),
    );
    const commit = commitSchema.parse(head.trim());
    const key = commit + ':' + path;
    const page = cache.get(key) ?? (await readPage(root, commit, path));
    cache.delete(key);
    cache.set(key, page);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);

    // A takedown or pending edit can change independently of the Git commit.
    const [patch] = await ctx.db.query<{ hidden: boolean }>(
      `SELECT page_source = '' AS hidden FROM knowledge_patches
        WHERE op='replace_page' AND status='active' AND target_url=$1`,
      [normalized(path)],
    );
    if (patch?.hidden) fail('page_taken_down');
    return { ...page, pendingUpdate: Boolean(patch) };
  });
}
