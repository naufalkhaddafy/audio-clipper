import { mkdir } from 'node:fs/promises';
import { QUEUE_NAMES } from '@clipper/shared';
import { loadWorkerConfig } from './config.js';
import { createDbPool } from './db.js';
import { createWorkerRedis } from './redis.js';
import { createWorkerStorage } from './storage.js';
import { startAnalyzeWorker } from './workers/analyze-worker.js';
import { startExportWorker } from './workers/export-worker.js';

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  await mkdir(config.WORKER_TEMP_DIR, { recursive: true });

  const pool = createDbPool(config);
  const redis = createWorkerRedis(config);
  const storage = createWorkerStorage(config);

  const analyzeWorker = startAnalyzeWorker({ config, pool, redis, storage });
  const exportWorker = startExportWorker({ config, pool, redis, storage });

  console.log(
    `[worker] Dual queues active: ${QUEUE_NAMES.ANALYZE} (concurrency=${config.WORKER_ANALYZE_CONCURRENCY}), ${QUEUE_NAMES.EXPORT} (concurrency=${config.WORKER_EXPORT_CONCURRENCY})`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker] Received ${signal}, shutting down gracefully...`);
    try {
      await Promise.allSettled([analyzeWorker.close(), exportWorker.close()]);
      await redis.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      console.error('[worker] Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[worker] Fatal startup error:', err);
  process.exit(1);
});
