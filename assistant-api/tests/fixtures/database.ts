import { PGlite, type Transaction } from '@electric-sql/pglite';
import { migrate, type Database, type Sql } from '../../src/db/client';
import { configureTransaction } from '../../src/db/tx';

function sql(connection: PGlite | Transaction): Sql {
  return {
    async query<T>(text: string, params: readonly unknown[] = []) {
      return (await connection.query<T>(text, [...params])).rows;
    },
  };
}

export async function testDatabase(): Promise<Database> {
  const connection = new PGlite();
  const locks = new Set<string>();
  const db: Database = {
    ...sql(connection),
    tx: (work) =>
      connection.transaction(async (client) => {
        const tx = sql(client);
        await configureTransaction(tx);
        return work(tx);
      }),
    async withLock(name, work) {
      if (locks.has(name)) return;
      locks.add(name);
      try {
        await work();
      } finally {
        locks.delete(name);
      }
    },
    close: () => connection.close(),
  };
  await migrate(db);
  return db;
}
