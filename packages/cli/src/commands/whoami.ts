import { ROUTES, whoamiResponseSchema } from '@scswiki/shared';
import type { z } from 'zod';
import type { Api } from '../core/api';

export function identityText({ user, token }: z.infer<typeof whoamiResponseSchema>) {
  return `${user.displayName}（${user.handle}）\n贡献值 ${user.totalPoints}，${user.semester} 学期 ${user.semesterPoints}\n令牌 ${token.name}，权限 ${token.scopes.join('、')}，到期时间 ${token.expiresAt ?? '长期有效'}\n`;
}

export async function whoami(api: Api) {
  const data = await api.request(ROUTES.meWhoami, whoamiResponseSchema);
  return { data, text: identityText(data) };
}
