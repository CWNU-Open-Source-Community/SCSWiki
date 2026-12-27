import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import type { SubmissionDetail } from '@scswiki/shared';
import type { Api } from '../core/api';
import { contribute } from '../core/contribute';
import { loadPayload, submissionType } from './payload';
import type { Flags } from './index';

export async function confirm(question: string) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  // Leave line editing to the terminal driver. Readline's own cursor sequences go through the
  // control character filter on stderr, which would print their remains.
  const input = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  try {
    const answer = await Promise.race([
      input.question(question + ' [y/N] '),
      once(input, 'close').then(() => ''),
    ]);
    return /^(y|yes|是)$/i.test(answer.trim());
  } finally {
    input.close();
  }
}

export async function save(
  api: Api,
  flags: Flags,
  payload: Record<string, unknown> | undefined,
  current?: SubmissionDetail,
) {
  const data = await contribute(api, {
    submissionId: current?.id,
    lockVersion: current?.lockVersion,
    payload,
    creditMode: flags.anonymous ? 'anonymous' : undefined,
    submit: !flags.draft,
    async confirmDelete(names, deleteFirst) {
      const summary =
        '将删除已上传的文件：' +
        names.join('、') +
        (deleteFirst
          ? '。已达到文件数量或容量上限，必须先删除。若新文件上传失败，旧文件也已删除。'
          : '。');
      console.error(summary);
      return !!flags.yes || confirm('确定继续？');
    },
    async confirmSubmit(draft, warnings) {
      console.error(
        `稿件：${draft.title}（${draft.type}）\n草稿编号：${draft.id}，附件 ${draft.attachments.length} 个，${draft.creditMode === 'anonymous' ? '匿名' : '公开署名'}。`,
      );
      for (const item of warnings) console.error('提醒：' + item.message);
      return (
        !!flags.yes ||
        ((await confirm('内容不含个人隐私或未授权信息？')) &&
          (await confirm('同意按 CC BY-SA 4.0 公开（资料文件按你填写的授权说明）？')))
      );
    },
  });
  if (flags.draft) for (const item of data.warnings) console.error('提醒：' + item.message);
  return {
    data,
    text: `${data.status === 'submitted' ? '已提交人工审核' : '已保存草稿'}：${data.title}\n${data.submissionId}\n${data.reviewUrl}\n`,
  };
}
export async function submit(api: Api, flags: Flags, type: string) {
  return save(api, flags, await loadPayload(submissionType(type), flags));
}
