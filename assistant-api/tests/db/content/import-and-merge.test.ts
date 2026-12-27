import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { crc32, deflateRawSync } from 'node:zlib';
import { pointRange } from '@scswiki/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { importLegacy } from '../../../src/cli/import-legacy-material';
import type { Database } from '../../../src/db/client';
import type { Storage } from '../../../src/lib/storage';
import { loadMicroEditGroup } from '../../../src/modules/moderation/repo';
import { testDatabase } from '../../fixtures/database';

type ZipEntry = { name: string; data?: Buffer; encrypted?: boolean; symlink?: boolean };

function buildZip(items: ZipEntry[]): Buffer {
  const bodies: Buffer[] = [];
  const table: Buffer[] = [];
  let offset = 0;
  for (const { name, data = Buffer.from('课程资料内容'), encrypted, symlink } of items) {
    const utf = Buffer.from(name);
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(encrypted ? 1 : 0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(utf.length, 26);
    bodies.push(local, utf, compressed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    local.copy(entry, 6, 4);
    entry.writeUInt32LE(symlink ? 0xa0000000 : 0, 38);
    entry.writeUInt32LE(offset, 42);
    table.push(entry, utf);
    offset += local.length + utf.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(Buffer.concat(table).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, ...table, end]);
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function createFakeStorage() {
  const objects = new Map<string, { bytes: Buffer; mime: string; etag: string; name: string }>();
  let putCalls = 0;
  let failNext = false;

  const storage: Storage = {
    status: () => (failNext ? 'unavailable' : 'ok'),
    async head(key) {
      if (failNext) throw new Error('storage down');
      const obj = objects.get(key);
      return obj ? { size: obj.bytes.length, etag: obj.etag } : null;
    },
    async get(key) {
      if (failNext) throw new Error('storage down');
      const obj = objects.get(key);
      if (!obj) throw new Error('not found');
      return { stream: Readable.from(Buffer.from(obj.bytes)), etag: obj.etag };
    },
    async put(key, stream, size, mime, name) {
      if (failNext) throw new Error('storage down');
      putCalls += 1;
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== size) throw new Error('size mismatch');
      objects.set(key, { bytes, mime, etag: `"${sha256Hex(bytes)}"`, name });
    },
    async copy(source, target, etag, mime, name) {
      const src = objects.get(source);
      if (!src || src.etag !== etag) throw new Error('etag mismatch');
      objects.set(target, { bytes: Buffer.from(src.bytes), mime, etag: src.etag, name });
    },
    async delete(key) {
      objects.delete(key);
    },
    async presignPut(key) {
      return `https://storage.example.com/${key}`;
    },
    async presignGet(key) {
      return `https://storage.example.com/${key}`;
    },
  };

  return {
    storage,
    objects,
    getPutCalls: () => putCalls,
    setFail: (value: boolean) => {
      failNext = value;
    },
  };
}

let tempDir: string;
let db: Database;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'scs-import-merge-'));
  db = await testDatabase();
}, 30000);

afterAll(async () => {
  await db.close();
  await rm(tempDir, { recursive: true, force: true });
});

describe('G10 legacy material import CLI (importLegacy)', () => {
  let fake: ReturnType<typeof createFakeStorage>;

  beforeEach(() => {
    fake = createFakeStorage();
  });

  it('dry-run prints archive summary, exits 0 and writes nothing to database or storage', async () => {
    const archiveBytes = buildZip([
      { name: 'index.html', data: Buffer.from('<!doctype html><title>Project</title>') },
      { name: 'app.js', data: Buffer.from('console.log("white-house");') },
    ]);
    const filePath = join(tempDir, 'dry-run-cohort.zip');
    await writeFile(filePath, archiveBytes);
    const hash = sha256Hex(archiveBytes);
    const logs: string[] = [];

    const code = await importLegacy(
      [
        '--file',
        filePath,
        '--course',
        'web-frontend',
        '--name',
        'web-frontend-dry-run-cohort',
        '--expect-bytes',
        String(archiveBytes.length),
        '--expect-sha256',
        hash,
        '--operator',
        'ops-admin',
        '--dry-run',
      ],
      { db, storage: fake.storage },
      (line) => logs.push(line),
    );

    expect(code).toBe(0);
    expect(logs).toHaveLength(1);
    const summary = JSON.parse(logs[0]) as {
      key: string;
      url: string;
      size: number;
      sha256: string;
      scan: { entries: number };
    };
    expect(summary.key).toBe(
      `public/materials/web-frontend/${hash.slice(0, 12)}-web-frontend-dry-run-cohort.zip`,
    );
    expect(summary.url).toBe(`https://files.scswiki.com/${summary.key}`);
    expect(summary.size).toBe(archiveBytes.length);
    expect(summary.sha256).toBe(hash);
    expect(summary.scan.entries).toBe(2);
    expect(fake.objects.size).toBe(0);

    const [counts] = await db.query<{
      attachments: number;
      audits: number;
      ledger: number;
      submissions: number;
      patches: number;
    }>(`
      SELECT (SELECT count(*)::int FROM attachments) AS attachments,
             (SELECT count(*)::int FROM audit_logs WHERE action = 'material.legacy_import') AS audits,
             (SELECT count(*)::int FROM contribution_ledger) AS ledger,
             (SELECT count(*)::int FROM submissions) AS submissions,
             (SELECT count(*)::int FROM knowledge_patches) AS patches
    `);
    expect(counts).toEqual({ attachments: 0, audits: 0, ledger: 0, submissions: 0, patches: 0 });
  });

  it('imports once, verifies downloaded bytes, writes 1 audit row, leaves ledger untouched, and is a no-op on repeat', async () => {
    const archiveBytes = buildZip([
      { name: 'index.html', data: Buffer.from('<h1>2025 Cohort</h1>') },
      { name: 'style.css', data: Buffer.from('body { margin: 0; }') },
    ]);
    const filePath = join(tempDir, 'web-frontend-white-house-project-2025-cohort.zip');
    await writeFile(filePath, archiveBytes);
    const hash = sha256Hex(archiveBytes);
    const expectedKey = `public/materials/web-frontend/${hash.slice(0, 12)}-web-frontend-white-house-project-2025-cohort.zip`;

    const [beforeCounts] = await db.query<{
      ledger: number;
      submissions: number;
      patches: number;
    }>(`
      SELECT (SELECT count(*)::int FROM contribution_ledger) AS ledger,
             (SELECT count(*)::int FROM submissions) AS submissions,
             (SELECT count(*)::int FROM knowledge_patches) AS patches
    `);

    const firstLogs: string[] = [];
    const firstCode = await importLegacy(
      [
        '--file',
        filePath,
        '--course',
        'web-frontend',
        '--name',
        'web-frontend-white-house-project-2025-cohort',
        '--expect-bytes',
        String(archiveBytes.length),
        '--expect-sha256',
        hash,
        '--operator',
        'ops-maintainer',
      ],
      { db, storage: fake.storage },
      (line) => firstLogs.push(line),
    );
    expect(firstCode).toBe(0);
    expect(fake.getPutCalls()).toBe(1);
    expect(fake.objects.get(expectedKey)?.bytes.equals(archiveBytes)).toBe(true);

    const [att] = await db.query<{
      id: string;
      source: string;
      status: string;
      uploader_user_id: string | null;
      quarantine_key: string | null;
      public_key: string;
      course_key: string;
      sha256: string;
      published_at: Date | null;
      sha256_verified_at: Date | null;
    }>('SELECT * FROM attachments WHERE public_key = $1', [expectedKey]);
    expect(att).toMatchObject({
      source: 'legacy_import',
      status: 'public',
      uploader_user_id: null,
      quarantine_key: null,
      public_key: expectedKey,
      course_key: 'web-frontend',
      sha256: hash,
    });
    expect(att.published_at).not.toBeNull();
    expect(att.sha256_verified_at).not.toBeNull();

    // Second run: idempotent no-op, prints 'already imported', no extra upload or audit row.
    const secondLogs: string[] = [];
    const secondCode = await importLegacy(
      [
        '--file',
        filePath,
        '--course',
        'web-frontend',
        '--name',
        'web-frontend-white-house-project-2025-cohort',
        '--expect-bytes',
        String(archiveBytes.length),
        '--expect-sha256',
        hash,
        '--operator',
        'ops-maintainer',
      ],
      { db, storage: fake.storage },
      (line) => secondLogs.push(line),
    );
    expect(secondCode).toBe(0);
    expect(secondLogs).toContain('already imported');
    expect(fake.getPutCalls()).toBe(1);

    const audits = await db.query<{ actor_type: string; actor_label: string; entity_id: string }>(
      "SELECT actor_type, actor_label, entity_id FROM audit_logs WHERE action = 'material.legacy_import' AND entity_id = $1",
      [att.id],
    );
    expect(audits).toEqual([
      { actor_type: 'cli', actor_label: 'ops-maintainer', entity_id: att.id },
    ]);

    const [afterCounts] = await db.query<{
      ledger: number;
      submissions: number;
      patches: number;
    }>(`
      SELECT (SELECT count(*)::int FROM contribution_ledger) AS ledger,
             (SELECT count(*)::int FROM submissions) AS submissions,
             (SELECT count(*)::int FROM knowledge_patches) AS patches
    `);
    expect(afterCounts).toEqual(beforeCounts);
  });

  it('exits 2 on expectation mismatch, 3 on unsafe archive, 4 on differing existing object without overwriting, and 5 on storage failure', async () => {
    const validBytes = buildZip([{ name: 'notes.txt', data: Buffer.from('operating systems') }]);
    const validPath = join(tempDir, 'os-notes.zip');
    await writeFile(validPath, validBytes);
    const validHash = sha256Hex(validBytes);

    // Hash mismatch -> exit 2
    expect(
      await importLegacy(
        [
          '--file',
          validPath,
          '--course',
          'computer-os',
          '--name',
          'computer-os-legacy-notes',
          '--expect-bytes',
          String(validBytes.length),
          '--expect-sha256',
          '0'.repeat(64),
          '--operator',
          'ops',
        ],
        { db, storage: fake.storage },
        () => undefined,
      ),
    ).toBe(2);

    // Size mismatch -> exit 2
    expect(
      await importLegacy(
        [
          '--file',
          validPath,
          '--course',
          'computer-os',
          '--name',
          'computer-os-legacy-notes',
          '--expect-bytes',
          String(validBytes.length + 1),
          '--expect-sha256',
          validHash,
          '--operator',
          'ops',
        ],
        { db, storage: fake.storage },
        () => undefined,
      ),
    ).toBe(2);

    // Forbidden executable in archive -> exit 3
    const badZipBytes = buildZip([{ name: 'loader.exe', data: Buffer.from('MZ-payload') }]);
    const badZipPath = join(tempDir, 'bad.zip');
    await writeFile(badZipPath, badZipBytes);
    expect(
      await importLegacy(
        [
          '--file',
          badZipPath,
          '--course',
          'computer-os',
          '--name',
          'computer-os-bad-archive',
          '--expect-bytes',
          String(badZipBytes.length),
          '--expect-sha256',
          sha256Hex(badZipBytes),
          '--operator',
          'ops',
        ],
        { db, storage: fake.storage },
        () => undefined,
      ),
    ).toBe(3);

    // Differing existing object in storage (same byte length, different content) -> exit 4 and never overwritten
    const key = `public/materials/computer-os/${validHash.slice(0, 12)}-computer-os-legacy-notes.zip`;
    const tampered = Buffer.from(validBytes);
    tampered[tampered.length - 1] ^= 0xff;
    fake.objects.set(key, {
      bytes: tampered,
      mime: 'application/zip',
      etag: '"tampered"',
      name: 'computer-os-legacy-notes.zip',
    });

    expect(
      await importLegacy(
        [
          '--file',
          validPath,
          '--course',
          'computer-os',
          '--name',
          'computer-os-legacy-notes',
          '--expect-bytes',
          String(validBytes.length),
          '--expect-sha256',
          validHash,
          '--operator',
          'ops',
        ],
        { db, storage: fake.storage },
        () => undefined,
      ),
    ).toBe(4);
    expect(fake.getPutCalls()).toBe(0);
    expect(fake.objects.get(key)?.bytes.equals(tampered)).toBe(true);

    // Storage outage -> exit 5
    fake.objects.clear();
    fake.setFail(true);
    expect(
      await importLegacy(
        [
          '--file',
          validPath,
          '--course',
          'computer-os',
          '--name',
          'computer-os-outage-notes',
          '--expect-bytes',
          String(validBytes.length),
          '--expect-sha256',
          validHash,
          '--operator',
          'ops',
        ],
        { db, storage: fake.storage },
        () => undefined,
      ),
    ).toBe(5);
  });
});

describe('G12 DB anti-farming 7-day micro-edit merge rule & ledger triggers', () => {
  async function createUser(handlePrefix: string, role: 'student' | 'reviewer' = 'student') {
    const id = randomUUID();
    await db.query('INSERT INTO users(id, handle, display_name, role) VALUES ($1, $2, $3, $4)', [
      id,
      `${handlePrefix}-${id.slice(0, 8)}`,
      handlePrefix,
      role,
    ]);
    return id;
  }

  async function insertApprovedSubmission(
    authorId: string,
    reviewerId: string,
    type: 'quick_fix' | 'page_revision' | 'faq_guide',
    pagePath: string,
    points: number,
  ) {
    const id = randomUUID();
    const payload =
      type === 'faq_guide' ? JSON.stringify({ type: 'faq_guide', kind: 'faq' }) : '{}';
    await db.query(
      `INSERT INTO submissions(
         id, author_user_id, type, status, title, payload,
         target_key, page_path, current_revision_no,
         decided_by_user_id, decided_at, awarded_points
       ) VALUES ($1, $2, $3, 'approved', '测试投稿标题', $4::jsonb, $5, $5, 1, $6, now(), $7)`,
      [id, authorId, type, payload, pagePath, reviewerId, points],
    );
    return id;
  }

  it('caps rapid quick_fix edits at 10, expands cap to 30 with page_revision, and restores reversed points', async () => {
    const student = await createUser('student');
    const reviewer = await createUser('reviewer', 'reviewer');
    const page = '/start/faq';

    // Initially no micro-edit group
    expect(await loadMicroEditGroup(db, student, page)).toBeNull();

    // 1. First quick_fix worth 8 points -> anchor
    const sub1 = await insertApprovedSubmission(student, reviewer, 'quick_fix', page, 8);
    const [anchor] = await db.query<{ id: string }>(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 8, '2026-Fall')
       RETURNING id`,
      [student, reviewer, sub1],
    );

    const groupAfter1 = await loadMicroEditGroup(db, student, page);
    expect(groupAfter1).toEqual({
      anchorLedgerId: anchor.id,
      reasons: ['quick_fix'],
      netPoints: 8,
    });
    expect(pointRange('quick_fix', groupAfter1)).toEqual({
      min: 0,
      max: 2,
      default: 0,
      mergedIntoLedgerId: anchor.id,
    });

    // 2. Second quick_fix worth 2 points -> hits 10-point cap
    const sub2 = await insertApprovedSubmission(student, reviewer, 'quick_fix', page, 2);
    const [child2] = await db.query<{ id: string }>(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 2, '2026-Fall', $4)
       RETURNING id`,
      [student, reviewer, sub2, anchor.id],
    );

    const groupAfter2 = await loadMicroEditGroup(db, student, page);
    expect(pointRange('quick_fix', groupAfter2)).toEqual({
      min: 0,
      max: 0,
      default: 0,
      mergedIntoLedgerId: anchor.id,
    });

    // 3. Third quick_fix worth 0 points is accepted when merged_into_ledger_id is set
    const sub3 = await insertApprovedSubmission(student, reviewer, 'quick_fix', page, 0);
    await db.query(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 0, '2026-Fall', $4)`,
      [student, reviewer, sub3, anchor.id],
    );

    // 4. A page_revision expands the group cap from 10 to 30 (leaving 20)
    const groupBeforeRev = await loadMicroEditGroup(db, student, page);
    expect(pointRange('page_revision', groupBeforeRev)).toEqual({
      min: 0,
      max: 20,
      default: 0,
      mergedIntoLedgerId: anchor.id,
    });

    const sub4 = await insertApprovedSubmission(student, reviewer, 'page_revision', page, 18);
    await db.query(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
       ) VALUES ($1, $2, $3, 'award', 'page_revision', 18, '2026-Fall', $4)`,
      [student, reviewer, sub4, anchor.id],
    );

    // Net is now 28; another quick_fix has max min(10, 30 - 28) = 2
    const groupAfterRev = await loadMicroEditGroup(db, student, page);
    expect(groupAfterRev?.netPoints).toBe(28);
    expect(pointRange('quick_fix', groupAfterRev).max).toBe(2);

    // 5. Reversing child2 (+2) restores 2 points to the cap (net becomes 26 -> quick_fix max 4)
    await db.query(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, delta_points, semester_key, reverses_ledger_id, note
       ) VALUES ($1, $2, $3, 'reversal', -2, '2026-Fall', $4, '撤销重复加分')`,
      [student, reviewer, sub2, child2.id],
    );
    const groupAfterReversal = await loadMicroEditGroup(db, student, page);
    expect(groupAfterReversal?.netPoints).toBe(26);
    expect(pointRange('quick_fix', groupAfterReversal).max).toBe(4);

    // Chaining onto an already-merged child row is blocked by scs_check_ledger_insert
    const subBadChain = await insertApprovedSubmission(student, reviewer, 'quick_fix', page, 1);
    await expect(
      db.query(
        `INSERT INTO contribution_ledger(
           user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
         ) VALUES ($1, $2, $3, 'award', 'quick_fix', 1, '2026-Fall', $4)`,
        [student, reviewer, subBadChain, child2.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('merges across absorbed accounts via scs_effective_user and starts a fresh group after 7 days or anchor reversal', async () => {
    const survivor = await createUser('survivor');
    const absorbed = randomUUID();
    await db.query(
      "INSERT INTO users(id, handle, display_name, status, merged_into_user_id) VALUES ($1, $2, '旧账号', 'merged', $3)",
      [absorbed, `old-${absorbed.slice(0, 8)}`, survivor],
    );
    const reviewer = await createUser('rev', 'reviewer');
    const page = '/services/transfer-major';

    // Historical award recorded under absorbed user id 2 days ago
    const subOld = await insertApprovedSubmission(absorbed, reviewer, 'quick_fix', page, 7);
    const [oldAnchor] = await db.query<{ id: string }>(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, created_at
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 7, '2026-Fall', now() - interval '2 days')
       RETURNING id`,
      [absorbed, reviewer, subOld],
    );

    // Survivor submits a micro-edit on the same page -> folds into absorbed user's anchor!
    const mergedGroup = await loadMicroEditGroup(db, survivor, page);
    expect(mergedGroup).toEqual({
      anchorLedgerId: oldAnchor.id,
      reasons: ['quick_fix'],
      netPoints: 7,
    });
    expect(pointRange('quick_fix', mergedGroup)).toEqual({
      min: 0,
      max: 3,
      default: 0,
      mergedIntoLedgerId: oldAnchor.id,
    });

    const subNew = await insertApprovedSubmission(survivor, reviewer, 'quick_fix', page, 3);
    await db.query(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 3, '2026-Fall', $4)`,
      [survivor, reviewer, subNew, oldAnchor.id],
    );

    // Different page does not merge and trigger rejects cross-page merge target
    expect(await loadMicroEditGroup(db, survivor, '/start/sh')).toBeNull();
    const subOtherPage = await insertApprovedSubmission(
      survivor,
      reviewer,
      'quick_fix',
      '/start/sh',
      2,
    );
    await expect(
      db.query(
        `INSERT INTO contribution_ledger(
           user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
         ) VALUES ($1, $2, $3, 'award', 'quick_fix', 2, '2026-Fall', $4)`,
        [survivor, reviewer, subOtherPage, oldAnchor.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // Expired anchor (> 7 days old) starts a new group and cannot be merged into
    const expiredPage = '/campus/network';
    const subExpired = await insertApprovedSubmission(
      survivor,
      reviewer,
      'quick_fix',
      expiredPage,
      6,
    );
    const [expiredAnchor] = await db.query<{ id: string }>(
      `INSERT INTO contribution_ledger(
         user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, created_at
       ) VALUES ($1, $2, $3, 'award', 'quick_fix', 6, '2026-Fall', now() - interval '8 days')
       RETURNING id`,
      [survivor, reviewer, subExpired],
    );
    expect(await loadMicroEditGroup(db, survivor, expiredPage)).toBeNull();

    const subAfterWindow = await insertApprovedSubmission(
      survivor,
      reviewer,
      'quick_fix',
      expiredPage,
      2,
    );
    await expect(
      db.query(
        `INSERT INTO contribution_ledger(
           user_id, reviewer_id, submission_id, kind, reason_code, delta_points, semester_key, merged_into_ledger_id
         ) VALUES ($1, $2, $3, 'award', 'quick_fix', 2, '2026-Fall', $4)`,
        [survivor, reviewer, subAfterWindow, expiredAnchor.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
