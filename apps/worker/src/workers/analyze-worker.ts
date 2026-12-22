import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { QUEUE_NAMES, type AnalyzeJobPayload } from '@clipper/shared';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { WorkerRedis } from '../redis.js';
import type { WorkerStorage } from '../storage.js';
import { emitProjectProgress } from '../services/progress.js';
import { runAnalyzePipeline } from '../pipeline/analyze.js';

export function startAnalyzeWorker(deps: {
  config: WorkerConfig;
  pool: DbPool;
  redis: WorkerRedis;
  storage: WorkerStorage;
}): Worker<AnalyzeJobPayload> {
  const { config, pool, redis, storage } = deps;

  const worker = new Worker<AnalyzeJobPayload>(
    QUEUE_NAMES.ANALYZE,
    async (job: Job<AnalyzeJobPayload>) => {
      const startedAt = Date.now();
      console.log(
        `[analyze-worker] Starting job ${job.id} (project=${job.data.projectId}, attempt=${job.attemptsMade + 1})`,
      );

      await runAnalyzePipeline(
        {
          config,
          pool,
          redisPublisher: redis.publisher,
          storage,
        },
        job.data,
        String(job.id ?? job.data.projectId),
        job.attemptsMade + 1,
      );

      console.log(
        `[analyze-worker] Completed job ${job.id} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      );
    },
    {
      connection: redis.workerConnection,
      concurrency: config.WORKER_ANALYZE_CONCURRENCY,
      lockDuration: 5 * 60 * 1000, // 5 min lock for heavy media/ASR processing
      stalledInterval: 60 * 1000,
    },
  );

  worker.on('failed', async (job, err) => {
    if (!job) return;

    const maxAttempts = job.opts.attempts ?? 1;
    const isUnrecoverable = err instanceof UnrecoverableError;
    const isFinalFailure = isUnrecoverable || job.attemptsMade >= maxAttempts;

    console.error(
      `[analyze-worker] Job ${job.id} failed (attempt ${job.attemptsMade}/${maxAttempts}, final=${isFinalFailure}):`,
      err.message,
    );

    if (isFinalFailure) {
      await emitProjectProgress(pool, redis.publisher, {
        projectId: job.data.projectId,
        stage: 'FAILED',
        progressPercent: 0,
        message: `Gagal memproses audio: ${err.message}`,
        errorCode: isUnrecoverable ? 'UNRECOVERABLE_ERROR' : 'MAX_RETRIES_EXCEEDED',
        errorMessage: err.message,
      }).catch((publishErr) => {
        console.error('[analyze-worker] Failed to publish FAILED event:', publishErr);
      });
    }
  });

  worker.on('error', (err) => {
    console.error('[analyze-worker] Worker error:', err);
  });

  return worker;
}
