import { PGlite, type Transaction } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { createDatabase, migrate, type Database, type Sql } from '../../src/db/client';
import { configureTransaction } from '../../src/db/tx';

function sql(connection: PGlite | Transaction): Sql {
  return {
    async query<T>(text: string, params: readonly unknown[] = []) {
      return (await connection.query<T>(text, [...params])).rows;
    },
  };
}

// `pnpm test:pg` runs the database and API suites again on a real server through the production client.
async function serverDatabase(url: string): Promise<Database> {
  const admin = createDatabase(url);
  const name = 'scs_test_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE DATABASE ' + name);
  const target = new URL(url);
  target.pathname = '/' + name;
  const db = createDatabase(target.href);
  // Roles are shared by the whole server, so parallel suites must not create one at the same time.
  await admin.query(
    `DO $$ BEGIN CREATE ROLE scs_app NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
  );
  await migrate(db);
  return {
    ...db,
    async close() {
      await db.close();
      await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
      await admin.close();
    },
  };
}

export async function testDatabase(): Promise<Database> {
  if (process.env.SCS_TEST_DATABASE_URL) return serverDatabase(process.env.SCS_TEST_DATABASE_URL);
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
