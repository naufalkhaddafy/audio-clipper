import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ExportFormat } from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import type { StorageService } from '../storage.js';
import { createRequireAuth } from '../plugins/auth.js';

interface ProjectMediaRow {
  id: string;
  user_id: string;
  mime_type: string;
  source_storage_key: string;
  peaks_storage_key: string | null;
}

interface ExportDownloadRow {
  id: string;
  project_id: string;
  user_id: string;
  format: ExportFormat;
  status: string;
  storage_key: string | null;
  render_settings: Record<string, unknown> | null;
}

const projectParams = z.object({ id: z.string().uuid() });
const exportParams = z.object({ id: z.string().uuid(), exportId: z.string().uuid() });

function exportContentType(format: ExportFormat): string {
  switch (format) {
    case 'wav':
      return 'audio/wav';
    case 'mp4':
      return 'video/mp4';
    case 'zip':
      return 'application/zip';
    default:
      return 'audio/mpeg';
  }
}

function safeFilename(name: string): string {
  return name.replace(/["\\\r\n]/g, '_').slice(0, 180) || 'download';
}

function exportFilename(row: ExportDownloadRow): string {
  const custom =
    typeof row.render_settings?.outputFilename === 'string'
      ? row.render_settings.outputFilename
      : null;
  if (custom) return safeFilename(custom);
  return row.format === 'zip'
    ? `highlight-clips-${row.id.slice(0, 8)}.zip`
    : `clip-${row.id.slice(0, 8)}.${row.format}`;
}

/**
 * Same-origin media proxy. Streams objects from the internal MinIO endpoint
 * through the API so browsers on the public domain never need a reachable
 * object-storage hostname. Supports HTTP Range for `<audio>` seeking.
 */
export function registerMediaRoutes(
  app: FastifyInstance,
  deps: {
    pool: DbPool;
    config: AppConfig;
    storage: StorageService;
  },
): void {
  const { pool, config, storage } = deps;
  const requireAuth = createRequireAuth(pool, config);

  const sendObject = async (
    reply: FastifyReply,
    range: string | undefined,
    key: string,
    headers: Record<string, string>,
    contentDisposition?: string,
  ): Promise<unknown> => {
    const object = await storage.getObjectStream({ key, range });
    if (!object) {
      return reply.code(404).send({ error: 'OBJECT_NOT_FOUND' });
    }

    for (const [header, value] of Object.entries(headers)) {
      reply.header(header, value);
    }
    reply.header('Accept-Ranges', 'bytes');
    if (object.contentLength !== null) {
      reply.header('Content-Length', String(object.contentLength));
    }
    if (object.contentRange) {
      reply.header('Content-Range', object.contentRange);
      reply.code(206);
    }
    if (contentDisposition) {
      reply.header('Content-Disposition', contentDisposition);
    }
    return reply.send(object.body);
  };

  // Original audio (Range-enabled) for the waveform editor / <audio>.
  app.get('/api/projects/:id/media/audio', { preHandler: requireAuth }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });

    const user = request.authUser!;
    const result = await pool.query<ProjectMediaRow>(
      `SELECT id, user_id, mime_type, source_storage_key, peaks_storage_key
       FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [params.data.id, user.id],
    );
    const project = result.rows[0];
    if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

    const range = typeof request.headers.range === 'string' ? request.headers.range : undefined;
    return sendObject(
      reply,
      range,
      project.source_storage_key,
      { 'Content-Type': project.mime_type || 'audio/mpeg' },
    );
  });

  // Pre-computed waveform peaks JSON.
  app.get('/api/projects/:id/media/peaks', { preHandler: requireAuth }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });

    const user = request.authUser!;
    const result = await pool.query<ProjectMediaRow>(
      `SELECT id, user_id, mime_type, source_storage_key, peaks_storage_key
       FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [params.data.id, user.id],
    );
    const project = result.rows[0];
    if (!project || !project.peaks_storage_key) {
      return reply.code(404).send({ error: 'PEAKS_NOT_FOUND' });
    }

    return sendObject(reply, undefined, project.peaks_storage_key, {
      'Content-Type': 'application/json',
    });
  });

  // Export download (MP3/WAV/MP4/ZIP) as an attachment.
  app.get(
    '/api/projects/:id/exports/:exportId/download',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = exportParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'INVALID_PARAMS' });

      const user = request.authUser!;
      const result = await pool.query<ExportDownloadRow>(
        `SELECT e.id, e.project_id, e.user_id, e.format, e.status, e.storage_key, e.render_settings
         FROM exports e
         WHERE e.id = $1 AND e.project_id = $2 AND e.user_id = $3
         LIMIT 1`,
        [params.data.exportId, params.data.id, user.id],
      );
      const row = result.rows[0];
      if (!row) return reply.code(404).send({ error: 'EXPORT_NOT_FOUND' });
      if (row.status !== 'READY' || !row.storage_key) {
        return reply.code(409).send({ error: 'EXPORT_NOT_READY' });
      }

      const range = typeof request.headers.range === 'string' ? request.headers.range : undefined;
      return sendObject(
        reply,
        range,
        row.storage_key,
        { 'Content-Type': exportContentType(row.format) },
        `attachment; filename="${exportFilename(row)}"`,
      );
    },
  );
}
