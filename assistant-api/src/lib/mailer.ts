import { createTransport } from 'nodemailer';
import type { FastifyReply } from 'fastify';
import type { Env } from '../env';

export type Mail = { to: string; subject: string; text: string };

export async function sendMail(env: Env, mail: Mail) {
  const transport = createTransport(env.smtpUrl!);
  try {
    await transport.sendMail({ ...mail, from: env.mailFrom });
  } finally {
    transport.close();
  }
}

// Keep verification codes entirely in memory. SMTP never delays a response.
export function afterResponse(reply: FastifyReply, env: Env, mail: Mail) {
  if (!env.smtpUrl || !env.mailFrom) return;
  reply.raw.once('finish', () => {
    void sendMail(env, mail).catch(() => {});
  });
}
