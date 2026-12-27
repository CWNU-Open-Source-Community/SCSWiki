import { ROUTES, revokeOwnTokenResponseSchema } from '@scswiki/shared';
import { Api, CliError } from '../core/api';
import { accessToken, saveCredential, storedToken } from '../core/config';

export async function logout(api: Api) {
  // SCSWIKI_TOKEN can differ from the stored token. Deleting the entry of a token that was
  // never revoked would leave it valid with nobody aware of it, so both are revoked.
  const tokens = new Set([await accessToken(api.origin), await storedToken(api.origin)]);
  let failure: CliError | undefined;
  try {
    for (const token of tokens) {
      if (!token) continue;
      try {
        await new Api('cli', api.origin, api.signal, token).request(
          ROUTES.authTokenRevoke,
          revokeOwnTokenResponseSchema,
          { method: 'POST', body: {} },
        );
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        if (!['token_invalid', 'unauthenticated', 'http_401'].includes(error.code))
          failure ??= error;
      }
    }
  } finally {
    await saveCredential(api.origin, null);
  }
  if (failure) {
    const { code, exit, details, requestId } = failure;
    throw new CliError(
      code,
      (exit === 6 ? '网络连接失败' : '服务器未能撤销令牌') +
        '，本机凭据已清除，但令牌可能仍然有效。请到 https://scswiki.com/account/ 手动撤销令牌。',
      exit,
      details,
      requestId,
    );
  }
  return { data: { ok: true }, text: '已退出登录。\n' };
}
