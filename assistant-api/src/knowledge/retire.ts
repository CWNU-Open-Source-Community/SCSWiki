import type { Context } from '../context';
import { audit } from '../content/actions';
import { contains } from '../content/page-source';
import { changed } from './patch-store';
import { pageLock, prepareRebuild } from './rebuild';

type ActiveSyncedRow = {
  id: string;
  op: 'add' | 'replace_page';
  targetUrl: string;
  pageSource: string | null;
  syncedCommit: string;
  pagePath: string | null;
};

export async function retirePatches(ctx: Context, head: string): Promise<void> {
  const rows = await ctx.db.query<ActiveSyncedRow>(
    `SELECT p.id,
            p.op,
            p.target_url AS "targetUrl",
            p.page_source AS "pageSource",
            p.synced_commit AS "syncedCommit",
            s.page_path AS "pagePath"
     FROM knowledge_patches p
     JOIN submissions s ON s.id = p.submission_id
     WHERE p.status = 'active' AND p.synced_commit IS NOT NULL
     ORDER BY p.created_at ASC, p.id ASC`,
  );

  let retiredCount = 0;
  const root = ctx.env.contentRepoDir;

  for (const row of rows) {
    const isContained =
      row.syncedCommit === head || Boolean(root && (await contains(root, row.syncedCommit, head)));
    if (!isContained) continue;

    const wasHiding = row.op === 'replace_page' && row.pageSource === '';
    const rebuild =
      wasHiding && row.pagePath
        ? await prepareRebuild(ctx, row.pagePath, { ignoreHidden: true })
        : null;

    const changedInTx = await ctx.db.tx(async (tx) => {
      if (row.op === 'replace_page' && row.pagePath) {
        await pageLock(tx, row.pagePath);
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE knowledge_patches
         SET status='retired',retired_at=now(),version=version+1,updated_at=now()
         WHERE id=$1 AND status='active' AND synced_commit=$2
         RETURNING id`,
        [row.id, row.syncedCommit],
      );
      if (!updated.length) return false;
      await audit(tx, null, 'knowledge.retired', 'knowledge_patch', row.id, { head });
      if (rebuild) await rebuild(tx);
      return true;
    });

    if (changedInTx) retiredCount += 1;
  }

  if (retiredCount > 0) {
    await changed(ctx);
  }
}
