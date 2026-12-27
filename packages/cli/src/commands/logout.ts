import { ROUTES, revokeOwnTokenResponseSchema } from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import { accessToken, saveCredential } from '../core/config';

export async function logout(api: Api) {
  await accessToken(api.origin);
  try {
    await api.request(ROUTES.authTokenRevoke, revokeOwnTokenResponseSchema, {
      method: 'POST',
      body: {},
    });
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (error.exit === 6)
      throw new CliError(
        error.code,
        '网络连接失败，请到 https://scswiki.com/account/ 手动撤销令牌。',
        6,
      );
    if (
      error.code !== 'token_invalid' &&
      error.code !== 'unauthenticated' &&
      error.code !== 'http_401'
    )
      throw error;
  } finally {
    await saveCredential(api.origin, null);
  }
  return { data: { ok: true }, text: '已退出登录。\n' };
}
