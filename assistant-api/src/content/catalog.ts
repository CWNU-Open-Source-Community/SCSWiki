import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  quickCodeOf,
  resolveQuickCode,
  type QuickCode,
  type SubmissionPayload,
} from '@scswiki/shared';
import matter from 'gray-matter';
import {
  builtinCourseMaterials,
  type CourseMaterials,
  type MaterialResource,
} from '../../../docs/.vitepress/materials';
import { eventSchema } from '../../../docs/.vitepress/event-schema';
import type { CommunityMaterialsFile } from '../../../docs/.vitepress/community-materials';
import type { Context } from '../context';
import { normalizeUrl, type KnowledgeOverlay } from '../knowledge/overlay';

type Place = { url: string; breadcrumb: string; searchCode: string; title: string };
type Material = Place & { course: string; format: string; sizeLabel: string };
type Event = Place & {
  kind: string;
  topic: string;
  schedule: string;
  needsReview: boolean;
  officialUrl: string | null;
};
type Page = Place & { summary: string };
type Catalog = {
  materials(q: string): Material[];
  events(q: string): Event[];
  pages(q: string): Page[];
};
export type CatalogPatch = {
  submissionId: string;
  targetUrl: string;
  pageSource: string | null;
  payload: SubmissionPayload;
  files: { id: string; extension: string; sha256: string; size: number }[];
};
const catalogs = new WeakMap<KnowledgeOverlay, Catalog>();
const norm = (text: string) => text.normalize('NFKC').trim().toUpperCase();
const courses: Record<string, CourseMaterials> = builtinCourseMaterials;

function index<T extends Place>() {
  const rows: { item: T; text: string; title: string }[] = [];
  return {
    add(item: T, words: string) {
      rows.push({ item, text: norm(words), title: norm(item.title) });
    },
    search(raw: string) {
      const q = norm(raw);
      const code = resolveQuickCode(q)?.code ?? q.replace(/^#/, '');
      if (/^[MEP]-[A-Z0-9-]+$/.test(code))
        return rows.filter((r) => r.item.searchCode === '#' + code).map((r) => r.item);
      return rows
        .flatMap(({ item, title, text }) => {
          const score = title === q ? 4 : title.includes(q) ? 3 : text.includes(q) ? 2 : 0;
          return score ? [{ item, score }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .map((r) => r.item);
    },
  };
}
function sourceRoot(ctx: Context) {
  const path = ctx.env.contentRepoDir ?? process.cwd();
  return existsSync(join(path, 'docs')) ? path : process.cwd();
}
function readJson<T>(root: string, path: string, fallback: T): T {
  const file = join(root, path);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback;
}
export function buildCatalog(ctx: Context, patches: CatalogPatch[], revoked: Set<string>) {
  const root = sourceRoot(ctx);
  const records = readJson<QuickCode[]>(root, 'packages/shared/src/data/quick-codes.json', []);
  const registry = new Map(records.map((code) => [normalizeUrl(code.path), code]));
  const hidden = new Set(patches.filter((p) => p.pageSource === '').map((p) => p.targetUrl));
  const place = (path: string, title: string): Place => {
    const entry = registry.get(normalizeUrl(path)) ?? quickCodeOf(path);
    const code =
      entry?.code ??
      (path.startsWith('/events/')
        ? 'E-' + path.slice(8)
        : 'P-' + path.slice(1).replaceAll('/', '-')
      ).toUpperCase();
    return {
      title,
      url: ctx.env.siteOrigin + path,
      breadcrumb:
        entry?.breadcrumb ??
        (path.startsWith('/events/') ? 'SCSWiki 活动与竞赛 → ' : 'SCSWiki → ') + title,
      searchCode: '#' + code,
    };
  };
  const eventSources = new Map<string, string>();
  const directory = join(root, 'docs/events');
  if (existsSync(directory))
    for (const name of readdirSync(directory)) {
      if (/^[a-z0-9-]+\.md$/.test(name))
        eventSources.set(
          '/events/' + name.slice(0, -3),
          readFileSync(join(directory, name), 'utf8'),
        );
    }
  for (const patch of patches)
    if (patch.targetUrl.startsWith('/events/') && patch.pageSource !== null)
      eventSources.set(patch.targetUrl, patch.pageSource);
  const events = index<Event>();
  for (const [path, source] of eventSources) {
    if (!source || hidden.has(path)) continue;
    const { data } = matter(source);
    const parsed = eventSchema.safeParse(data.event);
    if (!parsed.success) continue;
    const event = parsed.data;
    const title = String(data.title);
    events.add(
      {
        ...place(path, title),
        kind: event.kind,
        topic: event.topic ?? '',
        schedule: event.schedule,
        needsReview: Boolean(event.reviewRequired || data.status === 'needs-review'),
        officialUrl: event.officialUrl ?? null,
      },
      [event.topic, ...event.tags, ...(event.aliases ?? [])].join(' '),
    );
  }
  const materials = index<Material>();
  const hashes = new Set<string>();
  function add(courseKey: string, resource: MaterialResource) {
    const path = '/materials/' + courseKey;
    const course = courses[courseKey]?.title;
    if (!course || hidden.has(path)) return;
    const files = resource.files.filter((f) => {
      if (!f.sha256) return true;
      if (hashes.has(f.sha256)) return false;
      hashes.add(f.sha256);
      return true;
    });
    if (!files.length) return;
    const bytes = files.reduce(
      (n, f) =>
        n +
        (f.size ??
          (f.href.startsWith('/materials/')
            ? (statSync(join(root, 'docs/public', f.href), { throwIfNoEntry: false })?.size ?? 0)
            : 0)),
      0,
    );
    const sizeLabel =
      bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB';
    materials.add(
      {
        ...place(path, resource.title),
        course,
        format: [...new Set(files.map((f) => f.format))].join('、'),
        sizeLabel,
      },
      [course, courseKey, resource.description, ...files.map((f) => f.title)].join(' '),
    );
  }
  for (const patch of patches) {
    const p = patch.payload;
    if (p.type !== 'course_material') continue;
    add(p.courseKey, {
      title: p.title,
      description: p.description,
      status: '已授权公开',
      files: patch.files.map((f) => ({
        title: p.files.find((file) => file.attachmentId === f.id)?.title ?? p.title,
        href: '',
        format: f.extension.toUpperCase(),
        sha256: f.sha256,
        size: f.size,
      })),
    });
  }
  const community = readJson<CommunityMaterialsFile>(
    root,
    'docs/.vitepress/data/community-materials.json',
    { version: 1, entries: [] },
  );
  for (const entry of community.entries)
    if (!revoked.has(entry.submissionId)) add(entry.courseKey, entry.resource);
  for (const [key, course] of Object.entries(courses))
    for (const category of course.categories)
      for (const resource of category.resources) add(key, resource);

  let chunks: ReturnType<KnowledgeOverlay['effectiveChunks']> | undefined;
  let pages = index<Page>();
  return {
    materials: materials.search,
    events: events.search,
    pages(q: string) {
      const current = ctx.overlay.effectiveChunks();
      if (chunks !== current) {
        chunks = current;
        const grouped = new Map<string, { item: Page; words: string[] }>();
        for (const c of current) {
          const path = normalizeUrl(c.url);
          if (hidden.has(path)) continue;
          const row = grouped.get(path) ?? {
            item: { ...place(c.url, c.title), summary: c.description },
            words: [] as string[],
          };
          row.words.push(c.text, c.description, ...c.headingPath);
          grouped.set(path, row);
        }
        for (const code of records) {
          const path = normalizeUrl(code.path);
          if (!hidden.has(path) && !grouped.has(path))
            grouped.set(path, {
              item: { ...place(code.path, code.title), summary: code.title },
              words: [],
            });
        }
        pages = index<Page>();
        for (const { item, words } of grouped.values()) pages.add(item, words.join(' '));
      }
      return pages.search(q);
    },
  };
}
export function replaceCatalog(ctx: Context, table: Catalog) {
  catalogs.set(ctx.overlay, table);
}
export function catalog(ctx: Context): Catalog {
  let value = catalogs.get(ctx.overlay);
  if (!value) {
    value = buildCatalog(ctx, [], new Set());
    replaceCatalog(ctx, value);
  }
  return value;
}
