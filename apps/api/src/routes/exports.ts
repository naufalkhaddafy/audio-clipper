import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  EXPORT_DEFAULTS,
  QUEUE_NAMES,
  VIDEO_EXPORT_DEFAULTS,
  type ExportDTO,
  type ExportFormat,
  type ExportStatus,
  type ExportType,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import type { RedisResources } from '../redis.js';
import type { StorageService } from '../storage.js';
import { createRequireAuth } from '../plugins/auth.js';
import { recordAndPublishEvent } from '../services/events.js';

interface ExportRow {
  id: string;
  project_id: string;
  highlight_id: string | null;
  user_id: string;
  export_type: ExportType;
  format: ExportFormat;
  status: ExportStatus;
  progress_percent: number;
  storage_key: string | null;
  file_size_bytes: string | null;
  duration_seconds: string | null;
  render_settings: Record<string, unknown>;
  error_message: string | null;
  expires_at: Date;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const projectIdParams = z.object({
  id: z.string().uuid(),
});

const exportIdParams = z.object({
  id: z.string().uuid(),
  exportId: z.string().uuid(),
});

const createExportBody = z.discriminatedUnion('exportType', [
  z.object({
    exportType: z.literal('single'),
    highlightId: z.string().uuid(),
    format: z.enum(['mp3', 'wav', 'mp4']).default('mp3'),
  }),
  z.object({
    exportType: z.literal('batch_zip'),
    clipFormat: z.enum(['mp3', 'wav']).default('mp3'),
    highlightIds: z.array(z.string().uuid()).min(1).max(20).optional(),
  }),
]);

function buildDownloadFilename(row: ExportRow): string {
  const custom =
    typeof row.render_settings?.outputFilename === 'string'
      ? row.render_settings.outputFilename
      : null;
  if (custom) return custom;
  return row.export_type === 'batch_zip'
    ? `highlight-clips-${row.id.slice(0, 8)}.zip`
    : `clip-${row.id.slice(0, 8)}.${row.format}`;
}

function getContentType(format: ExportFormat): string {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'zip':
      return 'application/zip';
    case 'mp4':
      return 'video/mp4';
  }
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'highlight'
  );
}

async function mapExportRow(
  row: ExportRow,
  _storage: StorageService,
  _config: AppConfig,
): Promise<ExportDTO> {
  const downloadFilename = buildDownloadFilename(row);
  // Same-origin proxy download (works on public domains without exposing storage).
  const downloadUrl =
    row.status === 'READY' && row.storage_key
      ? `/api/projects/${row.project_id}/exports/${row.id}/download`
      : null;

  return {
    id: row.id,
    projectId: row.project_id,
    highlightId: row.highlight_id,
    exportType: row.export_type,
    format: row.format,
    status: row.status,
    progressPercent: row.progress_percent,
    fileSizeBytes: row.file_size_bytes !== null ? Number(row.file_size_bytes) : null,
    durationSeconds: row.duration_seconds !== null ? Number(row.duration_seconds) : null,
    downloadUrl,
    downloadFilename,
    errorMessage: row.error_message,
    renderSettings: row.render_settings ?? {},
    expiresAt: row.expires_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function registerExportRoutes(
  app: FastifyInstance,
  deps: {
    pool: DbPool;
    config: AppConfig;
    redis: RedisResources;
    storage: StorageService;
  },
): void {
  const { pool, config, redis, storage } = deps;
  const requireAuth = createRequireAuth(pool, config);

  /**
   * 1) Enqueue an on-demand single clip (MP3/WAV) or batch ZIP export
   *    onto the dedicated fast queue (`queue:export`).
   */
  app.post(
    '/api/projects/:id/exports',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = projectIdParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const body = createExportBody.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          details: body.error.flatten().fieldErrors,
        });
      }

      const user = request.authUser!;
      const projectId = params.data.id;

      const projectResult = await pool.query<{
        id: string;
        title: string;
        status: string;
        source_storage_key: string;
      }>(
        `SELECT id, title, status, source_storage_key
         FROM projects
         WHERE id = $1 AND user_id = $2
         LIMIT 1`,
        [projectId, user.id],
      );

      const project = projectResult.rows[0];
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }

      if (project.status !== 'READY') {
        return reply.code(409).send({
          error: 'PROJECT_NOT_READY',
          message: 'Proyek belum selesai diproses. Tunggu hingga status READY sebelum mengekspor.',
        });
      }

      const exportId = randomUUID();
      const expiresAt = new Date(Date.now() + config.RETENTION_DAYS * 24 * 60 * 60 * 1000);

      let format: ExportFormat;
      let highlightId: string | null = null;
      let targetHighlightIds: string[] = [];
      let renderSettings: Record<string, unknown>;

      if (body.data.exportType === 'single') {
        const hlResult = await pool.query<{
          id: string;
          rank: number;
          title: string;
          user_start_sec: string;
          user_end_sec: string;
        }>(
          `SELECT id, rank, title, user_start_sec, user_end_sec
           FROM highlights
           WHERE id = $1 AND project_id = $2
           LIMIT 1`,
          [body.data.highlightId, projectId],
        );

        const hl = hlResult.rows[0];
        if (!hl) {
          return reply.code(404).send({ error: 'HIGHLIGHT_NOT_FOUND' });
        }

        format = body.data.format;
        highlightId = hl.id;
        targetHighlightIds = [hl.id];
        renderSettings = {
          clipFormat: format,
          targetLufs: EXPORT_DEFAULTS.TARGET_LUFS,
          truePeakDb: EXPORT_DEFAULTS.TRUE_PEAK_DB,
          lra: EXPORT_DEFAULTS.LRA,
          fadeMs: EXPORT_DEFAULTS.FADE_MS,
          ...(format === 'mp4'
            ? {
                width: VIDEO_EXPORT_DEFAULTS.WIDTH,
                height: VIDEO_EXPORT_DEFAULTS.HEIGHT,
                fps: VIDEO_EXPORT_DEFAULTS.FPS,
                captions: true,
              }
            : {}),
          label: `#${hl.rank} ${hl.title}`,
          startSec: Number(hl.user_start_sec),
          endSec: Number(hl.user_end_sec),
          outputFilename: `${String(hl.rank).padStart(2, '0')}_${slugify(hl.title)}.${format}`,
        };
      } else {
        const requestedIds = body.data.highlightIds;
        const hlResult = requestedIds
          ? await pool.query<{
              id: string;
              rank: number;
              title: string;
            }>(
              `SELECT id, rank, title
               FROM highlights
               WHERE project_id = $1 AND id = ANY($2::uuid[])
               ORDER BY rank ASC`,
              [projectId, requestedIds],
            )
          : await pool.query<{
              id: string;
              rank: number;
              title: string;
            }>(
              `SELECT id, rank, title
               FROM highlights
               WHERE project_id = $1 AND is_selected = TRUE
               ORDER BY rank ASC`,
              [projectId],
            );

        if (hlResult.rows.length === 0) {
          return reply.code(400).send({
            error: 'NO_HIGHLIGHTS_SELECTED',
            message: 'Pilih minimal 1 highlight untuk diekspor sebagai ZIP.',
          });
        }

        format = 'zip';
        targetHighlightIds = hlResult.rows.map((h) => h.id);
        renderSettings = {
          clipFormat: body.data.clipFormat,
          clipCount: hlResult.rows.length,
          highlightIds: targetHighlightIds,
          targetLufs: EXPORT_DEFAULTS.TARGET_LUFS,
          truePeakDb: EXPORT_DEFAULTS.TRUE_PEAK_DB,
          lra: EXPORT_DEFAULTS.LRA,
          fadeMs: EXPORT_DEFAULTS.FADE_MS,
          label: `Batch ZIP (${hlResult.rows.length} klip ${body.data.clipFormat.toUpperCase()})`,
          outputFilename: `${slugify(project.title)}_highlights_${body.data.clipFormat}.zip`,
        };
      }

      const insertResult = await pool.query<ExportRow>(
        `INSERT INTO exports (
           id,
           project_id,
           highlight_id,
           user_id,
           export_type,
           format,
           status,
           progress_percent,
           render_settings,
           expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'QUEUED', 0, $7::jsonb, $8)
         RETURNING *`,
        [
          exportId,
          projectId,
          highlightId,
          user.id,
          body.data.exportType,
          format,
          JSON.stringify(renderSettings),
          expiresAt,
        ],
      );

      const createdRow = insertResult.rows[0]!;

      await redis.exportQueue.add(
        'export-clips',
        {
          exportId,
          projectId,
          userId: user.id,
          exportType: body.data.exportType,
          format,
          highlightIds: targetHighlightIds,
        },
        {
          jobId: `export-${exportId}`,
        },
      );

      await recordAndPublishEvent(pool, redis.commandClient, {
        projectId,
        exportId,
        queueName: QUEUE_NAMES.EXPORT,
        stage: 'QUEUED',
        progressPercent: 0,
        message: `Ekspor ${String(renderSettings.label)} masuk ke antrean cepat.`,
      });

      const dto = await mapExportRow(createdRow, storage, config);
      return reply.code(202).send({ export: dto });
    },
  );

  /**
   * 2) List recent exports for a project with fresh Presigned GET download URLs.
   */
  app.get(
    '/api/projects/:id/exports',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = projectIdParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const user = request.authUser!;
      const result = await pool.query<ExportRow>(
        `SELECT e.*
         FROM exports e
         INNER JOIN projects p ON p.id = e.project_id
         WHERE e.project_id = $1
           AND p.user_id = $2
           AND e.status <> 'EXPIRED'
         ORDER BY e.created_at DESC
         LIMIT 20`,
        [params.data.id, user.id],
      );

      const exportsList = await Promise.all(
        result.rows.map((row) => mapExportRow(row, storage, config)),
      );

      return reply.send({ exports: exportsList });
    },
  );

  /**
   * 3) Get a single export status + fresh Presigned GET URL when READY.
   */
  app.get(
    '/api/projects/:id/exports/:exportId',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = exportIdParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PARAMS' });
      }

      const user = request.authUser!;
      const result = await pool.query<ExportRow>(
        `SELECT e.*
         FROM exports e
         INNER JOIN projects p ON p.id = e.project_id
         WHERE e.id = $1
           AND e.project_id = $2
           AND p.user_id = $3
         LIMIT 1`,
        [params.data.exportId, params.data.id, user.id],
      );

      const row = result.rows[0];
      if (!row) {
        return reply.code(404).send({ error: 'EXPORT_NOT_FOUND' });
      }

      return reply.send({
        export: await mapExportRow(row, storage, config),
      });
    },
  );
}
