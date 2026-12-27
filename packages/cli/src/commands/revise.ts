import { ROUTES, submissionResponseSchema } from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import { loadPayload, submissionId } from './payload';
import { save } from './submit';
import type { Flags } from './index';

export async function revise(api: Api, flags: Flags, id: string) {
  const current = await api.request(ROUTES.submission(submissionId(id)), submissionResponseSchema);
  if (!['draft', 'changes_requested'].includes(current.status))
    throw new CliError('invalid_state', '只能修改草稿或被要求修改的投稿。', 5);
  const payload = await loadPayload(current.type, flags, current.payload);
  return save(
    api,
    flags,
    flags.file || flags['body-file'] || flags.attach ? payload : undefined,
    current,
  );
}
