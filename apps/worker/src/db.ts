import pg from 'pg';
import type { WorkerConfig } from './config.js';

const { Pool } = pg;

export type DbPool = pg.Pool;

export function createDbPool(config: WorkerConfig): DbPool {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on('error', (err) => {
    console.error('[worker-db] Unexpected idle client error:', err);
  });

  return pool;
}
