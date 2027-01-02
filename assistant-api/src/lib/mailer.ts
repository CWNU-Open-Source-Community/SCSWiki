import { createTransport } from 'nodemailer';
import type { FastifyReply } from 'fastify';
import type { Env } from '../env';

export type Mail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
};

export async function sendMail(env: Env, mail: Mail) {
  const transport = createTransport({
    url: env.smtpUrl!,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transport.sendMail({
      from: env.mailFrom,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.html !== undefined ? { html: mail.html } : {}),
      ...(mail.messageId !== undefined ? { messageId: mail.messageId } : {}),
    });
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
