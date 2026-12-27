import type { Context } from '../context';
export async function embed(ctx: Context, patchId: string) {
  const { assistantEmbeddingDimensions: dim, assistantEmbeddingModel: model } = ctx.env;
  const rows = await ctx.db.query<{ ordinal: number; chunk: { text: string } }>(
    `SELECT c.ordinal,c.chunk FROM knowledge_patch_chunks c
 JOIN knowledge_patches p ON p.id=c.patch_id AND p.status='active'
 WHERE c.patch_id=$1 AND (c.embedding IS NULL OR c.embedding_model<>$2 OR cardinality(c.embedding)<>$3) ORDER BY c.ordinal`,
    [patchId, model, dim],
  );
  for (const row of rows) {
    const vector = await ctx.assistant.embed(row.chunk.text);
    if (vector.length !== dim || vector.some((v) => !Number.isFinite(v)))
      throw new Error('Invalid embedding');
    await ctx.db.tx(async (tx) => {
      const active = await tx.query(
        "SELECT id FROM knowledge_patches WHERE id=$1 AND status='active' FOR UPDATE",
        [patchId],
      );
      if (!active.length) return;
      const changed = await tx.query(
        `UPDATE knowledge_patch_chunks SET embedding=$3::real[],embedding_model=$4,embedded_at=now()
    WHERE patch_id=$1 AND ordinal=$2 AND chunk=$5::jsonb AND (embedding IS NULL OR embedding_model<>$4 OR cardinality(embedding)<>$6) RETURNING ordinal`,
        [patchId, row.ordinal, vector, model, JSON.stringify(row.chunk), dim],
      );
      if (changed.length)
        await tx.query(
          'UPDATE knowledge_patches SET version=version+1,updated_at=now() WHERE id=$1',
          [patchId],
        );
    });
  }
  if (rows.length) await ctx.redis.publish('scs:events', JSON.stringify({ type: 'patch' }));
}
