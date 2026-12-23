import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AdminExportDTO,
  AdminOverviewDTO,
  AdminProjectDTO,
  AdminUserDTO,
  AsrProviderType,
  AsrSelectionMode,
  ExportFormat,
  ExportStatus,
  ExportType,
  ProjectLanguage,
  ProjectStatus,
  UserRole,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import type { RedisResources } from '../redis.js';
import type { StorageService } from '../storage.js';
import { createRequireAdmin } from '../plugins/auth.js';

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

const updateRoleBodySchema = z.object({
  role: z.enum(['user', 'admin']),
});

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    pool: DbPool;
    config: AppConfig;
    redis: RedisResources;
    storage: StorageService;
  },
): void {
  const { pool, config, redis, storage } = deps;
  const requireAdmin = createRequireAdmin(pool, config);

  /**
   * GET /api/admin/overview — Aggregated KPIs + live BullMQ dual-queue metrics.
   */
  app.get('/api/admin/overview', { preHandler: requireAdmin }, async (_request, reply) => {
    const [usersRes, projStatusRes, exportsRes, analyzeCounts, exportCounts] =
      await Promise.all([
        pool.query<{ total: string; admins: string; byok_ready: string }>(
          `SELECT
             COUNT(*)::text AS total,
             COUNT(*) FILTER (WHERE u.role = 'admin')::text AS admins,
             COUNT(*) FILTER (
               WHERE a.llm_api_key_enc IS NOT NULL AND a.llm_api_key_enc <> ''
                 AND (
                   (a.asr_selection = 'faster-whisper' AND COALESCE(s.allow_self_hosted_asr, FALSE) = TRUE)
                   OR (
                     COALESCE(a.asr_selection, 'external') <> 'faster-whisper'
                     AND a.asr_api_key_enc IS NOT NULL AND a.asr_api_key_enc <> ''
                   )
                 )
             )::text AS byok_ready
           FROM users u
           LEFT JOIN user_ai_settings a ON a.user_id = u.id
           LEFT JOIN system_ai_settings s ON s.id = 1
           WHERE u.is_guest = FALSE`,
        ),
        pool.query<{ status: string; count: string; bytes: string }>(
          `SELECT
             status::text AS status,
             COUNT(*)::text AS count,
             COALESCE(SUM(file_size_bytes), 0)::text AS bytes
           FROM projects
           GROUP BY status`,
        ),
        pool.query<{
          total: string;
          ready: string;
          failed: string;
          bytes: string;
        }>(
          `SELECT
             COUNT(*)::text AS total,
             COUNT(*) FILTER (WHERE status = 'READY')::text AS ready,
             COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed,
             COALESCE(SUM(file_size_bytes), 0)::text AS bytes
           FROM exports`,
        ),
        redis.analyzeQueue.getJobCounts(
          'waiting',
          'active',
          'delayed',
          'completed',
          'failed',
        ),
        redis.exportQueue.getJobCounts(
          'waiting',
          'active',
          'delayed',
          'completed',
          'failed',
        ),
      ]);

    const byStatus: Record<string, number> = {};
    let totalProjects = 0;
    let projectStorageBytes = 0;

    for (const row of projStatusRes.rows) {
      const cnt = Number(row.count);
      byStatus[row.status] = cnt;
      totalProjects += cnt;
      projectStorageBytes += Number(row.bytes);
    }

    const uRow = usersRes.rows[0]!;
    const eRow = exportsRes.rows[0]!;

    const overview: AdminOverviewDTO = {
      users: {
        total: Number(uRow.total),
        admins: Number(uRow.admins),
        byokReady: Number(uRow.byok_ready),
      },
      projects: {
        total: totalProjects,
        storageBytes: projectStorageBytes,
        byStatus,
      },
      exports: {
        total: Number(eRow.total),
        ready: Number(eRow.ready),
        failed: Number(eRow.failed),
        storageBytes: Number(eRow.bytes),
      },
      queues: {
        analyze: {
          waiting: analyzeCounts.waiting ?? 0,
          active: analyzeCounts.active ?? 0,
          delayed: analyzeCounts.delayed ?? 0,
          completed: analyzeCounts.completed ?? 0,
          failed: analyzeCounts.failed ?? 0,
        },
        export: {
          waiting: exportCounts.waiting ?? 0,
          active: exportCounts.active ?? 0,
          delayed: exportCounts.delayed ?? 0,
          completed: exportCounts.completed ?? 0,
          failed: exportCounts.failed ?? 0,
        },
      },
    };

    return reply.send({ overview });
  });

  /**
   * GET /api/admin/users — Lists all users with BYOK status (no plaintext keys ever).
   */
  app.get('/api/admin/users', { preHandler: requireAdmin }, async (_request, reply) => {
    const result = await pool.query<{
      id: string;
      email: string | null;
      display_name: string | null;
      role: UserRole;
      asr_selection: string | null;
      asr_provider: string | null;
      has_asr_key: boolean;
      has_llm_key: boolean;
      asr_model: string | null;
      llm_model: string | null;
      asr_verified_at: Date | null;
      llm_verified_at: Date | null;
      allow_self_hosted_asr: boolean | null;
      faster_whisper_model: string | null;
      project_count: string;
      export_count: string;
      storage_bytes: string;
      created_at: Date;
    }>(
      `SELECT
         u.id,
         u.email,
         u.display_name,
         u.role,
         a.asr_selection,
         a.asr_provider,
         COALESCE(a.asr_api_key_enc IS NOT NULL AND a.asr_api_key_enc <> '', FALSE) AS has_asr_key,
         COALESCE(a.llm_api_key_enc IS NOT NULL AND a.llm_api_key_enc <> '', FALSE) AS has_llm_key,
         a.asr_model,
         a.llm_model,
         a.asr_verified_at,
         a.llm_verified_at,
         s.allow_self_hosted_asr,
         s.faster_whisper_model,
         (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.id)::text AS project_count,
         (SELECT COUNT(*) FROM exports e WHERE e.user_id = u.id)::text AS export_count,
         (SELECT COALESCE(SUM(p.file_size_bytes), 0) FROM projects p WHERE p.user_id = u.id)::text AS storage_bytes,
         u.created_at
       FROM users u
       LEFT JOIN user_ai_settings a ON a.user_id = u.id
       LEFT JOIN system_ai_settings s ON s.id = 1
       WHERE u.is_guest = FALSE
       ORDER BY u.created_at DESC
       LIMIT 200`,
    );

    const users: AdminUserDTO[] = result.rows.map((row) => {
      const asrSelection: AsrSelectionMode =
        row.asr_selection === 'faster-whisper' ? 'faster-whisper' : 'external';
      const activeAsrProvider: AsrProviderType =
        asrSelection === 'faster-whisper'
          ? 'faster-whisper'
          : row.asr_provider === 'elevenlabs'
            ? 'elevenlabs'
            : row.asr_provider === 'openai-compatible'
              ? 'openai-compatible'
              : 'groq';
      const asrReady =
        asrSelection === 'faster-whisper'
          ? Boolean(row.allow_self_hosted_asr)
          : row.has_asr_key;
      const activeAsrModel =
        asrSelection === 'faster-whisper'
          ? row.faster_whisper_model ?? config.FASTER_WHISPER_MODEL
          : row.has_asr_key
            ? row.asr_model
            : null;

      return {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        role: row.role,
        asrSelection,
        activeAsrProvider,
        activeAsrModel,
        asrReady,
        aiReady: asrReady && row.has_llm_key,
        hasAsrKey: row.has_asr_key,
        hasLlmKey: row.has_llm_key,
        asrModel: row.asr_model,
        llmModel: row.llm_model,
        asrVerifiedAt: row.asr_verified_at ? row.asr_verified_at.toISOString() : null,
        llmVerifiedAt: row.llm_verified_at ? row.llm_verified_at.toISOString() : null,
        projectCount: Number(row.project_count),
        exportCount: Number(row.export_count),
        storageBytes: Number(row.storage_bytes),
        createdAt: row.created_at.toISOString(),
      };
    });

    return reply.send({ users });
  });

  /**
   * PATCH /api/admin/users/:id/role — Promote or demote a user account.
   */
  app.patch(
    '/api/admin/users/:id/role',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_USER_ID' });
      }

      const body = updateRoleBodySchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'INVALID_ROLE' });
      }

      if (params.data.id === request.authUser!.id && body.data.role !== 'admin') {
        return reply.code(400).send({
          error: 'SELF_DEMOTION_BLOCKED',
          message: 'Anda tidak dapat menurunkan role akun Anda sendiri.',
        });
      }

      const result = await pool.query<{ id: string; role: UserRole }>(
        `UPDATE users SET role = $1 WHERE id = $2 AND is_guest = FALSE RETURNING id, role`,
        [body.data.role, params.data.id],
      );

      if (result.rows.length === 0) {
        return reply.code(404).send({ error: 'USER_NOT_FOUND' });
      }

      return reply.send({ user: result.rows[0] });
    },
  );

  /**
   * DELETE /api/admin/users/:id — Delete user account and purge all associated S3 objects.
   */
  app.delete(
    '/api/admin/users/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_USER_ID' });
      }

      if (params.data.id === request.authUser!.id) {
        return reply.code(400).send({
          error: 'SELF_DELETE_BLOCKED',
          message: 'Anda tidak dapat menghapus akun admin Anda sendiri.',
        });
      }

      const [projKeys, expKeys] = await Promise.all([
        pool.query<{
          source_storage_key: string | null;
          asr_storage_key: string | null;
          peaks_storage_key: string | null;
        }>(
          `SELECT source_storage_key, asr_storage_key, peaks_storage_key
           FROM projects WHERE user_id = $1`,
          [params.data.id],
        ),
        pool.query<{ storage_key: string | null }>(
          `SELECT storage_key FROM exports WHERE user_id = $1 AND storage_key IS NOT NULL`,
          [params.data.id],
        ),
      ]);

      const keysToDelete: string[] = [];
      for (const p of projKeys.rows) {
        if (p.source_storage_key) keysToDelete.push(p.source_storage_key);
        if (p.asr_storage_key) keysToDelete.push(p.asr_storage_key);
        if (p.peaks_storage_key) keysToDelete.push(p.peaks_storage_key);
      }
      for (const e of expKeys.rows) {
        if (e.storage_key) keysToDelete.push(e.storage_key);
      }

      await storage.deleteObjects(keysToDelete);
      const del = await pool.query(`DELETE FROM users WHERE id = $1`, [params.data.id]);
      if (del.rowCount === 0) {
        return reply.code(404).send({ error: 'USER_NOT_FOUND' });
      }

      return reply.code(204).send();
    },
  );

  /**
   * GET /api/admin/projects — Lists projects across all users.
   */
  app.get('/api/admin/projects', { preHandler: requireAdmin }, async (_request, reply) => {
    const result = await pool.query<{
      id: string;
      title: string;
      original_filename: string;
      owner_email: string | null;
      owner_name: string | null;
      status: ProjectStatus;
      progress_percent: number;
      file_size_bytes: string;
      duration_seconds: string | null;
      language: ProjectLanguage;
      highlight_count: string;
      error_message: string | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT
         p.id,
         p.title,
         p.original_filename,
         u.email AS owner_email,
         u.display_name AS owner_name,
         p.status,
         p.progress_percent,
         p.file_size_bytes,
         p.duration_seconds,
         p.language,
         COUNT(h.id)::text AS highlight_count,
         p.error_message,
         p.created_at,
         p.updated_at
       FROM projects p
       INNER JOIN users u ON u.id = p.user_id
       LEFT JOIN highlights h ON h.project_id = p.id
       GROUP BY p.id, u.email, u.display_name
       ORDER BY p.created_at DESC
       LIMIT 100`,
    );

    const projects: AdminProjectDTO[] = result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      originalFilename: row.original_filename,
      ownerEmail: row.owner_email,
      ownerName: row.owner_name,
      status: row.status,
      progressPercent: row.progress_percent,
      fileSizeBytes: Number(row.file_size_bytes),
      durationSeconds: row.duration_seconds !== null ? Number(row.duration_seconds) : null,
      language: row.language,
      highlightCount: Number(row.highlight_count),
      errorMessage: row.error_message,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));

    return reply.send({ projects });
  });

  /**
   * DELETE /api/admin/projects/:id — Force-delete any project and purge S3 objects.
   */
  app.delete(
    '/api/admin/projects/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const projRes = await pool.query<{
        source_storage_key: string | null;
        asr_storage_key: string | null;
        peaks_storage_key: string | null;
      }>(
        `SELECT source_storage_key, asr_storage_key, peaks_storage_key
         FROM projects WHERE id = $1 LIMIT 1`,
        [params.data.id],
      );

      const proj = projRes.rows[0];
      if (!proj) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }

      const expRes = await pool.query<{ storage_key: string | null }>(
        `SELECT storage_key FROM exports WHERE project_id = $1 AND storage_key IS NOT NULL`,
        [params.data.id],
      );

      const keys = [
        proj.source_storage_key ?? '',
        proj.asr_storage_key ?? '',
        proj.peaks_storage_key ?? '',
        ...expRes.rows.map((r) => r.storage_key ?? ''),
      ].filter(Boolean);

      await storage.deleteObjects(keys);
      await pool.query(`DELETE FROM projects WHERE id = $1`, [params.data.id]);

      return reply.code(204).send();
    },
  );

  /**
   * GET /api/admin/exports — Recent export jobs across all users.
   */
  app.get('/api/admin/exports', { preHandler: requireAdmin }, async (_request, reply) => {
    const result = await pool.query<{
      id: string;
      project_id: string;
      project_title: string;
      owner_email: string | null;
      export_type: ExportType;
      format: ExportFormat;
      status: ExportStatus;
      file_size_bytes: string | null;
      error_message: string | null;
      created_at: Date;
      completed_at: Date | null;
    }>(
      `SELECT
         e.id,
         e.project_id,
         p.title AS project_title,
         u.email AS owner_email,
         e.export_type,
         e.format,
         e.status,
         e.file_size_bytes,
         e.error_message,
         e.created_at,
         e.completed_at
       FROM exports e
       INNER JOIN projects p ON p.id = e.project_id
       INNER JOIN users u ON u.id = e.user_id
       ORDER BY e.created_at DESC
       LIMIT 100`,
    );

    const exportsList: AdminExportDTO[] = result.rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      projectTitle: row.project_title,
      ownerEmail: row.owner_email,
      exportType: row.export_type,
      format: row.format,
      status: row.status,
      fileSizeBytes: row.file_size_bytes !== null ? Number(row.file_size_bytes) : null,
      errorMessage: row.error_message,
      createdAt: row.created_at.toISOString(),
      completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    }));

    return reply.send({ exports: exportsList });
  });
}
