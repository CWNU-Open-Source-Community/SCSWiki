import { ROUTES, submissionResponseSchema } from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import { confirm } from './submit';
import { submissionId } from './payload';
import type { Flags } from './index';

export async function withdraw(api: Api, flags: Flags, id: string) {
  const path = ROUTES.submissionWithdraw(submissionId(id));
  if (!flags.yes && !(await confirm(`撤回后无法重新打开，确定撤回 ${id}？`)))
    throw new CliError('confirmation_required', '撤回需要确认，未修改投稿。', 2);
  const data = await api.request(path, submissionResponseSchema, { method: 'POST', body: {} });
  return { data, text: `已撤回 ${data.id}。\n` };
}
