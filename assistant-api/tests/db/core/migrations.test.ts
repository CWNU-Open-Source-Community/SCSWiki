import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { migrate, type Database } from '../../../src/db/client';
import { testDatabase } from '../../fixtures/database';

let db: Database;
const id = randomUUID(),
  other = randomUUID(),
  hash = 'a'.repeat(64);
const now = new Date(),
  later = new Date(Date.now() + 3600000);
type Values = Record<string, unknown>;
type Cases = Record<string, Values>;

// Deliberately violate a single named constraint per statement. Check the reported
// constraint so an unrelated cast, FK or NOT NULL failure cannot make a case pass.
const tested: string[] = [];
function checks(table: string, base: Values, cases: Cases, prefix = table) {
  for (const [suffix, patch] of Object.entries(cases)) {
    const constraint = prefix + '_' + suffix + '_ck';
    tested.push(constraint);
    it(constraint, async () => {
      const record = { ...base, ...patch };
      const cols = Object.keys(record)
        .map((k) => '"' + k + '"')
        .join(',');
      const args = Object.keys(record)
        .map((_, i) => '$' + (i + 1))
        .join(',');
      await expect(
        db.query(
          'INSERT INTO ' + table + '(' + cols + ') VALUES(' + args + ')',
          Object.values(record),
        ),
      ).rejects.toMatchObject({ code: '23514', constraint });
    });
  }
}

beforeAll(async () => {
  db = await testDatabase();
  await migrate(db);
}, 30000);
afterAll(async () => db.close());
describe('Drizzle migration history', () => {
  it('is repeatable, has 37 tables and restricts the runtime role', async () => {
    expect(
      await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'"),
    ).toEqual([{ n: 37 }]);
    expect(await db.query('SELECT count(*)::int n FROM drizzle.__drizzle_migrations')).toEqual([
      { n: 7 },
    ]);
    for (const table of [
      'bot_digest_state',
      'bot_broadcasts',
      'bot_digest_submissions',
      'bot_broadcast_deliveries',
      'bot_submission_deliveries',
    ]) {
      expect(
        await db.query(
          `SELECT has_table_privilege('scs_app',$1,'SELECT') AND has_table_privilege('scs_app',$1,'INSERT')
          AND has_table_privilege('scs_app',$1,'UPDATE') AS allowed,
          has_table_privilege('scs_app',$1,'DELETE,TRUNCATE') AS destructive`,
          [table],
        ),
      ).toEqual([{ allowed: true, destructive: false }]);
    }
    for (const table of ['contribution_ledger', 'submission_revisions', 'audit_logs']) {
      const [permissions] = await db.query(
        "SELECT has_table_privilege('scs_app',$1,'INSERT') AS append,has_table_privilege('scs_app',$1,'UPDATE,DELETE,TRUNCATE') AS change",
        [table],
      );
      expect(permissions).toEqual({ append: true, change: false });
    }
    for (const [column, allowed] of [
      ['last_used_at', true],
      ['revoked_at', true],
      ['revoked_reason', true],
      ['scopes', false],
      ['user_id', false],
      ['token_hash', false],
      ['expires_at', false],
    ])
      expect(
        await db.query(
          "SELECT has_column_privilege('scs_app','personal_access_tokens',$1,'UPDATE') u",
          [column],
        ),
      ).toEqual([{ u: allowed }]);
  });
  it('covers all checks, including future migrations', async () => {
    const names = await db.query<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE contype='c' AND connamespace='public'::regnamespace",
    );
    expect(names.map((row) => row.conname).sort()).toEqual([...tested].sort());
  });
});

checks('bot_broadcasts', { key: 'test' }, { status: { status: 'unexpected' } });
checks(
  'bot_broadcast_deliveries',
  { broadcast_key: 'test', group_id: id },
  { status: { status: 'unexpected' } },
);
checks(
  'users',
  { id, handle: 'example', display_name: '示例' },
  {
    handle: { handle: 'A!' },
    display_name: { display_name: '' },
    bio: { bio: '文'.repeat(201) },
    merged: { status: 'merged' },
    not_self_merged: { status: 'merged', merged_into_user_id: id },
    password: { password_updated_at: now },
  },
);
checks(
  'user_identities',
  { user_id: id, provider: 'github', provider_subject: 'user' },
  {
    email: { provider: 'email' },
    email_norm: { email_normalized: 'UPPER' },
  },
);
checks(
  'email_otps',
  {
    email_normalized: 'user',
    purpose: 'login',
    code_hmac: hash,
    binding_hash: hash,
    request_ip_hash: hash,
    expires_at: later,
  },
  {
    attempts: { attempts: 6 },
    consumed: { status: 'consumed' },
    user: { purpose: 'step_up' },
    expiry: { expires_at: new Date(0) },
  },
);
checks(
  'sessions',
  {
    user_id: id,
    token_hash: hash,
    auth_method: 'email_otp',
    idle_expires_at: now,
    expires_at: later,
  },
  {
    expiry: { expires_at: new Date(0) },
    revoked: { revoked_at: now },
  },
);
checks(
  'identity_tickets',
  {
    kind: 'merge',
    ticket_hash: hash,
    binding_hash: hash,
    provider: 'github',
    provider_subject: '1',
    expires_at: later,
  },
  {
    merge: { source_user_id: id, target_user_id: id },
  },
);
checks(
  'oauth_states',
  {
    state_hash: hash,
    provider: 'github',
    intent: 'login',
    code_verifier_enc: 'x',
    binding_hash: hash,
    expires_at: later,
  },
  {
    provider: { provider: 'email' },
    nonce: { provider: 'google' },
    link: { intent: 'link' },
    return_to: { return_to: '//external' },
  },
);
checks(
  'personal_access_tokens',
  {
    user_id: id,
    name: '命令行',
    kind: 'manual',
    token_hash: hash,
    token_prefix: 'scs_pat_Ab-_',
    scopes: '{contribute:read}',
  },
  {
    name: { name: '' },
    token_hash: { token_hash: 'A'.repeat(64) },
    token_prefix: { token_prefix: 'scs_pat_Ab-_x' },
    scopes: { scopes: '{contribute:write}' },
    client: { kind: 'device' },
    expiry: { expires_at: new Date(0) },
    revoked: { revoked_at: now },
  },
);
checks(
  'device_auth_requests',
  {
    device_code_hash: hash,
    user_code_hmac: hash,
    requested_scopes: '{contribute:read}',
    client_info: '{}',
    request_ip_hash: hash,
    expires_at: later,
  },
  {
    requested: { requested_scopes: '{contribute:write}' },
    granted: { granted_scopes: '{contribute:read}' },
    decided: { user_id: id },
    consumed: { consumed_at: now },
    interval: { poll_interval_seconds: 4 },
    expiry: { expires_at: new Date(0) },
  },
);
checks(
  'submissions',
  { author_user_id: id, type: 'quick_fix', title: '测试', payload: '{}' },
  {
    title: { title: '' },
    target: { target_key: '' },
    revision: { current_revision_no: -1 },
    claim: { claimed_by_user_id: other, claim_expires_at: now },
    claim_pair: { claimed_by_user_id: other },
    decided: { decided_by_user_id: other, decided_at: now },
    no_self_review: {
      status: 'in_review',
      claimed_by_user_id: id,
      claim_expires_at: later,
      target_key: 'page',
      page_path: '/page',
      current_revision_no: 1,
    },
    points: { awarded_points: 10 },
    sync: { git_sync_status: 'pending' },
  },
);
checks(
  'submission_revisions',
  {
    submission_id: id,
    revision_no: 1,
    title: '标题',
    payload: '{}',
    payload_version: 1,
    payload_sha256: hash,
    created_by_user_id: id,
  },
  { no: { revision_no: 0 } },
);
checks(
  'submission_attachments',
  { submission_id: id, attachment_id: other },
  { position: { position: 5 } },
);
checks(
  'attachments',
  {
    uploader_user_id: id,
    original_name: 'file.pdf',
    extension: 'pdf',
    declared_mime: 'application/pdf',
    size_bytes: 32,
    sha256: hash,
    quarantine_key: 'quarantine/a',
  },
  {
    source: { uploader_user_id: null },
    public: { status: 'promoting' },
    published: {
      status: 'public',
      public_key: 'public/a',
      course_key: 'os',
      detected_mime: 'application/pdf',
      scan_result: '{}',
      sha256_verified_at: now,
    },
    reject: { status: 'rejected' },
    deleted: { deleted_at: now },
    size: { size_bytes: 104857601 },
    sha256: { sha256: 'wrong' },
    extension: { extension: '!' },
    name: { original_name: '' },
  },
);
checks(
  'moderation_reviews',
  { submission_id: id, revision_no: 1, reviewer_user_id: other, action: 'comment' },
  {
    points: { action: 'approve' },
    resolution: { resolution: '{}' },
    note: { action: 'reject' },
  },
);
checks(
  'submission_ai_prereviews',
  { submission_id: id, revision_no: 1 },
  {
    status: { status: 'unknown' },
    risk: { risk_level: 'critical' },
    completed: { status: 'completed' },
  },
);
checks(
  'git_authors',
  {
    email_hmac: hash,
    email_masked: 'masked',
    author_name: '测试',
    commits_by_semester: '{}',
    first_commit_at: now,
    last_commit_at: now,
  },
  { count: { commit_count: 0 } },
);
checks(
  'git_identity_claims',
  { user_id: id, git_author_id: other, evidence: 'verified_email' },
  {
    decided: { decided_at: now },
    admin: { evidence: 'admin_review', status: 'verified', decided_at: now },
  },
);
checks(
  'page_contributors',
  {
    page_path: '/study/os',
    source: 'submission',
    user_id: id,
    submission_id: other,
    last_contributed_at: now,
  },
  {
    source: { user_id: null },
    path: { page_path: 'relative' },
    count: { contribution_count: 0 },
  },
);
checks('git_sync_batches', { branch: 'test' }, { merged: { status: 'merged' } });
checks(
  'git_sync_jobs',
  { submission_id: id, credit_trailer: 'example' },
  {
    required: { status: 'not_required' },
    lock: { locked_by: 'w' },
    pr: { status: 'pr_open' },
    synced: { status: 'synced' },
    taken_down: { last_error_code: 'taken_down' },
    attempts: { attempts: 9 },
  },
);
checks(
  'knowledge_patches',
  { submission_id: id, op: 'add', target_url: '/study/os' },
  {
    url: { target_url: '/page#hash' },
    source: { op: 'replace_page' },
    retired: { status: 'retired' },
    removal: { removal_commit: 'x', page_source: '' },
    commit: { synced_commit: 'x' },
  },
);
checks(
  'knowledge_patch_chunks',
  { patch_id: id, ordinal: 0, chunk: '{}' },
  { embedding: { embedding_model: 'missing' } },
);
checks(
  'outbox_jobs',
  { topic: 'attachment.scan', dedupe_key: 'key', payload: '{}' },
  {
    topic: { topic: 'otp.send' },
    lock: { locked_until: now },
    finished: { status: 'dead' },
  },
);
checks(
  'bot_clients',
  {
    key_id: 'bk_1234567890AB',
    name: 'bot',
    kind: 'custom',
    output_mode: 'standard',
    scopes: '{bot:read}',
    secret_enc: 'x',
    created_by_user_id: id,
  },
  {
    key_id: { key_id: 'x' },
    scopes: { scopes: '{admin}' },
    official: { kind: 'qq_official' },
    rotation: { previous_secret_enc: 'x' },
    webhook: { webhook_url: 'http://localhost' },
  },
);
checks(
  'bot_groups',
  { bot_client_id: id, external_group_id: 'group' },
  { limits: { ask_per_minute: 61 } },
);
checks(
  'bot_inbound_events',
  { bot_client_id: id, external_message_id: 'm', event_type: 'test', reply_deadline_at: later },
  { replies: { replies_sent: 6 } },
);
checks(
  'notifications',
  { user_id: id, dedupe_key: 'abc', payload: '{}' },
  { kind: { kind: 'unknown' } },
);
checks(
  'qq_bindings',
  {
    user_id: id,
    bot_client_id: id,
    platform: 'qq_official',
    external_user_hmac: hash,
    external_user_enc: 'x',
    external_user_masked: 'x',
  },
  { kind: { external_id_kind: 'qq_number' } },
);
checks(
  'webhook_deliveries',
  { bot_client_id: id, notification_id: other },
  { done: { status: 'done' } },
);
checks(
  'bot_submission_deliveries',
  { dedupe_key: 'status:sub:1:approve', target_key: 'onebot:group:100001' },
  {
    status: { status: 'unknown' },
    attempts: { attempts: -1 },
    delivered: { status: 'sent' },
  },
);
checks(
  'audit_logs',
  { actor_type: 'user', action: 'test', entity_type: 'user', entity_id: id },
  { actor: { actor_user_id: null } },
);
checks(
  'idempotency_keys',
  { actor_key: 'test', route: '/test', key: '12345678', request_sha256: hash, expires_at: later },
  { key: { key: 'short' }, done: { status: 'completed' } },
);

const author = randomUUID(),
  reviewer = randomUUID(),
  submission = randomUUID(),
  low = randomUUID(),
  entry = randomUUID();
const adjustment = {
  user_id: author,
  reviewer_id: reviewer,
  delta_points: 5,
  kind: 'adjustment',
  note: '审核通过',
  semester_key: '2026-Fall',
};
beforeAll(async () => {
  await db.query(
    "INSERT INTO users(id,handle,display_name) VALUES($1,'student','同学'),($2,'reviewer','审核')",
    [author, reviewer],
  );
  await db.query(
    `INSERT INTO submissions(id,author_user_id,type,title,payload,target_key,page_path,current_revision_no,status,decided_at,decided_by_user_id,awarded_points)
    VALUES($1,$3,'quick_fix','标题','{}','page','/page',1,'approved',now(),$4,5),($2,$3,'quick_fix','标题','{}','page','/page',1,'approved',now(),$4,1)`,
    [submission, low, author, reviewer],
  );
  await db.query(
    "INSERT INTO submission_revisions(submission_id,revision_no,title,payload,payload_version,payload_sha256,created_by_user_id) VALUES($1,1,'标题','{}',1,$2,$3)",
    [submission, hash, author],
  );
  await db.query(
    "INSERT INTO audit_logs(actor_type,actor_user_id,action,entity_type,entity_id) VALUES('user',$1,'test','submission',$2)",
    [reviewer, submission],
  );
  await db.query(
    "INSERT INTO contribution_ledger(id,user_id,reviewer_id,submission_id,kind,reason_code,delta_points,semester_key) VALUES($1,$2,$3,$4,'award','quick_fix',5,'2026-Fall')",
    [entry, author, reviewer, submission],
  );
});
checks(
  'contribution_ledger',
  adjustment,
  {
    semester: { semester_key: 'Fall' },
    points_nonzero: { delta_points: 0 },
    merged: { merged_into_ledger_id: entry },
    reviewer: { reviewer_id: null },
    award: { kind: 'award', submission_id: submission, reason_code: 'quick_fix', git_claim_id: id },
    award_bounds: { kind: 'award', submission_id: low, reason_code: 'quick_fix', delta_points: 1 },
    legacy: { kind: 'legacy_award' },
    reversal: { reverses_ledger_id: entry },
    adjustment: { delta_points: 201 },
    note: { note: '' },
  },
  'ledger',
);

describe('append-only records', () => {
  for (const table of ['audit_logs', 'contribution_ledger', 'submission_revisions']) {
    for (const sql of [
      'DELETE FROM ' + table,
      'UPDATE ' +
        table +
        ' SET ' +
        (table === 'submission_revisions'
          ? 'title=title'
          : table === 'audit_logs'
            ? 'action=action'
            : 'id=id'),
      'TRUNCATE ' + table + ' CASCADE',
    ]) {
      it('blocks ' + sql, async () => {
        await expect(db.query(sql)).rejects.toMatchObject({ code: '23001' });
      });
    }
  }
  it('blocks self-awards across account merges, mismatched awards and double awards', async () => {
    const alias = randomUUID();
    await db.query(
      "INSERT INTO users(id,handle,display_name,status,merged_into_user_id) VALUES($1,'alias','旧账号','merged',$2)",
      [alias, author],
    );
    for (const actor of [author, alias])
      await expect(
        db.query(
          "INSERT INTO contribution_ledger(user_id,reviewer_id,kind,delta_points,semester_key,note) VALUES($1,$2,'adjustment',10,'2026-Fall','调整分值')",
          [author, actor],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    const award =
      "INSERT INTO contribution_ledger(user_id,reviewer_id,submission_id,kind,reason_code,delta_points,semester_key) VALUES($1,$2,$3,'award',$4,$5,'2026-Fall')";
    for (const args of [
      [author, reviewer, submission, 'quick_fix', 6],
      [author, reviewer, submission, 'page_revision', 5],
      [author, reviewer, id, 'quick_fix', 5],
    ]) {
      await expect(db.query(award, args)).rejects.toMatchObject({ code: '23514' });
    }
    await expect(
      db.query(award, [author, reviewer, submission, 'quick_fix', 5]),
    ).rejects.toMatchObject({ code: '23505', constraint: 'ledger_one_award_per_submission_uq' });
  });
  it('rejects an incorrect mirror, a second reversal and a reversal of a reversal', async () => {
    const reverse = `INSERT INTO contribution_ledger(user_id,reviewer_id,submission_id,kind,delta_points,semester_key,reverses_ledger_id,note)
      VALUES($1,$2,$3,'reversal',$4,'2026-Fall',$5,'撤销记录') RETURNING id`;
    await expect(
      db.query(reverse, [author, reviewer, submission, -4, entry]),
    ).rejects.toMatchObject({ code: '23514' });
    const [{ id: reversed }] = await db.query<{ id: string }>(reverse, [
      author,
      reviewer,
      submission,
      -5,
      entry,
    ]);
    await expect(
      db.query(reverse, [author, reviewer, submission, -5, entry]),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      db.query(reverse, [author, reviewer, submission, 5, reversed]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
