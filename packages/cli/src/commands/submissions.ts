import {
  ROUTES,
  submissionResponseSchema,
  submissionsQuerySchema,
  submissionsResponseSchema,
} from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import type { Flags } from './index';
import { submissionId } from './payload';

export async function submissions(api: Api, flags: Flags) {
  if (flags.id) {
    const data = await api.request(
      ROUTES.submission(submissionId(flags.id)),
      submissionResponseSchema,
    );
    const lines = [
      `${data.title}（${data.id}）`,
      `状态：${data.status}  类型：${data.type}  lockVersion：${data.lockVersion}`,
    ];
    if (data.awardedPoints !== null) lines.push(`贡献值：+${data.awardedPoints}`);
    if (data.attachments.length) {
      lines.push(
        `附件：${data.attachments.map((item) => `${item.fileName}（${item.status}）`).join('、')}`,
      );
    }
    if (data.latestReview?.noteToAuthor) {
      lines.push(`审核意见：${data.latestReview.noteToAuthor}`);
    }
    lines.push(`查看进度：https://scswiki.com/account/contribution?id=${data.id}`);
    return { data, text: lines.join('\n') + '\n' };
  }
  const parsed = submissionsQuerySchema.safeParse({
    status: flags.status,
    type: flags.type,
    limit: flags.limit,
  });
  if (!parsed.success) throw new CliError('usage', '请检查投稿类型、状态和条数（1–50）。', 2);
  const data = await api.request(ROUTES.submissions, submissionsResponseSchema, {
    query: parsed.data,
  });
  const text = data.items.map((item) => `${item.id}  ${item.status}  ${item.title}\n`).join('');
  return { data, text: text || '暂无投稿。\n' };
}
