import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ROUTES,
  deviceStartResponseSchema,
  devicePollResponseSchema,
  plaintextTokenSchema,
  whoamiResponseSchema,
} from '@scswiki/shared';
import { Api, CliError } from '../core/api';
import { checkCredentialFile, safeUrl, saveCredential } from '../core/config';
import type { Flags } from './index';
import { identityText } from './whoami';

async function stdinToken() {
  if (process.stdin.isTTY)
    throw new CliError('usage', '请通过管道或输入重定向提供令牌，避免终端回显。', 2);
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 256) break;
  }
  const parsed = plaintextTokenSchema.safeParse(text.trim());
  if (!parsed.success) throw new CliError('token_invalid', '标准输入中的令牌格式有误。', 3);
  return parsed.data;
}

function openBrowser(url: URL) {
  const windows = process.platform === 'win32';
  const executable = windows ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = windows ? ['url.dll,FileProtocolHandler', url.href] : [url.href];
  execFile(executable, args, { timeout: 10000 }, (error) => {
    if (error) console.error('未能自动打开浏览器，请手动打开上方地址。');
  });
}

async function deviceToken(api: Api, flags: Flags) {
  const os =
    ({ darwin: 'macos', linux: 'linux', win32: 'windows' } as Record<string, string>)[
      process.platform
    ] ?? 'other';
  const start = await api.request(ROUTES.authDeviceStart, deviceStartResponseSchema, {
    method: 'POST',
    body: {
      client: { name: 'scswiki', version: api.version, os },
      scopes: flags['read-only'] ? ['contribute:read'] : ['contribute:read', 'contribute:write'],
    },
  });
  const verification = safeUrl(start.verificationUri);
  const complete = safeUrl(start.verificationUriComplete);
  if (complete.origin !== verification.origin)
    throw new CliError('invalid_response', '授权地址不一致，请重新登录。', 1);
  console.error(
    `在浏览器中打开：${verification.href}\n确认页面上的代码与这里一致：${start.userCode}\n等待授权…（${Math.ceil(start.expiresInSeconds / 60)} 分钟内有效）`,
  );
  if (!flags['no-browser']) openBrowser(complete);
  const expires = AbortSignal.timeout(start.expiresInSeconds * 1000);
  const poll = api.withSignal(expires);
  let interval = start.intervalSeconds;
  try {
    for (;;) {
      await sleep(interval * 1000, undefined, { signal: poll.signal });
      const result = await poll.request(ROUTES.authDevicePoll, devicePollResponseSchema, {
        method: 'POST',
        body: { deviceCode: start.deviceCode },
      });
      if (result.status === 'approved') return result.token;
      if (result.status === 'denied') throw new CliError('device_denied', '授权已拒绝。', 3);
      if (result.status === 'expired') break;
      interval = result.intervalSeconds;
    }
  } catch (error) {
    if (!expires.aborted) throw error;
  }
  throw new CliError('device_expired', '设备代码已过期，请重新登录。', 3);
}

export async function login(api: Api, flags: Flags) {
  if (flags['token-stdin'] && flags['read-only'])
    throw new CliError('usage', '已有令牌的权限无法用 --read-only 修改。', 2);
  await checkCredentialFile();
  const token = flags['token-stdin'] ? await stdinToken() : await deviceToken(api, flags);
  const loginApi = new Api('cli', api.origin, api.signal, token);
  const data = await loginApi.request(ROUTES.meWhoami, whoamiResponseSchema);
  await saveCredential(api.origin, {
    token,
    tokenId: data.token.id,
    handle: data.user.handle,
    scopes: data.token.scopes,
    expiresAt: data.token.expiresAt,
  });
  return { data, text: '已登录。\n' + identityText(data) };
}
