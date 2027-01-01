import {
  botCommandRequestSchema,
  botCommandResponseSchema,
  semesterKey,
  type BotCommand,
  type BotScope,
} from '@scswiki/shared';
import type { z } from 'zod';
import type { Context } from '../context';
import { DatabaseUnavailable, type Sql } from '../db/client';
import { fail, ApiError } from '../http/errors';
import { limit } from '../http/guards';
import { sha256, hmac } from '../lib/hmac';
import { catalog } from '../content/catalog';
import { leaderboard } from '../modules/profiles/service';
import { ask, BOT_ASK_BUDGET_MS } from './ask';
import {
  cleanQqPlainText,
  format,
  helpText,
  location,
  linkLine,
  serialize,
  type Result,
  type Reply,
} from './format';
import { changeBinding, profile, notices } from './bindings';
import type { Client } from './auth';

type Caller = Omit<z.infer<typeof botCommandRequestSchema>, 'text' | 'messageId'> & {
  messageId?: string;
};
export type Input = { command: BotCommand; arg?: string; limit?: number; all?: boolean };
export type Call = {
  caller: Caller;
  user: string;
  safe: boolean;
  client: Client;
  requestId: string;
};
type Group = { status: string; ask_per_minute: number; ask_per_day: number };
const groups = new WeakMap<Context, Map<string, Group>>();

export function parseCommand(text: string): Input {
  const original = text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const [word, arg = ''] = original.split(/ (.*)/s);
  const code = /^#([MEP])-[A-Z0-9-]+$/i.exec(original)?.[1].toUpperCase();
  if (code)
    return {
      command: code === 'M' ? 'materials' : code === 'E' ? 'events' : 'page_lookup',
      arg: original,
    };
  const help: Input = { command: 'help' };
  switch (word.toLowerCase()) {
    case '/help':
    case '/帮助':
      return help;
    case '/docs':
    case '/materials':
    case '/course':
    case '/资料':
      return arg ? { command: 'materials', arg } : help;
    case '/events':
    case '/event':
    case '/活动':
    case '/赛事':
      return { command: 'events', arg };
    case '/guide':
    case '/service':
    case '/find':
    case '/search':
    case '/服务':
    case '/找':
      return arg ? { command: 'page_lookup', arg } : help;
    case '/ask':
    case '/q':
    case '/问':
    case '@机器人':
      return arg ? { command: 'ask', arg } : help;
    case '/rank':
    case '/top':
    case '/leaderboard':
    case '/排行':
    case '/榜':
      return !arg || arg.toLowerCase() === 'all' || arg === '总榜'
        ? { command: 'leaderboard', all: !!arg }
        : help;
    case '/me':
    case '/points':
    case '/profile':
    case '/我的贡献':
    case '/我的':
      return { command: 'qq_binding' };
    case '/bind':
    case '/绑定':
      return arg ? { command: 'bind', arg: arg.toUpperCase() } : help;
    case 'bind':
    case '绑定':
      if (!arg) return help;
      if (/^[0-9A-Za-z]{4,16}$/.test(arg)) return { command: 'bind', arg: arg.toUpperCase() };
      return { command: 'ask', arg: original };
    case '/unbind':
    case '/解绑':
      return { command: 'unbind' };
    case 'unbind':
    case '解绑':
      return !arg ? { command: 'unbind' } : { command: 'ask', arg: original };
    default:
      return !original || word.startsWith('/') ? help : { command: 'ask', arg: original };
  }
}

async function checkAccess(ctx: Context, c: Call, command: BotCommand) {
  const id = c.client.id,
    group = c.caller.externalGroupId;
  const scope: BotScope =
    command === 'ask'
      ? 'bot:ask'
      : command === 'bind' || command === 'unbind'
        ? 'bot:bind'
        : 'bot:read';
  if (!c.client.scopes.includes(scope)) fail('scope_missing');
  const subject = id + ':' + c.user;
  const reading = command !== 'ask';
  if (group) {
    const key = id + ':' + group;
    let cache = groups.get(ctx);
    if (!cache) {
      cache = new Map();
      groups.set(ctx, cache);
    }
    let row: Group | undefined;
    try {
      [row] = await ctx.db.query<Group>(
        `INSERT INTO bot_groups(bot_client_id,external_group_id) VALUES($1,$2)
 ON CONFLICT(bot_client_id,external_group_id) DO UPDATE SET last_seen_at=now() RETURNING status,ask_per_minute,ask_per_day`,
        [id, group],
      );
      cache.set(key, row);
    } catch (error) {
      if (!(error instanceof DatabaseUnavailable)) throw error;
      row = cache.get(key);
    }
    if (row?.status === 'blocked') fail('group_blocked');
    if (row?.status === 'muted') return false;
    if (reading) await limit(ctx, 'bot.read.group', key, 30, 60);
    else {
      await limit(ctx, 'bot.ask.group', key, row?.ask_per_minute ?? 10, 60);
      await limit(ctx, 'bot.ask.group.daily', key, row?.ask_per_day ?? 200, 86400);
    }
  }
  if (reading) {
    await limit(ctx, 'bot.read.user', subject, 10, 60);
    await limit(ctx, 'bot.read.client', id, 300, 60);
  } else {
    await limit(ctx, 'bot.ask.user', subject, 3, 60);
    await limit(ctx, 'bot.ask.daily', subject, 20, 86400);
    await limit(ctx, 'bot.ask.client', id, 60, 60);
    await limit(ctx, 'bot.ask.client.daily', id, ctx.env.botAskDailyCap, 86400);
  }
  return true;
}

function structured(ctx: Context, c: Call, input: Input): Result {
  const db = catalog(ctx),
    q = input.arg ?? '',
    n = input.limit ?? 3;
  if (q.length > 40) fail('validation_failed', '关键词请控制在 40 字以内。');
  switch (input.command) {
    case 'events': {
      const found = db.events(q),
        items = found.slice(0, n),
        cleanQuery = cleanQqPlainText(q);
      return {
        items,
        total: found.length,
        text: items.length
          ? [
              `🏆 竞赛与活动${cleanQuery ? ` · ${cleanQuery}` : ''}（共 ${found.length} 项）`,
              ...items.map(
                (r, i) =>
                  `${i + 1}. ${cleanQqPlainText(r.title)}\n• 安排：${cleanQqPlainText(r.schedule)}${r.needsReview ? '（待核验）' : ''}`,
              ),
            ].join('\n')
          : `🏆 竞赛与活动\n暂未找到与「${cleanQuery}」相关的竞赛或活动，可发送 /events 查看全部常设赛事。`,
        link: linkLine(items[0], c.safe),
      };
    }
    case 'materials': {
      const found = db.materials(q),
        items = found.slice(0, n),
        cleanQuery = cleanQqPlainText(q);
      return {
        items,
        total: found.length,
        text: items.length
          ? [
              `📚 课程资料 · ${cleanQqPlainText(items[0]!.course)}（共 ${found.length} 份）`,
              ...items.map(
                (r, i) =>
                  `${i + 1}. ${cleanQqPlainText(r.title)}（${[r.format, r.sizeLabel].filter(Boolean).join(' · ')}）`,
              ),
            ].join('\n')
          : `📚 课程资料检索\n暂未找到与「${cleanQuery}」匹配的课程资料，换个课程名称或搜索码（如 #M-OS）再试吧。`,
        link: linkLine(items[0], c.safe),
      };
    }
    default: {
      const found = db.pages(q),
        items = found.slice(0, n),
        cleanQuery = cleanQqPlainText(q);
      return {
        items,
        total: found.length,
        text: items.length
          ? [
              `🧭 校园指南检索 · ${cleanQuery}（共 ${found.length} 篇）`,
              ...items.map((r, i) => {
                const title = cleanQqPlainText(r.title);
                const summary = cleanQqPlainText(r.summary);
                return summary && summary !== title
                  ? `${i + 1}. ${title}\n• 摘要：${summary}`
                  : `${i + 1}. ${title}`;
              }),
            ].join('\n')
          : `🧭 校园指南检索\n暂未找到与「${cleanQuery}」匹配的指南页面，换个关键词或发送 /ask ${cleanQuery} 试试吧。`,
        link: linkLine(items[0], c.safe),
      };
    }
  }
}

async function execute(
  ctx: Context,
  tx: Sql,
  c: Call,
  input: Input,
  start: number,
  signal?: AbortSignal,
): Promise<Result> {
  switch (input.command) {
    case 'help':
      return {
        text: helpText,
        link: c.safe ? '' : '👉 ' + ctx.env.siteOrigin,
      };
    case 'leaderboard': {
      const semester = input.all ? null : (input.arg ?? semesterKey(new Date()));
      const rows = await leaderboard(ctx, semester, 5);
      const items = rows.items.map(({ user, points, rank }) => ({
        rank,
        displayName: user.displayName,
        points,
      }));
      const title = semester
        ? semester.replace('-Fall', ' 秋季').replace('-Spring', ' 春季') + '学期贡献榜'
        : '贡献总榜';
      return {
        items,
        text: [
          `🏅 共建贡献榜 · ${title}`,
          ...(items.length
            ? items.map((i) => `${i.rank}. ${i.displayName} · ${i.points} 分`)
            : ['• 当前榜单暂无积分记录，欢迎到站内提交贡献赢取积分！']),
        ].join('\n'),
        link: linkLine(location('/leaderboard/', '贡献榜', ctx.env.siteOrigin), c.safe),
      };
    }
    case 'qq_binding':
      return profile(ctx, c);
    case 'bind':
    case 'unbind':
      return changeBinding(ctx, tx, c, input.command === 'bind' ? (input.arg ?? '') : null);
    case 'ask': {
      const question = input.arg ?? '';
      if (question.length < 2 || question.length > 200)
        fail('question_invalid', '问题长度应为 2 到 200 字。');
      return ask(ctx, question, c.safe, start, signal);
    }
    default:
      return structured(ctx, c, input);
  }
}

type Previous = { request_sha256: string; response_body: unknown; status: string };
async function reserve(db: Sql, params: string[]) {
  const rows = await db.query(
    `INSERT INTO idempotency_keys(actor_key,route,key,request_sha256,expires_at)
 VALUES($1,$2,$3,$4,now()+interval '24 hours') ON CONFLICT(actor_key,route,key) DO UPDATE SET
 status='in_progress',created_at=now(),response_status=null,response_body=null,request_sha256=$4,expires_at=excluded.expires_at
 WHERE idempotency_keys.expires_at<=now() RETURNING key`,
    params,
  );
  if (rows.length) return null;
  const [previous] = await db.query<Previous>(
    'SELECT status,response_body,request_sha256 FROM idempotency_keys WHERE actor_key=$1 AND route=$2 AND key=$3',
    params.slice(0, 3),
  );
  if (previous?.request_sha256 !== params[3]) fail('idempotency_key_reused');
  if (previous.status !== 'completed') fail('request_in_progress');
  return serialize(botCommandResponseSchema.parse(previous.response_body));
}

export async function dispatch(
  ctx: Context,
  client: Client,
  caller: Caller,
  input: Input,
  options: {
    requestId: string;
    route: string;
    start: number;
    signal?: AbortSignal;
    command?: boolean;
    hash?: string;
  },
): Promise<Reply | null> {
  const { requestId, route, start, signal } = options;
  const mode =
    client.kind === 'qq_official' ? 'qq_official_safe' : (caller.outputMode ?? client.output_mode);
  const c: Call = {
    client,
    caller,
    requestId,
    safe: mode === 'qq_official_safe',
    user: hmac(ctx.env.piiHmacKey, caller.externalUserId),
  };
  if (!(await checkAccess(ctx, c, input.command))) return null;
  const { command } = input;
  const offlineAllowed = ['materials', 'events', 'page_lookup', 'ask'].includes(command);
  const keys = caller.messageId
    ? [
        'bot:' + client.id,
        route,
        caller.messageId,
        options.hash ?? sha256(JSON.stringify([caller, input])),
      ]
    : null;
  const run = async (tx: Sql) => {
    let offline = false;
    if (keys) {
      try {
        const previous = await reserve(tx, keys);
        if (previous) return previous;
      } catch (error) {
        if (!offlineAllowed || !(error instanceof DatabaseUnavailable)) throw error;
        offline = true;
      }
    }
    try {
      let result: Result;
      try {
        result = await execute(ctx, tx, c, input, start, signal);
      } catch (error) {
        if (
          !(
            options.command &&
            error instanceof ApiError &&
            [
              'bind_code_invalid',
              'external_already_bound',
              'binding_limit',
              'question_invalid',
              'validation_failed',
            ].includes(error.code)
          )
        )
          throw error;
        result = { text: error.message };
      }
      let alerts: string[] = [];
      const askBudgetMs = ctx.assistant.botTimeouts?.totalBudgetMs ?? BOT_ASK_BUDGET_MS;
      if (!offline && (command !== 'ask' || Date.now() - start < askBudgetMs + 500)) {
        try {
          alerts = await notices(tx, c);
        } catch (error) {
          if (!offlineAllowed || !(error instanceof DatabaseUnavailable)) throw error;
          offline = true;
        }
      }
      const reply = format(command, mode, requestId, result, alerts);
      if (keys && !offline) {
        try {
          await tx.query(
            `UPDATE idempotency_keys SET status='completed',response_body=$5::jsonb,response_status=200
 WHERE actor_key=$1 AND route=$2 AND key=$3 AND request_sha256=$4`,
            [...keys, reply.body],
          );
        } catch (error) {
          if (!offlineAllowed || !(error instanceof DatabaseUnavailable)) throw error;
        }
      }
      return reply;
    } catch (error) {
      if (keys && !offline)
        await tx
          .query(
            "DELETE FROM idempotency_keys WHERE actor_key=$1 AND route=$2 AND key=$3 AND status='in_progress'",
            keys.slice(0, 3),
          )
          .catch(() => {});
      throw error;
    }
  };
  // The model call never runs inside a database transaction. Account writes commit with the replay row.
  return command === 'bind' || command === 'unbind' ? ctx.db.tx(run) : run(ctx.db);
}
