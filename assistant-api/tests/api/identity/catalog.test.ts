import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ROUTES,
  catalogCoursesResponseSchema,
  catalogSearchResponseSchema,
  pageSourceResponseSchema,
} from '@scswiki/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { courseMaterials } from '../../../../docs/.vitepress/materials';
import { buildApp } from '../../../src/app';
import { closeContext, type Context } from '../../../src/context';
import { sha256 } from '../../../src/lib/hmac';
import { testContext, testEnv, testUser } from '../../fixtures/app';

let ctx: Context;
let app: Awaited<ReturnType<typeof buildApp>>;
let root: string;
let commit: string;
const body = '\r\n# 操作系统\r\n\r\n正文\r\n';
const file =
  [
    '---',
    'title: 操作系统测试',
    'status: active',
    'content_type: verified',
    'sources:',
    '  - name: 课程说明',
    '    url: https://example.org/course',
    '  - name: 无链接',
    '  - name: 错误链接',
    '    url: 42',
    '  - name: 32',
    '  - null',
    '---',
    '',
  ].join('\r\n') + body;

async function git(...args: string[]) {
  return (await promisify(execFile)('git', args, { cwd: root })).stdout.trim();
}
async function save() {
  await git('add', '.');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'fixture');
  return git('rev-parse', 'main');
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'scswiki-catalog-'));
  await git('init', '-b', 'main');
  await git('config', 'core.autocrlf', 'false');
  for (const path of ['docs/start', 'docs/events', 'packages/shared/src/data'])
    await mkdir(join(root, path), { recursive: true });
  await writeFile(join(root, 'docs/start/index.md'), file);
  await writeFile(join(root, 'docs/start/private.md'), '---\nmeta_exempt: true\n---\nprivate');
  await writeFile(
    join(root, 'docs/start/odd.md'),
    '---\nstatus: [1]\ncontent_type: 4\nsources: true\n---\ntext',
  );
  await writeFile(
    join(root, 'docs/events/demo.md'),
    `---
title: 操作系统竞赛
status: needs-review
event:
  kind: 学科竞赛
  topic: 操作系统
  eyebrow: 竞赛
  cover: code
  tags: [操作系统]
  beginner: true
  schedule: 待定
  checked: '2026-01-01'
  order: 1
---
`,
  );
  await writeFile(
    join(root, 'packages/shared/src/data/quick-codes.json'),
    JSON.stringify(
      ['/start/', '/events/', '/start/extra.html', '/'].map((path, i) => ({
        path,
        code: 'P-TEST-' + i,
        title: '操作系统入口 ' + i,
        breadcrumb: '测试',
      })),
    ),
  );
  commit = await save();
  await writeFile(join(root, 'docs/start/index.md'), 'uncommitted');
  ctx = await testContext({ env: testEnv({ SCS_CONTENT_REPO_DIR: root }) });
  app = await buildApp(ctx);
  ctx.overlay.setBase([], null);
});
afterAll(async () => {
  await app.close();
  await closeContext(ctx);
  await rm(root, { recursive: true, force: true });
});

const read = (path: string) => app.inject({ url: ROUTES.pageSource, query: { path } });

describe('public catalog', () => {
  it('lists the same courses, categories and existing resource titles as submission validation', async () => {
    const res = await app.inject({ url: ROUTES.catalogCourses });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { items } = catalogCoursesResponseSchema.parse(res.json());
    expect(items).toEqual(
      Object.entries(courseMaterials).map(([courseKey, course]) => ({
        courseKey,
        title: course.title,
        path: '/materials/' + courseKey,
        categories: course.categories.map((c) => ({
          title: c.title,
          resources: c.resources.map((r) => r.title),
        })),
      })),
    );
  });

  it('interleaves ranked results, counts before limiting, and tracks index availability', async () => {
    async function search(query: Record<string, string>) {
      const res = await app.inject({ url: ROUTES.catalogSearch, query });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      return catalogSearchResponseSchema.parse(res.json());
    }
    const q = '操作系统';
    const result = await search({ q, limit: '4' });
    expect(result.degraded).toBe(true);
    expect(result.total).toBeGreaterThan(4);
    expect(result.items.map((i) => i.kind)).toEqual(['page', 'material', 'event', 'page']);
    expect(result.items[0]).toMatchObject({ path: '/start/', editable: true });
    expect(result.items[1]).toMatchObject({ courseKey: 'computer-os', code: '#M-OS' });
    expect(result.items[2]).toMatchObject({ eventKind: '学科竞赛', needsReview: true });
    expect(result.items[3]).toMatchObject({ path: '/events/', editable: false });
    const pages = await search({ q, kind: 'page' });
    expect(pages.items.map(({ path, editable }) => [path, editable])).toEqual([
      ['/start/', true],
      ['/events/', false],
      ['/start/extra', true],
      ['/', false],
    ]);
    const materials = await search({ q: '#M-OS', kind: 'material' });
    expect(materials.total).toBeGreaterThan(0);
    expect(
      materials.items.every((m) => m.kind === 'material' && m.path === '/materials/computer-os'),
    ).toBe(true);
    ctx.overlay.setBase(
      [
        {
          id: 'chunk',
          file: 'docs/start/index.md',
          url: '/start/',
          title: '首页',
          description: '索引摘要',
          category: 'start',
          content_type: 'verified',
          status: 'active',
          sources: [],
          headingPath: [],
          text: '测试全文',
          embedding: [],
          norm: 0,
        },
      ],
      null,
    );
    expect(await search({ q: '测试全文' })).toMatchObject({
      degraded: false,
      total: 1,
      items: [{ summary: '索引摘要' }],
    });
  });
});

describe('Git page source', () => {
  it('rejects unsafe and excluded paths before accessing the repository', async () => {
    for (const path of [
      '../SECURITY.md',
      '/start/../secrets',
      '/start/faq.html',
      '--help',
      '/start/%2e%2e',
    ])
      expect((await read(path)).json().error.code, path).toBe('validation_failed');
    for (const path of ['/events/', '/start/index', '/start/private', '/start/missing'])
      expect((await read(path)).json().error.code, path).toBe('page_not_found');
    ctx.env.contentRepoDir = undefined;
    try {
      expect((await read('/start/')).json().error.code).toBe('not_configured');
    } finally {
      ctx.env.contentRepoDir = root;
    }
  });

  it('retains the exact Git body and full-file hash, checking overlays even on cache hits', async () => {
    const res = await read('/start/');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const original = pageSourceResponseSchema.parse(res.json());
    expect(original).toEqual({
      path: '/start/',
      title: '操作系统测试',
      status: 'active',
      contentType: 'verified',
      sources: [
        { name: '课程说明', url: 'https://example.org/course' },
        { name: '无链接', url: null },
        { name: '错误链接', url: null },
      ],
      baseCommit: commit,
      baseSha256: sha256(file),
      body,
      pendingUpdate: false,
    });
    expect((await read('/start/odd')).json()).toMatchObject({
      status: null,
      contentType: null,
      sources: [],
      body: 'text',
    });
    const user = await testUser(ctx),
      id = randomUUID();
    await ctx.db.query(
      `INSERT INTO submissions(id,author_user_id,type,title,payload)
      VALUES ($1,$2,'page_revision','测试页面','{"type":"page_revision"}')`,
      [id, user.id],
    );
    await ctx.db.query(
      `INSERT INTO knowledge_patches(submission_id,op,target_url,page_source)
      VALUES($1,'replace_page','/start','not yet in Git')`,
      [id],
    );
    expect((await read('/start/')).json()).toEqual({ ...original, pendingUpdate: true });
    await ctx.db.query(`UPDATE knowledge_patches SET page_source='' WHERE submission_id=$1`, [id]);
    const hidden = await read('/start/');
    expect(hidden.statusCode).toBe(409);
    expect(hidden.json().error.code).toBe('page_taken_down');
    await ctx.db.query(
      `UPDATE knowledge_patches SET status='retired',retired_at=now() WHERE submission_id=$1`,
      [id],
    );
    expect((await read('/start/')).json()).toEqual(original);
    const nextCommit = await save();
    expect((await read('/start/')).json()).toMatchObject({
      baseCommit: nextCommit,
      baseSha256: sha256('uncommitted'),
      body: 'uncommitted',
      pendingUpdate: false,
    });
  });
});
