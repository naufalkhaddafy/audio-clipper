import type { Redis } from 'ioredis';
import {
  QUEUE_NAMES,
  REDIS_CHANNELS,
  type ExportStatus,
  type ProjectProgressEvent,
  type ProjectStatus,
} from '@clipper/shared';
import type { DbPool } from '../db.js';

export interface ProgressUpdate {
  projectId: string;
  stage: ProjectStatus;
  progressPercent: number;
  message: string;
  errorCode?: string | null;
  errorMessage?: string | null;
  payload?: Record<string, unknown>;
}

/**
 * Atomically updates the `projects` row, appends to `job_events` (for SSE replay),
 * and publishes real-time updates to Redis Pub/Sub.
 */
export async function emitProjectProgress(
  pool: DbPool,
  redisPublisher: Redis,
  update: ProgressUpdate,
): Promise<ProjectProgressEvent> {
  const progress = Math.max(0, Math.min(100, Math.round(update.progressPercent)));

  const client = await pool.connect();
  let eventId = 0;
  let createdAt = new Date();

  try {
    await client.query('BEGIN');

    if (update.stage === 'FAILED') {
      await client.query(
        `UPDATE projects
         SET status = $1,
             progress_percent = $2,
             status_message = $3,
             error_code = $4,
             error_message = $5
         WHERE id = $6`,
        [
          update.stage,
          progress,
          update.message,
          update.errorCode ?? 'PROCESSING_FAILED',
          update.errorMessage ?? update.message,
          update.projectId,
        ],
      );
    } else if (update.stage === 'READY') {
      await client.query(
        `UPDATE projects
         SET status = 'READY',
             progress_percent = 100,
             status_message = $1,
             error_code = NULL,
             error_message = NULL,
             processed_at = NOW()
         WHERE id = $2`,
        [update.message, update.projectId],
      );
    } else {
      await client.query(
        `UPDATE projects
         SET status = $1,
             progress_percent = $2,
             status_message = $3,
             error_code = NULL,
             error_message = NULL
         WHERE id = $4`,
        [update.stage, progress, update.message, update.projectId],
      );
    }

    const evtResult = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO job_events (
         project_id,
         queue_name,
         stage,
         progress_percent,
         message,
         payload
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, created_at`,
      [
        update.projectId,
        QUEUE_NAMES.ANALYZE,
        update.stage,
        progress,
        update.message,
        JSON.stringify(update.payload ?? {}),
      ],
    );

    eventId = Number(evtResult.rows[0]!.id);
    createdAt = evtResult.rows[0]!.created_at;

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const event: ProjectProgressEvent = {
    eventId,
    projectId: update.projectId,
    exportId: null,
    queueName: QUEUE_NAMES.ANALYZE,
    stage: update.stage,
    progressPercent: progress,
    message: update.message,
    payload: update.payload ?? {},
    createdAt: createdAt.toISOString(),
  };

  await redisPublisher.publish(
    REDIS_CHANNELS.projectEvents(update.projectId),
    JSON.stringify(event),
  );

  return event;
}

export interface ExportProgressUpdate {
  exportId: string;
  projectId: string;
  status: ExportStatus;
  progressPercent: number;
  message: string;
  storageKey?: string | null;
  fileSizeBytes?: number | null;
  durationSeconds?: number | null;
  errorMessage?: string | null;
  payload?: Record<string, unknown>;
}

/**
 * Updates `exports` row, logs to `job_events`, and publishes to the project's
 * Redis Pub/Sub channel so SSE listeners receive export status live.
 */
export async function emitExportProgress(
  pool: DbPool,
  redisPublisher: Redis,
  update: ExportProgressUpdate,
): Promise<ProjectProgressEvent> {
  const progress = Math.max(0, Math.min(100, Math.round(update.progressPercent)));

  const client = await pool.connect();
  let eventId = 0;
  let createdAt = new Date();

  try {
    await client.query('BEGIN');

    if (update.status === 'READY') {
      await client.query(
        `UPDATE exports
         SET status = 'READY',
             progress_percent = 100,
             storage_key = $1,
             file_size_bytes = $2,
             duration_seconds = $3,
             error_message = NULL,
             completed_at = NOW()
         WHERE id = $4`,
        [
          update.storageKey ?? null,
          update.fileSizeBytes ?? null,
          update.durationSeconds ?? null,
          update.exportId,
        ],
      );
    } else if (update.status === 'FAILED') {
      await client.query(
        `UPDATE exports
         SET status = 'FAILED',
             progress_percent = $1,
             error_message = $2
         WHERE id = $3`,
        [progress, update.errorMessage ?? update.message, update.exportId],
      );
    } else {
      await client.query(
        `UPDATE exports
         SET status = $1,
             progress_percent = $2,
             error_message = NULL
         WHERE id = $3`,
        [update.status, progress, update.exportId],
      );
    }

    const evtResult = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO job_events (
         project_id,
         export_id,
         queue_name,
         stage,
         progress_percent,
         message,
         payload
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, created_at`,
      [
        update.projectId,
        update.exportId,
        QUEUE_NAMES.EXPORT,
        update.status,
        progress,
        update.message,
        JSON.stringify(update.payload ?? {}),
      ],
    );

    eventId = Number(evtResult.rows[0]!.id);
    createdAt = evtResult.rows[0]!.created_at;

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const event: ProjectProgressEvent = {
    eventId,
    projectId: update.projectId,
    exportId: update.exportId,
    queueName: QUEUE_NAMES.EXPORT,
    stage: update.status,
    progressPercent: progress,
    message: update.message,
    payload: update.payload ?? {},
    createdAt: createdAt.toISOString(),
  };

  await redisPublisher.publish(
    REDIS_CHANNELS.projectEvents(update.projectId),
    JSON.stringify(event),
  );

  return event;
}
