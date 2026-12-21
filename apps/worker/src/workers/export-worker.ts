import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { QUEUE_NAMES, type ExportJobPayload } from '@clipper/shared';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { WorkerRedis } from '../redis.js';
import type { WorkerStorage } from '../storage.js';
import { emitExportProgress } from '../services/progress.js';
import { runExportPipeline } from '../pipeline/export.js';

export function startExportWorker(deps: {
  config: WorkerConfig;
  pool: DbPool;
  redis: WorkerRedis;
  storage: WorkerStorage;
}): Worker<ExportJobPayload> {
  const { config, pool, redis, storage } = deps;

  const worker = new Worker<ExportJobPayload>(
    QUEUE_NAMES.EXPORT,
    async (job: Job<ExportJobPayload>) => {
      const startedAt = Date.now();
      console.log(
        `[export-worker] Starting job ${job.id} (export=${job.data.exportId}, type=${job.data.exportType})`,
      );

      await runExportPipeline(
        {
          config,
          pool,
          redisPublisher: redis.publisher,
          storage,
        },
        job.data,
        String(job.id ?? job.data.exportId),
      );

      console.log(
        `[export-worker] Completed job ${job.id} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      );
    },
    {
      connection: redis.workerConnection,
      concurrency: config.WORKER_EXPORT_CONCURRENCY,
      lockDuration: 2 * 60 * 1000,
    },
  );

  worker.on('failed', async (job, err) => {
    if (!job) return;

    const maxAttempts = job.opts.attempts ?? 1;
    const isUnrecoverable = err instanceof UnrecoverableError;
    const isFinalFailure = isUnrecoverable || job.attemptsMade >= maxAttempts;

    console.error(
      `[export-worker] Job ${job.id} failed (attempt ${job.attemptsMade}/${maxAttempts}, final=${isFinalFailure}):`,
      err.message,
    );

    if (isFinalFailure) {
      await emitExportProgress(pool, redis.publisher, {
        exportId: job.data.exportId,
        projectId: job.data.projectId,
        status: 'FAILED',
        progressPercent: 0,
        message: `Ekspor gagal: ${err.message}`,
        errorMessage: err.message,
      }).catch((publishErr) => {
        console.error('[export-worker] Failed to publish FAILED export event:', publishErr);
      });
    }
  });

  worker.on('error', (err) => {
    console.error('[export-worker] Worker error:', err);
  });

  return worker;
}
