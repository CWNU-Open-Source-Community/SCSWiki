import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Pool, type PoolClient } from 'pg';
import { configureTransaction, retryDeadlock, sqlState } from './tx';

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T[]>;
}

export interface Database extends Sql {
  tx<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  withLock(name: string, work: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export class DatabaseUnavailable extends Error {
  constructor() {
    super('Database unavailable');
  }
}

// Keep SQL errors (including integrity violations) visible to their domain handlers.
// Never expose driver details or connection parameters in HTTP errors.
function connectionLost(error: unknown) {
  return (
    /^(08|57P0[123]|53300|28P01|28000|3D000|E(CONN|NET|HOST|PIPE|TIMEDOUT|AI_AGAIN|NOTFOUND))/.test(
      sqlState(error),
    ) ||
    (error instanceof Error &&
      /connection terminated|timeout exceeded when trying to connect/i.test(error.message))
  );
}

function sqlClient(client: PoolClient): Sql {
  return {
    async query<T>(text: string, params: readonly unknown[] = []) {
      return (await client.query(text, [...params])).rows as T[];
    },
  };
}

export function createDatabase(url?: string): Database {
  // A missing URL must never connect via pg's ambient PG* defaults.
  const pool = url
    ? new Pool({
        connectionString: url,
        max: 10,
        connectionTimeoutMillis: 2000,
        statement_timeout: 5000,
      })
    : null;
  let probeAfter = 0;
  let probing = false;
  pool?.on('error', () => {
    probeAfter = Date.now() + 5000;
  });

  async function use<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!pool || probing || Date.now() < probeAfter) throw new DatabaseUnavailable();
    const probe = probeAfter > 0;
    if (probe) probing = true;
    let client: PoolClient | undefined;
    let discard = false;
    try {
      client = await pool.connect();
      if (probe) await client.query('SELECT 1');
      probeAfter = 0;
      return await fn(client);
    } catch (error) {
      if (!client || connectionLost(error)) {
        probeAfter = Date.now() + 5000;
        discard = true;
        throw new DatabaseUnavailable();
      }
      throw error;
    } finally {
      client?.release(discard);
      if (probe) probing = false;
    }
  }
  return {
    query: <T>(text: string, params?: readonly unknown[]) =>
      use((client) => sqlClient(client).query<T>(text, params)),
    tx: <T>(work: (tx: Sql) => Promise<T>) =>
      retryDeadlock(() =>
        use(async (client) => {
          const tx = sqlClient(client);
          await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED');
          try {
            await configureTransaction(tx);
            const value = await work(tx);
            await tx.query('COMMIT');
            return value;
          } catch (error) {
            await tx.query('ROLLBACK');
            throw error;
          }
        }),
      ),
    // Session locks serialize external Git operations without holding a transaction.
    withLock: (name, work) =>
      use(async (client) => {
        const result = await client.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired',
          [name],
        );
        if (!result.rows[0].acquired) return;
        try {
          await work();
        } finally {
          await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [name]);
        }
      }),
    async close() {
      await pool?.end();
    },
  };
}

export async function migrate(db: Database): Promise<void> {
  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)),
  });
  await db.tx(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('scs:migrations', 0))");
    await tx.query('CREATE SCHEMA IF NOT EXISTS drizzle');
    await tx.query(
      'CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint UNIQUE NOT NULL)',
    );
    const applied = await tx.query<{ hash: string; created_at: string }>(
      'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
    );
    for (const [index, row] of applied.entries()) {
      const migration = migrations[index];
      if (migration?.hash !== row.hash || migration.folderMillis !== Number(row.created_at))
        throw new Error('Migration history differs from deployment');
    }
    for (const item of migrations.slice(applied.length)) {
      for (const statement of item.sql) if (statement.trim()) await tx.query(statement);
      await tx.query('INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES($1,$2)', [
        item.hash,
        item.folderMillis,
      ]);
    }
  });
}
