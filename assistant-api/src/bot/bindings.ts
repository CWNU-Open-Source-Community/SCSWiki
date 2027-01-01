import { randomUUID } from 'node:crypto';
import { bindCodeSchema, semesterKey } from '@scswiki/shared';
import type { Sql } from '../db/client';
import type { Context } from '../context';
import { fail } from '../http/errors';
import { limit } from '../http/guards';
import { seal } from '../lib/crypto-box';
import { hmac } from '../lib/hmac';
import type { Call } from './dispatcher';
import { linkLine, type Result } from './format';

function masked(id: string, number: boolean) {
  if (id.length <= 5) return '***' + id.slice(-1);
  return number
    ? id.slice(0, 3) + '***' + id.slice(-2)
    : id.slice(0, Math.min(4, Math.floor(id.length / 3))) +
        '…' +
        id.slice(-Math.min(4, Math.floor(id.length / 3)));
}

async function invalidCode(ctx: Context, c: Call): Promise<never> {
  await limit(ctx, 'bot.bind.fail.client', c.client.id, 100, 600);
  await limit(ctx, 'bot.bind.fail.user', c.client.id + ':' + c.user, 5, 600);
  fail('bind_code_invalid', '绑定码无效或已过期，请在站点重新获取。');
}

export async function changeBinding(
  ctx: Context,
  tx: Sql,
  c: Call,
  code: string | null,
): Promise<Result> {
  const { client, caller, user } = c;
  const audit = async (id: string, action: string) =>
    tx.query(
      `INSERT INTO audit_logs(actor_type,actor_bot_client_id,action,entity_type,entity_id,request_id)
 VALUES('bot',$1,$2,'qq_binding',$3,$4)`,
      [client.id, action, id, c.requestId],
    );
  if (code === null) {
    const [old] = await tx.query<{ id: string }>(
      `UPDATE qq_bindings SET unbound_at=now()
   WHERE bot_client_id=$1 AND external_user_hmac=$2 AND unbound_at IS NULL RETURNING id`,
      [client.id, user],
    );
    if (!old) {
      return {
        text: '🔓 账号解绑提示\n• 当前没有绑定的账号。如需关联，请登录站点进入「账号 › QQ 绑定」获取 6 位码后发送：/bind 6位码',
      };
    }
    await audit(old.id, 'qq.unbind');
    return {
      text: c.safe
        ? '🔓 已解除绑定\n• 需要时可在站点「账号 › QQ 绑定」重新获取绑定码。'
        : '🔓 已解除绑定\n• 需要时可在站点重新获取绑定码：' + ctx.env.siteOrigin + '/account/',
    };
  }
  if (!bindCodeSchema.safeParse(code).success) return invalidCode(ctx, c);
  if (client.kind === 'qq_official' && caller.externalUserKind === 'qq_number')
    fail('validation_failed');
  const [live] = await tx.query<{ id: string; user_id: string; display_name: string }>(
    `SELECT b.id,b.user_id,u.display_name
 FROM qq_bind_codes b JOIN users u ON u.id=b.user_id WHERE b.code_hmac=$1 AND b.consumed_at IS NULL AND b.expires_at>now() AND u.status='active' FOR UPDATE OF u,b`,
    [hmac(ctx.env.otpPepper, 'bind:' + code)],
  );
  if (!live) return invalidCode(ctx, c);
  const [existing] = await tx.query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM qq_bindings
     WHERE bot_client_id=$1 AND external_user_hmac=$2 AND unbound_at IS NULL
     FOR UPDATE`,
    [client.id, user],
  );
  if (existing) {
    if (existing.user_id !== live.user_id) {
      fail('external_already_bound', '这个 QQ 已绑定其他账号，请先发送 /unbind。');
    }
    await tx.query(
      'UPDATE qq_bind_codes SET consumed_at=now(),consumed_binding_id=$2 WHERE id=$1 AND consumed_at IS NULL',
      [live.id, existing.id],
    );
    return {
      text: [
        '✅ 账号绑定成功',
        `• 已关联到「${live.display_name}」`,
        ...(caller.externalUserKind === 'user_openid'
          ? ['• 当前 QQ 单聊私信通知通道已处于开启状态']
          : caller.externalUserKind === 'member_openid'
            ? ['• 当前群聊身份已关联；如需开通 QQ 私聊通知，请私聊机器人再发送一次绑定码']
            : []),
        '• 发送 /me 查看贡献与名片，发送 /unbind 可随时解除绑定。',
      ].join('\n'),
      items: [{ displayName: live.display_name }],
    };
  }
  const [{ count }] = await tx.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM qq_bindings WHERE user_id=$1 AND unbound_at IS NULL',
    [live.user_id],
  );
  if (count >= 10) fail('binding_limit', '绑定账号数量已达上限。');
  const id = randomUUID();
  const inserted = await tx.query(
    `INSERT INTO qq_bindings(id,user_id,bot_client_id,platform,external_id_kind,external_user_hmac,external_user_enc,external_user_masked)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [
      id,
      live.user_id,
      client.id,
      client.kind,
      caller.externalUserKind,
      user,
      seal(ctx.env, caller.externalUserId, `qq_bindings:${id}:external_user_enc`),
      masked(caller.externalUserId, caller.externalUserKind === 'qq_number'),
    ],
  );
  if (!inserted.length)
    fail('external_already_bound', '这个 QQ 已绑定其他账号，请先发送 /unbind。');
  await tx.query(
    'UPDATE qq_bind_codes SET consumed_at=now(),consumed_binding_id=$2 WHERE id=$1 AND consumed_at IS NULL',
    [live.id, id],
  );
  await audit(id, 'qq.bind');
  return {
    text: [
      '✅ 账号绑定成功',
      `• 已关联到「${live.display_name}」`,
      ...(caller.externalUserKind === 'user_openid'
        ? ['• 已开通 QQ 单聊私信通知通道（待审提醒 / 审核状态通知）']
        : caller.externalUserKind === 'member_openid'
          ? ['• 已关联群聊身份；如需开通 QQ 私聊通知，请私聊机器人再绑定一次']
          : []),
      '• 发送 /me 查看贡献与名片，发送 /unbind 可随时解除绑定。',
    ].join('\n'),
    items: [{ displayName: live.display_name }],
  };
}

export async function profile(ctx: Context, c: Call): Promise<Result> {
  const semester = semesterKey(new Date());
  const [row] = await ctx.db.query<{
    displayName: string;
    totalPoints: number;
    semesterPoints: number;
    semesterRank: number | null;
    pendingSubmissions: number;
  }>(
    `
 WITH board AS (SELECT user_id,sum(points)::int AS points,rank() OVER(ORDER BY sum(points) DESC)::int AS r
 FROM contribution_entries_effective JOIN users u ON u.id=user_id
 WHERE semester_key=$3 AND u.status='active' AND u.is_on_leaderboard AND u.handle<>ALL($4::text[])
 GROUP BY user_id HAVING sum(points)>0)
 SELECT u.display_name AS "displayName", coalesce(sum(e.points),0)::int AS "totalPoints",
 coalesce(sum(e.points) FILTER (WHERE e.semester_key=$3),0)::int AS "semesterPoints", b.r AS "semesterRank",
 (SELECT count(*)::int FROM submissions WHERE author_user_id=u.id AND status IN ('submitted','in_review')) AS "pendingSubmissions"
 FROM qq_bindings q JOIN users u ON u.id=q.user_id LEFT JOIN board b ON b.user_id=u.id
 LEFT JOIN contribution_entries_effective e ON e.user_id=q.user_id
 WHERE q.bot_client_id=$1 AND q.external_user_hmac=$2 AND q.unbound_at IS NULL AND u.status='active' GROUP BY u.id,b.r`,
    [c.client.id, c.user, semester, [...ctx.env.reviewOnlyHandles]],
  );
  if (!row)
    return {
      text: [
        '👤 我的共建名片',
        '还没有绑定 SCSWiki 账号。',
        '• 登录站点后在「账号 › QQ 绑定」获取 6 位绑定码',
        '• 在此处发送：/bind 6位码',
      ].join('\n'),
    };
  // A group response cannot include the private pending count or account location.
  if (c.caller.externalGroupId) {
    return {
      text: [
        `👤 我的共建名片 · ${row.displayName}`,
        `• 本学期贡献：${row.semesterPoints} 分`,
        `• 累计总贡献：${row.totalPoints} 分`,
      ].join('\n'),
    };
  }
  const url = ctx.env.siteOrigin + '/account/',
    breadcrumb = 'SCSWiki → 账号 → 我的贡献';
  return {
    text: [
      `👤 我的共建名片 · ${row.displayName}`,
      `• 本学期贡献：${row.semesterPoints} 分${row.semesterRank ? `（第 ${row.semesterRank} 名）` : ''}`,
      `• 累计总贡献：${row.totalPoints} 分`,
      `• 待审投稿：${row.pendingSubmissions} 篇`,
    ].join('\n'),
    items: [{ ...row, semester, ...(c.safe ? { breadcrumb } : { url }) }],
    link: linkLine({ url, breadcrumb, searchCode: '' }, c.safe),
  };
}

export async function notices(db: Sql, c: Call) {
  if (c.caller.externalGroupId) return [];
  const claimed = await db.query<{ payload: { title: string; points: number } }>(
    `UPDATE notifications SET bot_delivered_at=now(),bot_client_id=$1
 WHERE id IN(SELECT n.id FROM notifications n JOIN qq_bindings q ON q.user_id=n.user_id AND q.bot_client_id=$1 AND q.external_user_hmac=$2 AND q.unbound_at IS NULL
 WHERE n.bot_delivered_at IS NULL AND n.kind='submission.approved' ORDER BY n.created_at LIMIT 3 FOR UPDATE OF n SKIP LOCKED) RETURNING payload`,
    [c.client.id, c.user],
  );
  return claimed.map(
    ({ payload: p }) => `🎉 恭喜！你投稿的《${p.title}》已通过审核，+${p.points} 分。`,
  );
}
