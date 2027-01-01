import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { uuidSchema, type SubmissionType } from '@scswiki/shared';
import { z } from 'zod';
import type { Context } from '../context';
import { createDatabase, type Database } from '../db/client';
import { readEnv, type Env } from '../env';
import { isReviewOnlyHandle } from '../http/guards';
import {
  buildApprovedOneBotSegments,
  buildChangesRequestedOneBotSegments,
  buildContributionsUrl,
  buildQqOfficialApprovedPayload,
  buildQqOfficialChangesRequestedPayload,
  buildQqOfficialRejectedPrivatePayload,
  buildRejectedPrivateOneBotSegments,
  buildSubmissionPageUrl,
  formatSubmissionTicketCode,
  resolveQqOfficialGroups,
  resolveUserDeliverableEmail,
  resolveUserQqOfficialBindingsByClient,
  resolveUserQqOfficialC2cTarget,
  type SubmissionModerationNotifyAction,
} from '../jobs/qq-notify';
import {
  buildAuthorSubmissionStatusEmail,
  canSendReviewEmails,
  maskEmailForPreview,
} from '../jobs/review-email';
import { open } from '../lib/crypto-box';
import { createRedis, type RedisStore } from '../lib/redis';
import { isValidQqNumericId } from '../integrations/onebot';

export interface ReplaySubmissionNotifyOptions {
  submissionId: string;
  dryRun?: boolean;
  operator?: string;
  retrySkipped?: boolean;
}

export interface ReplaySubmissionNotifyDeps {
  env?: Env;
  db?: Database;
  redis?: Pick<RedisStore, 'publish' | 'close'>;
  log?: (line: string) => void;
}

export type ReplayChannelPlan = {
  targetKey: string;
  channel:
    | 'qq_official_group'
    | 'qq_official_dm'
    | 'onebot_group'
    | 'onebot_private'
    | 'author_email';
  recipientMasked: string;
  state:
    | 'will_send'
    | 'will_retry_skipped'
    | 'already_sent'
    | 'already_skipped'
    | 'in_flight'
    | 'ineligible';
  reason?: string;
  previewText?: string;
};

export interface ReplaySubmissionNotifyReport {
  mode: 'dry_run' | 'enqueue';
  operator: string;
  submissionId: string;
  ticketCode: string;
  status: 'approved' | 'changes_requested' | 'rejected';
  action: SubmissionModerationNotifyAction;
  revisionNo: number;
  dedupeKey: string;
  targets: ReplayChannelPlan[];
  enqueued: boolean;
  alreadyQueued: boolean;
  outboxJobId: string | null;
  resetSkippedCount: number;
  workerNotified: boolean;
}

const operatorSchema = z.string().trim().min(1).max(80);

function parseCliInput(
  input: readonly string[] | ReplaySubmissionNotifyOptions,
): Required<ReplaySubmissionNotifyOptions> {
  if (Array.isArray(input)) {
    const parsed = parseArgs({
      args: [...input],
      options: {
        'submission-id': { type: 'string' },
        'dry-run': { type: 'boolean' },
        operator: { type: 'string' },
        'retry-skipped': { type: 'boolean' },
      },
      strict: true,
    });
    const rawId = parsed.values['submission-id'];
    if (!rawId) {
      throw new Error('Missing required --submission-id <uuid>');
    }
    return {
      submissionId: uuidSchema.parse(rawId.trim()),
      dryRun: Boolean(parsed.values['dry-run']),
      operator: operatorSchema.parse(parsed.values.operator ?? 'ops-cli'),
      retrySkipped: Boolean(parsed.values['retry-skipped']),
    };
  }

  const opts = input as ReplaySubmissionNotifyOptions;
  return {
    submissionId: uuidSchema.parse(opts.submissionId.trim()),
    dryRun: Boolean(opts.dryRun),
    operator: operatorSchema.parse(opts.operator ?? 'ops-cli'),
    retrySkipped: Boolean(opts.retrySkipped),
  };
}

function statusToNotifyAction(status: string): SubmissionModerationNotifyAction | null {
  if (status === 'approved') return 'approve';
  if (status === 'changes_requested') return 'request_changes';
  if (status === 'rejected') return 'reject';
  return null;
}

function maskQqNumber(qq: string): string {
  if (qq.length <= 5) return `***${qq.slice(-1)}`;
  return `${qq.slice(0, 3)}***${qq.slice(-2)}`;
}

function maskOpenIdMentions(
  text: string,
  rawOpenId: string | null,
  maskedId: string | null,
): string {
  if (!rawOpenId) return text;
  const replacement = maskedId ? `<@${maskedId}>` : '<@***>';
  return text.split(`<@${rawOpenId}>`).join(replacement);
}

async function resolveBoundOneBotQq(
  env: Env,
  db: Database,
  userId: string,
): Promise<string | null> {
  const rows = await db.query<{ id: string; external_user_enc: string }>(
    `SELECT q.id, q.external_user_enc
     FROM qq_bindings q
     JOIN bot_clients c ON c.id = q.bot_client_id
     WHERE q.user_id = $1
       AND q.unbound_at IS NULL
       AND q.external_id_kind = 'qq_number'
       AND c.status = 'active'
     ORDER BY q.bound_at DESC, q.id DESC`,
    [userId],
  );
  for (const row of rows) {
    try {
      const val = open(
        env,
        row.external_user_enc,
        `qq_bindings:${row.id}:external_user_enc`,
      ).trim();
      if (isValidQqNumericId(val)) return val;
    } catch {
      // Skip unreadable row
    }
  }
  return null;
}

export async function replaySubmissionNotify(
  argsOrOptions: readonly string[] | ReplaySubmissionNotifyOptions,
  deps: ReplaySubmissionNotifyDeps = {},
): Promise<ReplaySubmissionNotifyReport> {
  const opts = parseCliInput(argsOrOptions);
  const log = deps.log ?? console.log;
  const env = deps.env ?? readEnv();
  if (!deps.db && !env.databaseUrl) {
    throw new Error('SCS_DATABASE_URL is not configured');
  }

  const ownsDb = !deps.db;
  const ownsRedis = !deps.redis;
  const db = deps.db ?? createDatabase(env.databaseUrl);
  const redis = deps.redis ?? createRedis(env.redisUrl);

  const minimalCtx = {
    env,
    db,
    redis,
  } as unknown as Context;

  try {
    const [row] = await db.query<{
      id: string;
      type: SubmissionType;
      status: string;
      title: string;
      page_path: string | null;
      credit_mode: 'public' | 'anonymous';
      awarded_points: number | null;
      current_revision_no: number;
      author_id: string;
      author_handle: string;
      author_display_name: string;
      author_status: string;
      is_profile_public: boolean;
      qq_group_notify_enabled: boolean;
      revoked_or_hidden: boolean;
    }>(
      `SELECT s.id,
              s.type,
              s.status,
              s.title,
              s.page_path,
              s.credit_mode,
              s.awarded_points,
              s.current_revision_no,
              u.id AS author_id,
              u.handle AS author_handle,
              u.display_name AS author_display_name,
              u.status AS author_status,
              u.is_profile_public,
              u.qq_group_notify_enabled,
              EXISTS (
                SELECT 1 FROM knowledge_patches kp
                WHERE kp.submission_id = s.id AND (kp.status = 'revoked' OR kp.page_source = '')
              ) AS revoked_or_hidden
       FROM submissions s
       JOIN users u ON u.id = scs_effective_user(s.author_user_id)
       WHERE s.id = $1`,
      [opts.submissionId],
    );

    if (!row) {
      throw new Error(`Submission not found: ${opts.submissionId}`);
    }

    const ticketCode = formatSubmissionTicketCode(row.id);
    const action = statusToNotifyAction(row.status);
    if (!action || row.current_revision_no < 1) {
      throw new Error(
        `Submission ${ticketCode} is in status '${row.status}' (rev ${row.current_revision_no}); expected approved, changes_requested, or rejected`,
      );
    }
    if (action === 'approve' && row.revoked_or_hidden) {
      throw new Error(`Submission ${ticketCode} is revoked or taken down and cannot be broadcast`);
    }

    const revisionNo = row.current_revision_no;
    const dedupeKey = `status:${row.id}:${revisionNo}:${action}`;
    const existingRows = await db.query<{
      target_key: string;
      status: string;
      last_error: string | null;
    }>(
      'SELECT target_key, status, last_error FROM bot_submission_deliveries WHERE dedupe_key = $1',
      [dedupeKey],
    );
    const existingByTarget = new Map(existingRows.map((r) => [r.target_key, r]));

    const resolveTargetState = (targetKey: string): Pick<ReplayChannelPlan, 'state' | 'reason'> => {
      const prev = existingByTarget.get(targetKey);
      if (!prev || prev.status === 'failed') {
        return {
          state: 'will_send',
          ...(prev?.last_error ? { reason: `retry_failed:${prev.last_error}` } : {}),
        };
      }
      if (prev.status === 'sent') {
        return { state: 'already_sent', reason: 'idempotent_already_sent' };
      }
      if (prev.status === 'skipped') {
        if (opts.retrySkipped) {
          return {
            state: 'will_retry_skipped',
            reason: prev.last_error ?? 'retry_skipped',
          };
        }
        return {
          state: 'already_skipped',
          reason: prev.last_error ?? 'idempotent_already_skipped',
        };
      }
      return { state: 'in_flight', reason: 'pending_in_flight' };
    };

    const contributionsUrl = buildContributionsUrl(env.siteOrigin);
    const pageUrl = buildSubmissionPageUrl(env.siteOrigin, row.page_path);
    const points = row.awarded_points ?? 0;
    const allowPublicCredit =
      row.credit_mode === 'public' &&
      row.author_status === 'active' &&
      row.is_profile_public &&
      row.qq_group_notify_enabled &&
      !isReviewOnlyHandle(minimalCtx, row.author_handle);

    const targets: ReplayChannelPlan[] = [];

    if (env.botSubmissionNotifyEnabled) {
      const [qqGroups, authorQqByClient, c2cTarget, boundQq] = await Promise.all([
        resolveQqOfficialGroups(minimalCtx, 'submission'),
        resolveUserQqOfficialBindingsByClient(minimalCtx, row.author_id),
        resolveUserQqOfficialC2cTarget(minimalCtx, row.author_id),
        resolveBoundOneBotQq(env, db, row.author_id),
      ]);

      if (action === 'approve') {
        for (const grp of qqGroups) {
          const targetKey = `qq_official:group:${grp.groupId}`;
          const payload = buildQqOfficialApprovedPayload({
            title: row.title,
            type: row.type,
            points,
            pageUrl,
            authorName: allowPublicCredit ? row.author_display_name : null,
          });
          targets.push({
            targetKey,
            channel: 'qq_official_group',
            recipientMasked: grp.groupId,
            ...resolveTargetState(targetKey),
            previewText: payload.plainSafe,
          });
        }
        if (env.onebotHttpUrl) {
          const segs = buildApprovedOneBotSegments({
            title: row.title,
            type: row.type,
            points,
            pageUrl,
            mentionQq: allowPublicCredit ? boundQq : null,
          });
          const preview = segs
            .map((s) => (s.type === 'at' ? `@${maskQqNumber(s.data.qq)}` : s.data.text))
            .join('');
          for (const grpId of env.botSubmissionGroupIds) {
            if (!isValidQqNumericId(grpId)) continue;
            const targetKey = `onebot:group:${grpId}`;
            targets.push({
              targetKey,
              channel: 'onebot_group',
              recipientMasked: grpId,
              ...resolveTargetState(targetKey),
              previewText: preview,
            });
          }
        }
      } else if (action === 'request_changes') {
        for (const grp of qqGroups) {
          const targetKey = `qq_official:group:${grp.groupId}`;
          const binding = authorQqByClient.get(grp.clientId);
          if (!allowPublicCredit) {
            targets.push({
              targetKey,
              channel: 'qq_official_group',
              recipientMasked: grp.groupId,
              state: 'ineligible',
              reason: 'author_anonymous_or_opted_out',
            });
            continue;
          }
          if (!binding?.hasAnyBinding) {
            targets.push({
              targetKey,
              channel: 'qq_official_group',
              recipientMasked: grp.groupId,
              state: 'ineligible',
              reason: 'author_not_bound_to_qq_official',
            });
            continue;
          }
          const payload = buildQqOfficialChangesRequestedPayload({
            title: row.title,
            authorName: row.author_display_name,
            memberOpenId: binding.memberOpenId,
            contributionsUrl,
          });
          targets.push({
            targetKey,
            channel: 'qq_official_group',
            recipientMasked: grp.groupId,
            ...resolveTargetState(targetKey),
            previewText: maskOpenIdMentions(
              payload.plainSafe,
              binding.memberOpenId,
              binding.maskedId,
            ),
          });
        }

        if (env.onebotHttpUrl && boundQq && allowPublicCredit) {
          const segs = buildChangesRequestedOneBotSegments({
            title: row.title,
            contributionsUrl,
            mentionQq: boundQq,
          });
          const preview = segs
            .map((s) => (s.type === 'at' ? `@${maskQqNumber(s.data.qq)}` : s.data.text))
            .join('');
          for (const grpId of env.botSubmissionGroupIds) {
            if (!isValidQqNumericId(grpId)) continue;
            const targetKey = `onebot:group:${grpId}`;
            targets.push({
              targetKey,
              channel: 'onebot_group',
              recipientMasked: grpId,
              ...resolveTargetState(targetKey),
              previewText: preview,
            });
          }
        }
      } else if (action === 'reject') {
        if (c2cTarget && row.author_status === 'active') {
          const targetKey = `qq_official:dm:${row.author_id}`;
          const payload = buildQqOfficialRejectedPrivatePayload({
            title: row.title,
            contributionsUrl,
          });
          targets.push({
            targetKey,
            channel: 'qq_official_dm',
            recipientMasked: c2cTarget.maskedId,
            ...resolveTargetState(targetKey),
            previewText: payload.plainSafe,
          });
        }
        if (env.onebotHttpUrl && boundQq && row.author_status === 'active') {
          const targetKey = `onebot:private:${boundQq}`;
          const segs = buildRejectedPrivateOneBotSegments({
            title: row.title,
            contributionsUrl,
          });
          targets.push({
            targetKey,
            channel: 'onebot_private',
            recipientMasked: maskQqNumber(boundQq),
            ...resolveTargetState(targetKey),
            previewText: segs.map((s) => (s.type === 'text' ? s.data.text : '')).join(''),
          });
        }
      }
    }

    const emailTargetKey = `email:author:${row.author_id}`;
    if (!canSendReviewEmails(env)) {
      targets.push({
        targetKey: emailTargetKey,
        channel: 'author_email',
        recipientMasked: 'unconfigured',
        state: 'ineligible',
        reason: 'email_mailer_not_configured_or_disabled',
      });
    } else if (row.author_status !== 'active') {
      targets.push({
        targetKey: emailTargetKey,
        channel: 'author_email',
        recipientMasked: 'inactive',
        state: 'ineligible',
        reason: 'author_not_active',
      });
    } else {
      const authorEmail = await resolveUserDeliverableEmail(db, row.author_id);
      if (!authorEmail) {
        targets.push({
          targetKey: emailTargetKey,
          channel: 'author_email',
          recipientMasked: 'none',
          state: 'ineligible',
          reason: 'author_has_no_deliverable_real_email',
        });
      } else {
        const previewMail = buildAuthorSubmissionStatusEmail({
          to: authorEmail,
          action,
          ticketCode,
          revisionNo,
          title: row.title,
          type: row.type,
          authorDisplayName: row.author_display_name,
          points,
          pageUrl,
          contributionsUrl,
          noteToAuthor: null, // Never print private review notes to CLI stdout
          siteOrigin: env.siteOrigin,
        });
        targets.push({
          targetKey: emailTargetKey,
          channel: 'author_email',
          recipientMasked: maskEmailForPreview(authorEmail),
          ...resolveTargetState(emailTargetKey),
          previewText: previewMail.subject,
        });
      }
    }

    let enqueued = false;
    let alreadyQueued = false;
    let outboxJobId: string | null = null;
    let resetSkippedCount = 0;
    let workerNotified = false;

    if (!opts.dryRun) {
      await db.tx(async (tx) => {
        const [locked] = await tx.query<{ status: string; current_revision_no: number }>(
          'SELECT status, current_revision_no FROM submissions WHERE id = $1 FOR SHARE',
          [row.id],
        );
        if (!locked || locked.status !== row.status || locked.current_revision_no !== revisionNo) {
          throw new Error(`Submission ${ticketCode} changed state concurrently; aborting replay`);
        }

        if (opts.retrySkipped) {
          const resetRows = await tx.query<{ target_key: string }>(
            `UPDATE bot_submission_deliveries
             SET status = 'failed', updated_at = now()
             WHERE dedupe_key = $1 AND status = 'skipped'
             RETURNING target_key`,
            [dedupeKey],
          );
          resetSkippedCount = resetRows.length;
        }

        const [activeJob] = await tx.query<{ id: string }>(
          `SELECT id
           FROM outbox_jobs
           WHERE topic = 'bot.submission_status'
             AND status IN ('pending', 'processing')
             AND payload->>'submissionId' = $1
             AND payload->>'revisionNo' = $2
             AND payload->>'action' = $3
           ORDER BY created_at DESC
           LIMIT 1`,
          [row.id, String(revisionNo), action],
        );

        if (activeJob) {
          alreadyQueued = true;
          outboxJobId = activeJob.id;
        } else {
          const replayDedupeKey = `bot.submission_status:${row.id}:${revisionNo}:${action}:replay:${randomUUID()}`;
          const [inserted] = await tx.query<{ id: string }>(
            `INSERT INTO outbox_jobs(topic, dedupe_key, payload)
             VALUES ('bot.submission_status', $1, $2::jsonb)
             RETURNING id`,
            [
              replayDedupeKey,
              JSON.stringify({
                submissionId: row.id,
                revisionNo: String(revisionNo),
                action,
              }),
            ],
          );
          enqueued = true;
          outboxJobId = inserted.id;
        }

        await tx.query(
          `INSERT INTO audit_logs(actor_type, actor_label, action, entity_type, entity_id, after)
           VALUES ('cli', $1, 'submission.notify_replay', 'submission', $2, $3::jsonb)`,
          [
            opts.operator,
            row.id,
            JSON.stringify({
              ticketCode,
              status: row.status,
              action,
              revisionNo,
              outboxJobId,
              enqueued,
              alreadyQueued,
              retrySkipped: opts.retrySkipped,
              resetSkippedCount,
            }),
          ],
        );
      });

      try {
        await redis.publish('scs:worker', '{"type":"wake"}');
        workerNotified = true;
      } catch {
        workerNotified = false;
      }
    }

    const report: ReplaySubmissionNotifyReport = {
      mode: opts.dryRun ? 'dry_run' : 'enqueue',
      operator: opts.operator,
      submissionId: row.id,
      ticketCode,
      status: row.status as 'approved' | 'changes_requested' | 'rejected',
      action,
      revisionNo,
      dedupeKey,
      targets,
      enqueued,
      alreadyQueued,
      outboxJobId,
      resetSkippedCount,
      workerNotified,
    };

    log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    if (ownsRedis) redis.close();
    if (ownsDb) await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  replaySubmissionNotify(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : 'Replay submission notify failed');
    process.exitCode = 1;
  });
}
