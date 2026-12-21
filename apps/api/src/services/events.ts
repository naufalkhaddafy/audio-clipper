import type { Redis } from 'ioredis';
import {
  REDIS_CHANNELS,
  type ExportStatus,
  type ProjectProgressEvent,
  type ProjectStatus,
} from '@clipper/shared';
import type { DbPool } from '../db.js';

export interface PublishEventInput {
  projectId: string;
  exportId?: string | null;
  queueName: string;
  stage: ProjectStatus | ExportStatus;
  progressPercent: number;
  message: string;
  payload?: Record<string, unknown>;
}

/**
 * Persists a progress event to `job_events` (so SSE reconnects can replay missed
 * events) and publishes it in real time via Redis Pub/Sub.
 */
export async function recordAndPublishEvent(
  pool: DbPool,
  redis: Redis,
  input: PublishEventInput,
): Promise<ProjectProgressEvent> {
  const clampedProgress = Math.max(0, Math.min(100, Math.round(input.progressPercent)));

  const result = await pool.query<{ id: string; created_at: Date }>(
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
      input.projectId,
      input.exportId ?? null,
      input.queueName,
      input.stage,
      clampedProgress,
      input.message,
      JSON.stringify(input.payload ?? {}),
    ],
  );

  const row = result.rows[0]!;
  const event: ProjectProgressEvent = {
    eventId: Number(row.id),
    projectId: input.projectId,
    exportId: input.exportId ?? null,
    queueName: input.queueName,
    stage: input.stage,
    progressPercent: clampedProgress,
    message: input.message,
    payload: input.payload ?? {},
    createdAt: row.created_at.toISOString(),
  };

  await redis.publish(
    REDIS_CHANNELS.projectEvents(input.projectId),
    JSON.stringify(event),
  );

  return event;
}

export async function fetchProjectEventsAfter(
  pool: DbPool,
  projectId: string,
  afterEventId: number,
): Promise<ProjectProgressEvent[]> {
  const result = await pool.query<{
    id: string;
    project_id: string;
    export_id: string | null;
    queue_name: string;
    stage: ProjectStatus | ExportStatus;
    progress_percent: number;
    message: string;
    payload: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT
       id,
       project_id,
       export_id,
       queue_name,
       stage,
       progress_percent,
       message,
       payload,
       created_at
     FROM job_events
     WHERE project_id = $1
       AND id > $2
     ORDER BY id ASC
     LIMIT 200`,
    [projectId, afterEventId],
  );

  return result.rows.map((row) => ({
    eventId: Number(row.id),
    projectId: row.project_id,
    exportId: row.export_id,
    queueName: row.queue_name,
    stage: row.stage,
    progressPercent: row.progress_percent,
    message: row.message,
    payload: row.payload ?? {},
    createdAt: row.created_at.toISOString(),
  }));
}
