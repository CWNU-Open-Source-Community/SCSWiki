import type { Sql } from './client';

export function sqlState(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : '';
}

export async function retryDeadlock<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (sqlState(error) !== '40P01') throw error;
    return run();
  }
}

export async function configureTransaction(tx: Sql) {
  await tx.query("SET LOCAL lock_timeout = '2s'");
  await tx.query("SET LOCAL statement_timeout = '5s'");
}
