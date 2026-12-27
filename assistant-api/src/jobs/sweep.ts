import type { Context } from '../context';

export async function sweep(ctx: Context) {
  await ctx.db.tx(async (tx) => {
    await tx.query(
      "UPDATE email_otps SET status='expired' WHERE status='pending' AND expires_at<=now()",
    );
    await tx.query("DELETE FROM email_otps WHERE created_at<now()-interval '24 hours'");
    await tx.query('DELETE FROM qq_bind_codes WHERE expires_at<=now()');
    await tx.query("DELETE FROM qq_bindings WHERE unbound_at<now()-interval '30 days'");
    await tx.query("DELETE FROM bot_inbound_events WHERE received_at<now()-interval '7 days'");
    await tx.query(
      "UPDATE bot_inbound_events SET payload=NULL,status='dead',last_error='expired' WHERE payload IS NOT NULL AND reply_deadline_at<now()",
    );
    await tx.query(
      "DELETE FROM sessions WHERE created_at<now()-interval '90 days' AND (expires_at<now() OR revoked_at IS NOT NULL)",
    );
    await tx.query("DELETE FROM device_auth_requests WHERE expires_at<now()-interval '1 day'");
    await tx.query(
      "DELETE FROM personal_access_tokens WHERE coalesce(revoked_at,expires_at)<now()-interval '30 days'",
    );
    for (const table of ['oauth_states', 'identity_tickets', 'idempotency_keys'])
      await tx.query(`DELETE FROM ${table} WHERE expires_at<now()`);
    const expired = await tx.query<{
      id: string;
    }>(`UPDATE attachments SET status='expired',updated_at=now()
   WHERE status='pending_upload' AND upload_expires_at<now()-interval '1 hour' RETURNING id`);
    for (const { id } of expired) {
      await tx.query('DELETE FROM submission_attachments WHERE attachment_id=$1', [id]);
      await tx.query(
        `INSERT INTO outbox_jobs(topic,dedupe_key,payload) VALUES('attachment.delete_object',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        ['expired:' + id, JSON.stringify({ attachmentId: id })],
      );
      await tx.query(
        `INSERT INTO audit_logs(actor_type,actor_label,action,entity_type,entity_id) VALUES('system',$1,'attachment.expired','attachment',$2)`,
        [ctx.env.workerId, id],
      );
    }
    if (ctx.env.contentRepoDir && ctx.env.legacyCutoffAt)
      await tx.query(`INSERT INTO outbox_jobs(topic,dedupe_key,payload)
  VALUES('git_authors.refresh','git_authors.refresh:'||current_date,'{}') ON CONFLICT DO NOTHING`);
    await tx.query(
      `INSERT INTO outbox_jobs(topic,dedupe_key,payload)
   SELECT 'knowledge.embed','embed:'||p.id||':'||p.version||':'||$1||':'||$2::text,jsonb_build_object('patchId',p.id)
   FROM knowledge_patches p WHERE p.status='active' AND EXISTS (SELECT 1 FROM knowledge_patch_chunks c WHERE c.patch_id=p.id
   AND (c.embedding IS NULL OR c.embedding_model<>$1 OR cardinality(c.embedding)<>$2::int))
   AND NOT EXISTS(SELECT 1 FROM outbox_jobs j WHERE j.topic='knowledge.embed' AND j.payload->>'patchId'=p.id::text AND j.status NOT IN ('done','dead'))
   ON CONFLICT DO NOTHING`,
      [ctx.env.assistantEmbeddingModel, ctx.env.assistantEmbeddingDimensions],
    );
  });
}
