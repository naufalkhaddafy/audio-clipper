import pg from 'pg';
import type { AppConfig } from './config.js';

const { Pool } = pg;

export type DbPool = pg.Pool;

export function createDbPool(config: AppConfig): DbPool {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on('error', (err) => {
    console.error('[db] Unexpected idle client error:', err);
  });

  return pool;
}

export async function checkDbHealth(pool: DbPool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
