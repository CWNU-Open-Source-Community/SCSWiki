import { z } from 'zod';

export type BotOutputMode = 'standard' | 'qq_official_safe';
export type BotCommand =
  | 'materials'
  | 'events'
  | 'page_lookup'
  | 'leaderboard'
  | 'qq_binding'
  | 'bind'
  | 'unbind'
  | 'ask'
  | 'help';
export type BotEnvelope<Item> = {
  command: BotCommand;
  outputMode: BotOutputMode;
  text: string; // ready to send, notices already appended
  items: Item[];
  meta: {
    requestId: string;
    generatedAt: string;
    total: number;
    truncated: boolean;
    degraded: boolean;
    notices: string[];
  };
};
export type BotLinkFields =
  | { url: string; breadcrumb: string; searchCode: string } // standard
  | { breadcrumb: string; searchCode: string }; // qq_official_safe: no url key at all

export const botCommandRequestSchema = z
  .object({
    text: z.string().min(1).max(600),
    messageId: z.string().min(8).max(512), // OneBot adapters send `onebot:<self_id>:<message_id>`; QQ Official msg_id can be 137+ chars
    externalUserId: z.string().min(1).max(512),
    externalUserKind: z.enum(['qq_number', 'user_openid', 'member_openid']).default('qq_number'),
    externalGroupId: z.string().min(1).max(512).nullable().default(null), // null = private chat
    outputMode: z.enum(['standard', 'qq_official_safe']).optional(),
  })
  .strict();
