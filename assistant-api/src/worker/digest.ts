import { quickCodeOf } from '@scswiki/shared';
import { deliverBroadcast, finishBroadcast, queueGroups } from '../bot/broadcast';
import { digestCard, type DigestEntry } from '../bot/proactive-card';
import { audit } from '../content/actions';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import type { DigestDocs } from '../db/schema/broadcasts';
import { contentHead, digestHistory, directDocs } from './digest-git';

const shanghai = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

export function digestWindow(now: Date) {
  const parts = Object.fromEntries(shanghai.formatToParts(now).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, inWindow: parts.hour === '09', pastStart: Number(parts.hour) >= 9 };
}

type State = { last_git_commit: string; last_checked_date: string | null };

// IDs are a durable extension of watermark_at. A timestamp-only cursor misses
// transactions committed late and repeats rows when unrelated fields change.
async function snapshotSubmissions(tx: Sql, key: string | null) {
  await tx.query(
    `INSERT INTO bot_digest_submissions(submission_id,broadcast_key)
    SELECT s.id,$1 FROM submissions s
    WHERE s.status='approved' AND s.git_sync_status='synced'
      AND NOT EXISTS (SELECT 1 FROM bot_digest_submissions d WHERE d.submission_id=s.id)
    ON CONFLICT DO NOTHING`,
    [key],
  );
}

async function digestEntries(ctx: Context, key: string): Promise<DigestEntry[]> {
  const rows = await ctx.db.query<{
    type: string;
    title: string;
    course: string | null;
    file: string | null;
    page: string;
    author: string | null;
  }>(
    `SELECT s.type,s.title,s.payload->>'courseKey' AS course,s.payload#>>'{files,0,title}' AS file,
    s.page_path AS page, CASE WHEN s.credit_mode='public' AND u.status='active' AND u.is_profile_public
      AND NOT (u.handle=ANY($2::text[])) AND position('@' in u.display_name)=0
      THEN coalesce(nullif(u.display_name,''),u.handle) END AS author
    FROM bot_digest_submissions d JOIN submissions s ON d.submission_id=s.id
    JOIN users u ON u.id=s.author_user_id
    WHERE d.broadcast_key=$1 AND s.status='approved' AND s.git_sync_status='synced'
      AND NOT EXISTS(SELECT 1 FROM knowledge_patches p WHERE p.submission_id=s.id
        AND (p.status='revoked' OR p.page_source=''))
    ORDER BY s.updated_at DESC,s.id`,
    [key, [...ctx.env.reviewOnlyHandles]],
  );
  return rows.map((row) => {
    const { author, title } = row;
    if (row.type === 'course_material') {
      const course = quickCodeOf('/materials/' + row.course)?.title ?? row.course ?? '课程资料';
      return { category: '新增资料', title: `${course} · ${row.file || title}`, author };
    }
    // New event entries are published with status needs-review by the Git mutator.
    if (row.type === 'event_entry')
      return { category: '新增赛事', title: title + '（待核验）', author };
    // A quick fix's stored title can include the private comment to reviewers.
    const guide = row.type === 'quick_fix' ? (quickCodeOf(row.page)?.title ?? '页面纠错') : title;
    return { category: '指南更新', title: guide, author };
  });
}

async function completeDigest(tx: Sql, key: string, override?: 'skipped_no_updates' | 'expired') {
  if (override)
    await tx.query(
      `UPDATE bot_broadcast_deliveries SET status='skipped'
    WHERE broadcast_key=$1 AND status='pending'`,
      [key],
    );
  const result = await finishBroadcast(tx, key, override);
  await audit(tx, null, 'bot_digest.completed', 'bot_broadcast', key, result);
}

async function sendDigest(ctx: Context, key: string, docs: DigestDocs, canSend: () => boolean) {
  const entries = await digestEntries(ctx, key);
  if (!entries.length && !docs.count && !docs.appRelease) {
    await ctx.db.tx((tx) => completeDigest(tx, key, 'skipped_no_updates'));
    return;
  }
  const groups = await ctx.db.query<{ id: string }>(
    `SELECT group_id AS id FROM bot_broadcast_deliveries
    WHERE broadcast_key=$1 AND status='pending' ORDER BY group_id`,
    [key],
  );
  if (groups.length) {
    const { sent, failed } = await deliverBroadcast(
      ctx,
      key,
      groups.map((g) => g.id),
      digestCard(entries, docs),
      canSend,
    );
    if (sent + failed < groups.length && !canSend()) {
      await ctx.db.tx((tx) => completeDigest(tx, key, 'expired'));
      return;
    }
  }
  await ctx.db.tx((tx) => completeDigest(tx, key));
}

export async function runDailyDigest(ctx: Context, clock: () => Date = () => new Date()) {
  const root = ctx.env.contentRepoDir ?? process.cwd();
  const { date, inWindow, pastStart } = digestWindow(clock());
  const canSend = () => {
    const current = digestWindow(clock());
    return current.date === date && current.inWindow;
  };
  const key = 'digest:' + date;
  await ctx.db.withLock('scs:qq-digest', async () => {
    const [state] = await ctx.db.query<State>(`SELECT last_git_commit,last_checked_date::text
      FROM bot_digest_state WHERE name='qq'`);
    if (!state) {
      const head = await contentHead(root);
      await ctx.db.tx(async (tx) => {
        const inserted = await tx.query(
          `INSERT INTO bot_digest_state(name,watermark_at,last_git_commit,last_checked_date)
          VALUES ('qq',now(),$1,$2) ON CONFLICT DO NOTHING RETURNING name`,
          [head, pastStart ? date : null],
        );
        if (inserted.length) await snapshotSubmissions(tx, null);
      });
      return;
    }

    // Only this lock holder can own a live digest send. After a crash the pending
    // groups can resume within the same window. Never replay an ambiguous POST.
    const [unfinished] = await ctx.db.query<{
      key: string;
      docs: DigestDocs;
    }>(`SELECT key,docs FROM bot_broadcasts
      WHERE key LIKE 'digest:%' AND status='pending' ORDER BY key LIMIT 1`);
    if (unfinished) {
      const resume = unfinished.key === key && inWindow;
      await ctx.db.tx(async (tx) => {
        await tx.query(
          `UPDATE bot_broadcast_deliveries SET status='unknown'
          WHERE broadcast_key=$1 AND status='sending'`,
          [unfinished.key],
        );
        if (!resume) await completeDigest(tx, unfinished.key, 'expired');
      });
      if (resume) return sendDigest(ctx, key, unfinished.docs, canSend);
    }
    if (!inWindow || (state.last_checked_date && state.last_checked_date >= date)) return;
    const head = await contentHead(root);
    const { commits, appRelease } = await digestHistory(root, state.last_git_commit, head);
    // If fetching ran past the window, leave the cursor for tomorrow.
    if (!canSend()) return;
    // Commit the daily claim, both cursors and the outbox together. Git and QQ I/O
    // stay outside transactions. A thrown error before commit leaves the slot open.
    const docs = await ctx.db.tx(async (tx) => {
      const changes: DigestDocs = { ...(await directDocs(tx, commits)), appRelease };
      const inserted = await tx.query(
        `INSERT INTO bot_broadcasts(key,docs) VALUES ($1,$2)
        ON CONFLICT DO NOTHING RETURNING key`,
        [key, JSON.stringify(changes)],
      );
      if (!inserted.length) return;
      await snapshotSubmissions(tx, key);
      await queueGroups(tx, key);
      await tx.query(
        `UPDATE bot_digest_state SET watermark_at=now(),last_git_commit=$1,last_checked_date=$2
        WHERE name='qq'`,
        [head, date],
      );
      return changes;
    });
    if (docs) await sendDigest(ctx, key, docs, canSend);
  });
}
