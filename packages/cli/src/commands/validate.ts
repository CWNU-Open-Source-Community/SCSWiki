import { type Api, CliError } from '../core/api';
import { validate } from '../core/validate';
import { loadPayload, submissionType } from './payload';
import type { Flags } from './index';

export async function validateFile(api: Api, flags: Flags, arg: string) {
  const type = submissionType(arg);
  const payload = await loadPayload(type, flags);
  const data = await validate(api, type, payload);
  if (!data.ok) throw new CliError('validation_failed', '稿件未通过检查。', 4, data);
  const warnings = data.warnings
    .map((warning) => `提醒（${warning.code}）${warning.message}\n`)
    .join('');
  return {
    data,
    text:
      '稿件检查通过。\n' +
      warnings +
      '仍需服务端检查：' +
      data.pendingServerChecks.join('、') +
      '。\n',
  };
}
