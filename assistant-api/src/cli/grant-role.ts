import { parseArgs } from 'node:util';
import { userRoles } from '@scswiki/shared';
import { z } from 'zod';
import { createDatabase } from '../db/client';
import { readEnv } from '../env';

async function main() {
  const input = z
    .object({
      email: z.string().email(),
      role: z.enum(userRoles),
      operator: z.string().trim().min(1).max(80),
    })
    .parse(
      parseArgs({
        options: {
          email: { type: 'string' },
          role: { type: 'string' },
          operator: { type: 'string' },
        },
      }).values,
    );
  const db = createDatabase(readEnv().databaseUrl);
  try {
    await db.tx(async (tx) => {
      const admins = await tx.query<{ id: string }>(
        "SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id FOR UPDATE",
      );
      const [user] = await tx.query<{ id: string; role: string }>(
        `SELECT u.id,u.role FROM users u JOIN user_identities i ON i.user_id=u.id
   WHERE i.provider='email' AND i.email_verified_at IS NOT NULL AND i.email_normalized=$1 AND u.status='active' FOR UPDATE OF u`,
        [input.email.normalize('NFKC').trim().toLowerCase()],
      );
      if (!user || (user.role === 'admin' && input.role !== 'admin' && admins.length <= 1))
        throw new Error('Cannot change role');
      if (user.role === input.role) return;
      await tx.query('UPDATE users SET role=$2,updated_at=now() WHERE id=$1', [
        user.id,
        input.role,
      ]);
      await tx.query(
        `INSERT INTO audit_logs(actor_type,actor_label,action,entity_type,entity_id,before,after)
   VALUES('cli',$1,'user.role','user',$2,$3::jsonb,$4::jsonb)`,
        [
          input.operator,
          user.id,
          JSON.stringify({ role: user.role }),
          JSON.stringify({ role: input.role }),
        ],
      );
    });
  } finally {
    await db.close();
  }
}
main().catch(() => {
  console.error('Could not grant role. Check the verified account, admin count and arguments.');
  process.exitCode = 1;
});
