import type { PayloadOf, SubmissionPayload } from '@scswiki/shared';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { toOverlayRuntimeChunks, type IndexedChunk } from '../rag';
import { buildCatalog, replaceCatalog, type CatalogPatch } from '../content/catalog';
import { contains } from '../content/page-source';
import { audit, job } from '../content/actions';
import { courseMaterial } from '../git-sync/mutations/course-material';
import type { CommunityMaterialsFile } from '../../../docs/.vitepress/community-materials';
import type { KnowledgeOverlay, ActivePatch } from './overlay';
import { materialChunks, type Chunks } from './patch-chunker';

type Stored = Omit<ActivePatch, 'chunks'> &
  CatalogPatch & {
    status: string;
    syncedCommit: string | null;
    version: number;
    chunks: { chunk: IndexedChunk; embedding: number[] | null; model: string | null }[];
  };
export async function storeChunks(tx: Sql, id: string, version: number, chunks: Chunks) {
  await tx.query('DELETE FROM knowledge_patch_chunks WHERE patch_id=$1', [id]);
  if (!chunks.length) return;
  const data = chunks.map((c, ordinal) => ({ ...c, id: 'patch:' + id + ':' + ordinal }));
  await tx.query(
    `INSERT INTO knowledge_patch_chunks(patch_id,ordinal,chunk)
    SELECT $1,ordinality-1,value FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY`,
    [id, JSON.stringify(data)],
  );
  await job(tx, 'knowledge.embed', { patchId: id }, ':' + version);
}
// Approval describes a material without links. Once its last file is public, add the real addresses.
export async function linkPublicFiles(tx: Sql, submissionId: string) {
  const [patch] = await tx.query<{
    id: string;
    payload: PayloadOf<'course_material'>;
    decided_at: Date;
  }>(
    `SELECT p.id,s.payload,s.decided_at FROM knowledge_patches p JOIN submissions s ON s.id=p.submission_id
    WHERE s.id=$1 AND s.type='course_material' AND p.status='active' FOR UPDATE OF p`,
    [submissionId],
  );
  const files = await tx.query<{
    id: string;
    status: string;
    publicKey: string;
    sha256: string;
    sizeBytes: string;
    ext: string;
  }>(
    `SELECT a.id,a.status,a.public_key "publicKey",a.sha256,a.size_bytes "sizeBytes",a.extension ext
    FROM attachments a JOIN submission_attachments sa ON sa.attachment_id=a.id WHERE sa.submission_id=$1`,
    [submissionId],
  );
  if (!patch || files.some((f) => f.status !== 'public')) return;
  const attachments = files.map((f) => ({ ...f, sizeBytes: Number(f.sizeBytes) }));
  const [file] = await courseMaterial(
    {
      id: submissionId,
      payload: patch.payload,
      attachments,
      approvedAt: new Date(patch.decided_at),
    },
    patch.payload,
    { read: async () => null, list: async () => [] },
  );
  const [entry] = (JSON.parse(file.content) as CommunityMaterialsFile).entries;
  const [{ version }] = await tx.query<{ version: number }>(
    'UPDATE knowledge_patches SET version=version+1,updated_at=now() WHERE id=$1 RETURNING version',
    [patch.id],
  );
  await storeChunks(tx, patch.id, version, materialChunks(entry, true));
}
export async function supersede(tx: Sql, path: string) {
  const rows = await tx.query<{ id: string }>(
    `UPDATE knowledge_patches SET status='superseded',retired_at=now(),version=version+1,updated_at=now()
    WHERE target_url=$1 AND status='active' AND op='replace_page' RETURNING id`,
    [path],
  );
  for (const row of rows) await audit(tx, null, 'knowledge.superseded', 'knowledge_patch', row.id);
}

const state = new WeakMap<KnowledgeOverlay, { key: string; tail: Promise<void> }>();
async function load(ctx: Context, cache: { key: string }) {
  const commit = ctx.assistant.indexInfo()?.gitCommit;
  const signature = await ctx.db.query(
    `SELECT id,version,status FROM knowledge_patches WHERE status IN ('active','retired','revoked') ORDER BY id`,
  );
  const key = JSON.stringify([
    signature,
    commit,
    ctx.env.assistantEmbeddingModel,
    ctx.env.assistantEmbeddingDimensions,
  ]);
  if (cache.key === key) return;
  const rows = await ctx.db
    .query<Stored>(`SELECT p.id,p.version,p.target_url "targetUrl",p.op,p.created_at "createdAt",p.status,p.synced_commit "syncedCommit",
    p.page_source "pageSource",s.id "submissionId",s.payload,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'size',a.size_bytes,'sha256',a.sha256,'extension',a.extension) ORDER BY sa.position) FROM attachments a JOIN submission_attachments sa ON sa.attachment_id=a.id WHERE sa.submission_id=s.id),'[]') files,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('chunk',chunk,'embedding',embedding,'model',embedding_model) ORDER BY ordinal) FROM knowledge_patch_chunks WHERE patch_id=p.id),'[]') chunks
    FROM knowledge_patches p JOIN submissions s ON p.submission_id=s.id WHERE p.status IN ('active','retired','revoked') ORDER BY p.created_at,p.id`);
  const revoked = new Set(rows.filter((r) => r.status === 'revoked').map((r) => r.submissionId));
  const current = rows.filter((r) => r.status === 'active');
  const replaced = new Set(current.filter((p) => p.op === 'replace_page').map((p) => p.targetUrl));
  for (const r of rows.reverse()) {
    if (
      r.status !== 'retired' ||
      !r.syncedCommit ||
      (r.op === 'replace_page' && replaced.has(r.targetUrl))
    )
      continue;
    if (
      commit &&
      (r.syncedCommit === commit ||
        (ctx.env.contentRepoDir &&
          (await contains(ctx.env.contentRepoDir, r.syncedCommit, commit))))
    )
      continue;
    current.push(r);
    if (r.op === 'replace_page') replaced.add(r.targetUrl);
  }
  const patches: ActivePatch[] = current.map((row) => ({
    id: row.id,
    op: row.op,
    createdAt: row.createdAt,
    targetUrl: row.targetUrl,
    chunks: toOverlayRuntimeChunks(
      row.chunks.map(({ chunk, embedding, model }) => ({
        ...chunk,
        embedding:
          model === ctx.env.assistantEmbeddingModel &&
          embedding?.length === ctx.env.assistantEmbeddingDimensions
            ? embedding
            : [],
      })),
    ),
  }));
  const catalog = buildCatalog(ctx, current, revoked);
  ctx.overlay.applyPatches(patches);
  replaceCatalog(ctx, catalog);
  cache.key = key;
}
export function refreshPatches(ctx: Context) {
  const cache = state.get(ctx.overlay) ?? { key: '', tail: Promise.resolve() };
  state.set(ctx.overlay, cache);
  cache.tail = cache.tail.catch(() => {}).then(() => load(ctx, cache));
  return cache.tail;
}
export async function changed(ctx: Context) {
  await Promise.allSettled([
    refreshPatches(ctx),
    ctx.redis.publish('scs:events', '{"type":"patch"}'),
    ctx.redis.publish('scs:worker', '{"type":"wake"}'),
  ]);
}
export async function startPatches(ctx: Context) {
  const reload = () =>
    refreshPatches(ctx).catch(() => {
      /* keep last snapshot and retry at next poll */
    });
  const stop = ctx.redis.subscribe('scs:events', () => void reload());
  const timer = setInterval(() => void reload(), 5000);
  timer.unref();
  await reload();
  return () => {
    clearInterval(timer);
    stop();
  };
}
