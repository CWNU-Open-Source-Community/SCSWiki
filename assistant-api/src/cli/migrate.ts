import { createDatabase, migrate } from '../db/client';
import { readEnv } from '../env';
async function main() {
  const env = readEnv();
  const url = env.migrationDatabaseUrl ?? env.databaseUrl;
  if (!url) throw new Error('Database not configured');
  const db = createDatabase(url);
  try {
    await migrate(db);
  } finally {
    await db.close();
  }
}
main().catch(() => {
  console.error('Database migration failed');
  process.exitCode = 1;
});
