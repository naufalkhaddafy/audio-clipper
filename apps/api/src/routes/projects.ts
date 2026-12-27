import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ALLOWED_AUDIO_EXTENSIONS,
  ALLOWED_AUDIO_MIME_TYPES,
  MEDIA_LIMITS,
  QUEUE_NAMES,
  STORAGE_KEYS,
  checkRemoteMediaUrl,
  type AsrProviderSnapshot,
  type CreateProjectResponseDTO,
  type HighlightDTO,
  type ProjectDTO,
  type ProjectLanguage,
  type ProjectProgressEvent,
  type ProjectStatus,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import type { RedisResources } from '../redis.js';
import type { StorageService } from '../storage.js';
import { createRequireAuth } from '../plugins/auth.js';
import { fetchProjectEventsAfter, recordAndPublishEvent } from '../services/events.js';

interface ProjectRow {
  id: string;
  user_id: string;
  title: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: string;
  duration_seconds: string | null;
  language: ProjectLanguage;
  target_clip_min_sec: number;
  target_clip_max_sec: number;
  status: ProjectStatus;
  progress_percent: number;
  status_message: string | null;
  error_code: string | null;
  error_message: string | null;
  source_storage_key: string;
  asr_storage_key: string | null;
  peaks_storage_key: string | null;
  waveform_metadata: Record<string, unknown>;
  expires_at: Date;
  processed_at: Date | null;
  has_transcript?: boolean;
  source_url?: string | null;
  source_kind?: 'upload' | 'url';
  created_at: Date;
  updated_at: Date;
}

interface HighlightRow {
  id: string;
  project_id: string;
  rank: number;
  start_segment_id: string;
  end_segment_id: string;
  title: string;
  summary: string;
  virality_score: number;
  reasoning: string;
  transcript_excerpt: string;
  raw_start_sec: string;
  raw_end_sec: string;
  snapped_start_sec: string;
  snapped_end_sec: string;
  user_start_sec: string;
  user_end_sec: string;
  is_selected: boolean;
  updated_at: Date;
}

function mapProjectRow(row: ProjectRow): ProjectDTO {
  return {
    id: row.id,
    title: row.title,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes),
    durationSeconds: row.duration_seconds !== null ? Number(row.duration_seconds) : null,
    language: row.language,
    targetClipMinSec: row.target_clip_min_sec,
    targetClipMaxSec: row.target_clip_max_sec,
    status: row.status,
    progressPercent: row.progress_percent,
    statusMessage: row.status_message,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    expiresAt: row.expires_at.toISOString(),
    processedAt: row.processed_at ? row.processed_at.toISOString() : null,
    hasTranscript: row.has_transcript,
    sourceKind: row.source_kind ?? 'upload',
    sourceUrl: row.source_url ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapHighlightRow(row: HighlightRow): HighlightDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    rank: row.rank,
    startSegmentId: row.start_segment_id,
    endSegmentId: row.end_segment_id,
    title: row.title,
    summary: row.summary,
    viralityScore: row.virality_score,
    reasoning: row.reasoning,
    transcriptExcerpt: row.transcript_excerpt,
    rawStartSec: Number(row.raw_start_sec),
    rawEndSec: Number(row.raw_end_sec),
    snappedStartSec: Number(row.snapped_start_sec),
    snappedEndSec: Number(row.snapped_end_sec),
    userStartSec: Number(row.user_start_sec),
    userEndSec: Number(row.user_end_sec),
    isSelected: row.is_selected,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function buildAsrSnapshot(
  pool: DbPool,
  config: AppConfig,
  user: { id: string; asrSelection: 'external' | 'faster-whisper' },
  language: ProjectLanguage,
): Promise<AsrProviderSnapshot> {
  if (user.asrSelection === 'faster-whisper') {
    const sysRes = await pool.query<{ faster_whisper_model: string }>(
      `SELECT faster_whisper_model FROM system_ai_settings WHERE id = 1 LIMIT 1`,
    );
    return {
      selection: 'faster-whisper',
      provider: 'faster-whisper',
      model: sysRes.rows[0]?.faster_whisper_model ?? config.FASTER_WHISPER_MODEL,
      languageMode: language,
    };
  }

  const userAiRes = await pool.query<{ asr_provider: string; asr_model: string }>(
    `SELECT asr_provider, asr_model FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
    [user.id],
  );
  const uAi = userAiRes.rows[0];
  return {
    selection: 'external',
    provider:
      uAi?.asr_provider === 'elevenlabs'
        ? 'elevenlabs'
        : uAi?.asr_provider === 'openai-compatible'
          ? 'openai-compatible'
          : 'groq',
    model: uAi?.asr_model ?? 'whisper-large-v3-turbo',
    languageMode: language,
  };
}

function deriveTitleFromUrl(input: URL): string {
  const last = input.pathname.split('/').filter(Boolean).pop() ?? '';
  const cleaned = decodeURIComponent(last)
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return (cleaned || input.hostname).slice(0, 160);
}

const createProjectFromUrlSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
    title: z.string().trim().min(1).max(160).optional(),
    language: z.enum(['id', 'en', 'ar', 'auto', 'mixed']).default('auto'),
    targetClipMinSec: z
      .number()
      .int()
      .min(MEDIA_LIMITS.MIN_CLIP_DURATION_SECONDS)
      .max(MEDIA_LIMITS.MAX_CLIP_DURATION_SECONDS)
      .default(MEDIA_LIMITS.DEFAULT_CLIP_MIN_SECONDS),
    targetClipMaxSec: z
      .number()
      .int()
      .min(MEDIA_LIMITS.MIN_CLIP_DURATION_SECONDS)
      .max(MEDIA_LIMITS.MAX_CLIP_DURATION_SECONDS)
      .default(MEDIA_LIMITS.DEFAULT_CLIP_MAX_SECONDS),
  })
  .superRefine((data, ctx) => {
    if (data.targetClipMaxSec < data.targetClipMinSec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetClipMaxSec'],
        message: 'targetClipMaxSec must be greater than or equal to targetClipMinSec.',
      });
    }
  });

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

const highlightParamsSchema = z.object({
  id: z.string().uuid(),
  highlightId: z.string().uuid(),
});

const createProjectSchema = (config: AppConfig) =>
  z
    .object({
      title: z.string().trim().min(1).max(160).optional(),
      filename: z.string().trim().min(1).max(255),
      mimeType: z.string().trim().toLowerCase(),
      fileSizeBytes: z.number().int().positive().max(config.MAX_UPLOAD_BYTES),
      durationSeconds: z
        .number()
        .positive()
        .max(config.MAX_DURATION_SECONDS)
        .optional(),
      language: z.enum(['id', 'en', 'ar', 'auto', 'mixed']).default('auto'),
      targetClipMinSec: z
        .number()
        .int()
        .min(MEDIA_LIMITS.MIN_CLIP_DURATION_SECONDS)
        .max(MEDIA_LIMITS.MAX_CLIP_DURATION_SECONDS)
        .default(MEDIA_LIMITS.DEFAULT_CLIP_MIN_SECONDS),
      targetClipMaxSec: z
        .number()
        .int()
        .min(MEDIA_LIMITS.MIN_CLIP_DURATION_SECONDS)
        .max(MEDIA_LIMITS.MAX_CLIP_DURATION_SECONDS)
        .default(MEDIA_LIMITS.DEFAULT_CLIP_MAX_SECONDS),
    })
    .superRefine((data, ctx) => {
      const ext = path.extname(data.filename).toLowerCase();
      if (!(ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['filename'],
          message: `Unsupported file extension '${ext}'. Allowed: ${ALLOWED_AUDIO_EXTENSIONS.join(', ')}`,
        });
      }

      if (!(ALLOWED_AUDIO_MIME_TYPES as readonly string[]).includes(data.mimeType)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['mimeType'],
          message: `Unsupported MIME type '${data.mimeType}'.`,
        });
      }

      if (data.targetClipMaxSec < data.targetClipMinSec) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['targetClipMaxSec'],
          message: 'targetClipMaxSec must be greater than or equal to targetClipMinSec.',
        });
      }
    });

const confirmUploadSchema = z
  .object({
    durationSeconds: z.number().positive().optional(),
  })
  .optional();

const updateHighlightSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    userStartSec: z.number().min(0).optional(),
    userEndSec: z.number().positive().optional(),
    isSelected: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.userStartSec !== undefined ||
      v.userEndSec !== undefined ||
      v.isSelected !== undefined,
    { message: 'At least one field must be provided.' },
  );

export function registerProjectRoutes(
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
  const projectBodySchema = createProjectSchema(config);

  /**
   * 1) Create a project and return a Presigned PUT URL for direct browser upload.
   *    Zero upload bandwidth passes through the API server.
   */
  app.post('/api/projects', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = projectBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const user = request.authUser!;

    // Enforce ASR + LLM readiness based on the user's selected ASR source.
    if (!user.aiReady) {
      return reply.code(422).send({
        error: 'AI_KEY_REQUIRED',
        message:
          user.asrSelection === 'faster-whisper'
            ? 'Harap lengkapi API key LLM BYOK (dan pastikan Self-Hosted Faster-Whisper aktif) sebelum mengunggah audio.'
            : 'Harap lengkapi API key ASR dan LLM di halaman Pengaturan Kunci AI sebelum mengunggah audio.',
      });
    }

    const data = parsed.data;
    const projectId = randomUUID();
    const ext = path.extname(data.filename).toLowerCase();
    const title = data.title ?? path.basename(data.filename, ext).slice(0, 160);
    const sourceKey = STORAGE_KEYS.sourceAudio(projectId, ext);
    const expiresAt = new Date(Date.now() + config.RETENTION_DAYS * 24 * 60 * 60 * 1000);

    // Snapshot non-secret ASR provider choice so queued/retrying jobs stay pinned.
    const asrSnapshot = await buildAsrSnapshot(pool, config, user, data.language);

    const insertResult = await pool.query<ProjectRow>(
      `INSERT INTO projects (
         id,
         user_id,
         title,
         original_filename,
         mime_type,
         file_size_bytes,
         duration_seconds,
         language,
         target_clip_min_sec,
         target_clip_max_sec,
         status,
         progress_percent,
         status_message,
         source_storage_key,
         asr_provider_snapshot,
         expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'UPLOADING', 0, $11, $12, $13::jsonb, $14)
       RETURNING *`,
      [
        projectId,
        user.id,
        title,
        data.filename,
        data.mimeType,
        data.fileSizeBytes,
        data.durationSeconds ?? null,
        data.language,
        data.targetClipMinSec,
        data.targetClipMaxSec,
        'Menunggu unggahan file audio langsung ke storage.',
        sourceKey,
        JSON.stringify(asrSnapshot),
        expiresAt,
      ],
    );

    const row = insertResult.rows[0]!;
    const uploadUrl = `/api/projects/${projectId}/upload`;

    await recordAndPublishEvent(pool, redis.commandClient, {
      projectId,
      queueName: QUEUE_NAMES.ANALYZE,
      stage: 'UPLOADING',
      progressPercent: 0,
      message: 'Proyek dibuat. Menunggu unggahan file audio.',
    });

    const response: CreateProjectResponseDTO = {
      project: mapProjectRow(row),
      upload: {
        method: 'PUT',
        url: uploadUrl,
        headers: {
          'Content-Type': data.mimeType,
        },
        storageKey: sourceKey,
      },
    };

    return reply.code(201).send(response);
  });

  /**
   * 1b) Create a project by importing audio from a remote URL (yt-dlp).
   *     The worker downloads the media, re-uploads the original to storage, then
   *     runs the normal ASR -> LLM -> snap pipeline.
   */
  app.post('/api/projects/from-url', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = createProjectFromUrlSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const user = request.authUser!;
    if (!user.aiReady) {
      return reply.code(422).send({
        error: 'AI_KEY_REQUIRED',
        message:
          'Harap lengkapi API key ASR dan LLM di halaman Pengaturan Kunci AI sebelum mengimpor dari URL.',
      });
    }

    const checked = checkRemoteMediaUrl(parsed.data.url);
    if (!checked.ok || !checked.url) {
      return reply.code(400).send({
        error: 'INVALID_URL',
        message: checked.reason ?? 'URL tidak valid atau tidak diizinkan.',
      });
    }

    const data = parsed.data;
    const projectId = randomUUID();
    const sourceKey = STORAGE_KEYS.sourceAudio(projectId, 'mp3');
    const expiresAt = new Date(Date.now() + config.RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const asrSnapshot = await buildAsrSnapshot(pool, config, user, data.language);
    const title = data.title ?? deriveTitleFromUrl(checked.url);

    const insertResult = await pool.query<ProjectRow>(
      `INSERT INTO projects (
         id,
         user_id,
         title,
         original_filename,
         mime_type,
         file_size_bytes,
         language,
         target_clip_min_sec,
         target_clip_max_sec,
         status,
         progress_percent,
         status_message,
         source_storage_key,
         source_url,
         source_kind,
         asr_provider_snapshot,
         expires_at
       )
       VALUES ($1, $2, $3, $4, 'audio/mpeg', 1, $5, $6, $7, 'PREPROCESSING', 5, $8, $9, $10, 'url', $11::jsonb, $12)
       RETURNING *`,
      [
        projectId,
        user.id,
        title,
        'remote-audio',
        data.language,
        data.targetClipMinSec,
        data.targetClipMaxSec,
        'Menunggu worker mengunduh audio dari URL...',
        sourceKey,
        checked.url.toString(),
        JSON.stringify(asrSnapshot),
        expiresAt,
      ],
    );

    const row = insertResult.rows[0]!;
    const job = await redis.analyzeQueue.add(
      'analyze-project',
      { projectId: row.id, userId: user.id },
      { jobId: `analyze-${row.id}` },
    );

    await recordAndPublishEvent(pool, redis.commandClient, {
      projectId: row.id,
      queueName: QUEUE_NAMES.ANALYZE,
      stage: 'PREPROCESSING',
      progressPercent: 5,
      message: 'Proyek URL dibuat. Worker akan mengunduh & menganalisis audio.',
      payload: { jobId: job.id, sourceUrl: checked.url.toString() },
    });

    return reply.code(201).send({ project: mapProjectRow(row), jobId: job.id });
  });

  /**
   * 2) List current user's projects.
   */
  app.get('/api/projects', { preHandler: requireAuth }, async (request, reply) => {
    const user = request.authUser!;
    const result = await pool.query<ProjectRow>(
      `SELECT *
       FROM projects
       WHERE user_id = $1
         AND status <> 'EXPIRED'
       ORDER BY created_at DESC
       LIMIT 50`,
      [user.id],
    );

    return reply.send({
      projects: result.rows.map(mapProjectRow),
    });
  });

  /**
   * 3) Get project metadata and status.
   */
  app.get('/api/projects/:id', { preHandler: requireAuth }, async (request, reply) => {
    const params = uuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
    }

    const user = request.authUser!;
    const result = await pool.query<ProjectRow>(
      `SELECT p.*, EXISTS (SELECT 1 FROM transcripts t WHERE t.project_id = p.id) AS has_transcript
       FROM projects p
       WHERE p.id = $1 AND p.user_id = $2
       LIMIT 1`,
      [params.data.id, user.id],
    );

    const row = result.rows[0];
    if (!row) {
      return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    }

    return reply.send({ project: mapProjectRow(row) });
  });

  /**
   * 2b) Same-origin upload proxy. Streams the raw request body straight into
   *     object storage (internal endpoint) so browsers on the public domain
   *     never need a reachable storage hostname or CORS on the bucket.
   *     The consuming app must have registered a raw-body parser for
   *     `application/octet-stream` (see app.ts).
   */
  app.put('/api/projects/:id/upload', { preHandler: requireAuth }, async (request, reply) => {
    const params = uuidParamSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });

    const user = request.authUser!;
    const projectResult = await pool.query<ProjectRow>(
      `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [params.data.id, user.id],
    );
    const project = projectResult.rows[0];
    if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    if (project.status !== 'UPLOADING') {
      return reply.code(409).send({
        error: 'PROJECT_NOT_UPLOADING',
        message: 'Proyek ini sudah melewati tahap unggah.',
      });
    }

    const contentType =
      typeof request.headers['content-type'] === 'string' && request.headers['content-type']
        ? request.headers['content-type']
        : project.mime_type;
    const normalizedType = contentType.toLowerCase().split(';')[0]!.trim();
    const expectedType = project.mime_type.toLowerCase();
    // Reject obviously wrong payloads (e.g. a JSON body) without being picky
    // about audio/* aliases the browser may send.
    if (normalizedType !== 'application/octet-stream' && !normalizedType.startsWith('audio/')) {
      return reply.code(400).send({
        error: 'MIME_MISMATCH',
        message: `Jenis file tidak sesuai (diharapkan ${expectedType}).`,
      });
    }

    const declaredLength = Number(request.headers['content-length'] ?? NaN);
    const maxBytes = config.MAX_UPLOAD_BYTES;
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return reply.code(413).send({
        error: 'FILE_TOO_LARGE',
        message: `File melebihi batas ${maxBytes} byte.`,
      });
    }

    const stream = request.raw;

    try {
      await storage.putObjectStream({
        key: project.source_storage_key,
        body: stream,
        contentLength: Number.isFinite(declaredLength)
          ? declaredLength
          : Number(project.file_size_bytes),
        contentType,
      });
    } catch (err) {
      request.log.error({ err }, 'upload proxy failed');
      if (!reply.sent) {
        return reply.code(502).send({
          error: 'UPLOAD_FAILED',
          message: 'Gagal meneruskan file ke penyimpanan.',
        });
      }
      return reply;
    }

    // Post-check: a chunked upload has no declared length, so cap it after the fact.
    const stored = await storage.headObject(project.source_storage_key);
    const received = stored?.contentLength ?? 0;
    if (received > maxBytes) {
      await storage.deleteObjects([project.source_storage_key]);
      return reply.code(413).send({ error: 'FILE_TOO_LARGE' });
    }

    return reply.code(200).send({ ok: true, bytes: received });
  });

  /**
   * 4) Confirm direct upload finished, verify object exists in S3/MinIO via
   *    HeadObject, and enqueue heavy processing onto `queue:analyze`.
   */
  app.post(
    '/api/projects/:id/confirm-upload',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const body = confirmUploadSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          details: body.error.flatten().fieldErrors,
        });
      }

      if (
        body.data?.durationSeconds !== undefined &&
        body.data.durationSeconds > config.MAX_DURATION_SECONDS
      ) {
        return reply.code(400).send({
          error: 'DURATION_EXCEEDED',
          message: `Audio duration exceeds maximum limit of ${config.MAX_DURATION_SECONDS} seconds.`,
        });
      }

      const user = request.authUser!;
      const projectResult = await pool.query<ProjectRow>(
        `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [params.data.id, user.id],
      );

      const project = projectResult.rows[0];
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }

      // Idempotent guard: do not enqueue duplicate jobs if already confirmed.
      if (project.status !== 'UPLOADING') {
        return reply.code(200).send({
          project: mapProjectRow(project),
          alreadyQueued: true,
        });
      }

      // Verify uploaded object exists in private storage and enforce real size limit.
      const head = await storage.headObject(project.source_storage_key);
      if (!head) {
        return reply.code(409).send({
          error: 'UPLOAD_NOT_FOUND',
          message: 'Uploaded audio file was not found in object storage yet.',
        });
      }

      if (head.contentLength <= 0) {
        return reply.code(400).send({
          error: 'EMPTY_UPLOAD',
          message: 'Uploaded audio file is empty.',
        });
      }

      if (head.contentLength > config.MAX_UPLOAD_BYTES) {
        await storage.deleteObjects([project.source_storage_key]);
        return reply.code(413).send({
          error: 'FILE_TOO_LARGE',
          message: `File exceeds maximum size limit of ${config.MAX_UPLOAD_BYTES} bytes.`,
        });
      }

      const updatedResult = await pool.query<ProjectRow>(
        `UPDATE projects
         SET status = 'PREPROCESSING',
             progress_percent = 5,
             file_size_bytes = $1,
             duration_seconds = COALESCE($2, duration_seconds),
             status_message = $3
         WHERE id = $4 AND user_id = $5 AND status = 'UPLOADING'
         RETURNING *`,
        [
          head.contentLength,
          body.data?.durationSeconds ?? null,
          'Unggahan terverifikasi. Menunggu worker memproses audio.',
          project.id,
          user.id,
        ],
      );

      const updated = updatedResult.rows[0];
      if (!updated) {
        // Concurrent confirm request won the race.
        const current = await pool.query<ProjectRow>(
          `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [project.id, user.id],
        );
        return reply.code(200).send({
          project: mapProjectRow(current.rows[0]!),
          alreadyQueued: true,
        });
      }

      // Enqueue to dedicated heavy queue (`queue:analyze`) with deterministic jobId.
      const job = await redis.analyzeQueue.add(
        'analyze-project',
        {
          projectId: updated.id,
          userId: user.id,
        },
        {
          jobId: `analyze-${updated.id}`,
        },
      );

      await recordAndPublishEvent(pool, redis.commandClient, {
        projectId: updated.id,
        queueName: QUEUE_NAMES.ANALYZE,
        stage: 'PREPROCESSING',
        progressPercent: 5,
        message: 'File terverifikasi. Job analisis masuk ke antrean.',
        payload: { jobId: job.id },
      });

      return reply.code(202).send({
        project: mapProjectRow(updated),
        jobId: job.id,
        alreadyQueued: false,
      });
    },
  );

  /**
   * 4b) Re-run analysis on a FAILED or READY project. Reuses the saved transcript
   *     automatically when available so users never wait for ASR again after an LLM failure.
   */
  app.post(
    '/api/projects/:id/reanalyze',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const user = request.authUser!;
      const projectResult = await pool.query<ProjectRow>(
        `SELECT p.*, EXISTS (SELECT 1 FROM transcripts t WHERE t.project_id = p.id) AS has_transcript
         FROM projects p
         WHERE p.id = $1 AND p.user_id = $2
         LIMIT 1`,
        [params.data.id, user.id],
      );

      const project = projectResult.rows[0];
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }

      if (project.status !== 'FAILED' && project.status !== 'READY') {
        return reply.code(409).send({
          error: 'PROJECT_BUSY',
          message: 'Proyek masih sedang diproses atau menunggu unggahan.',
        });
      }

      const reuseTranscript = Boolean(project.has_transcript && project.duration_seconds !== null);

      if (reuseTranscript) {
        if (!user.hasLlmKey) {
          return reply.code(422).send({
            error: 'AI_KEY_REQUIRED',
            message: 'Harap lengkapi API key LLM BYOK di halaman Pengaturan Kunci AI sebelum menganalisis ulang.',
          });
        }
      } else if (!user.aiReady) {
        return reply.code(422).send({
          error: 'AI_KEY_REQUIRED',
          message: 'Harap lengkapi konfigurasi ASR dan LLM di halaman Pengaturan Kunci AI terlebih dahulu.',
        });
      }

      const nextStage: ProjectStatus = reuseTranscript ? 'ANALYZING' : 'PREPROCESSING';
      const nextProgress = reuseTranscript ? 70 : 5;
      const nextMessage = reuseTranscript
        ? 'Mengantrekan ulang analisis highlight menggunakan transkrip tersimpan...'
        : 'Mengantrekan ulang proses audio dari awal...';

      const updatedResult = await pool.query<ProjectRow>(
        `UPDATE projects
         SET status = $1,
             progress_percent = $2,
             status_message = $3,
             error_code = NULL,
             error_message = NULL
         WHERE id = $4 AND user_id = $5
         RETURNING *, $6::boolean AS has_transcript`,
        [nextStage, nextProgress, nextMessage, project.id, user.id, reuseTranscript],
      );

      const updated = updatedResult.rows[0]!;
      const job = await redis.analyzeQueue.add(
        'analyze-project',
        {
          projectId: updated.id,
          userId: user.id,
          reuseTranscript,
        },
        {
          jobId: `reanalyze-${updated.id}-${Date.now()}`,
        },
      );

      await recordAndPublishEvent(pool, redis.commandClient, {
        projectId: updated.id,
        queueName: QUEUE_NAMES.ANALYZE,
        stage: nextStage,
        progressPercent: nextProgress,
        message: nextMessage,
        payload: { jobId: job.id, reuseTranscript },
      });

      return reply.code(202).send({
        project: mapProjectRow(updated),
        jobId: job.id,
        reusedTranscript: reuseTranscript,
      });
    },
  );

  /**
   * 5) Real-time progress stream via Server-Sent Events (SSE).
   *    Supports automatic replay via `Last-Event-ID` header or `?lastEventId=`.
   */
  app.get('/api/projects/:id/events', { preHandler: requireAuth }, async (request, reply) => {
    const params = uuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
    }

    const user = request.authUser!;
    const projectId = params.data.id;

    const projectResult = await pool.query<ProjectRow>(
      `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [projectId, user.id],
    );

    const project = projectResult.rows[0];
    if (!project) {
      return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    }

    const queryLastId =
      typeof (request.query as Record<string, unknown>)?.lastEventId === 'string'
        ? Number((request.query as Record<string, unknown>).lastEventId)
        : NaN;
    const headerLastId =
      typeof request.headers['last-event-id'] === 'string'
        ? Number(request.headers['last-event-id'])
        : NaN;
    const lastEventId = Number.isFinite(headerLastId) && headerLastId >= 0
      ? headerLastId
      : Number.isFinite(queryLastId) && queryLastId >= 0
        ? queryLastId
        : 0;

    // Hijack response so Fastify keeps the socket open for SSE streaming.
    reply.hijack();

    const origin = request.headers.origin;
    const sseHeaders: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };

    if (origin && config.CORS_ORIGINS.includes(origin)) {
      sseHeaders['Access-Control-Allow-Origin'] = origin;
      sseHeaders['Access-Control-Allow-Credentials'] = 'true';
    }

    reply.raw.writeHead(200, sseHeaders);
    reply.raw.flushHeaders?.();

    let closed = false;
    const sentEventIds = new Set<number>();

    const writeEvent = (eventName: string, event: ProjectProgressEvent): void => {
      if (closed || reply.raw.writableEnded) return;
      if (event.eventId !== undefined) {
        if (sentEventIds.has(event.eventId)) return;
        sentEventIds.add(event.eventId);
        reply.raw.write(`id: ${event.eventId}\n`);
      }
      reply.raw.write(`event: ${eventName}\n`);
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    // Subscribe BEFORE querying backlog so we never miss an event between query and subscribe.
    let unsubscribe: (() => Promise<void>) | null = null;
    try {
      unsubscribe = await redis.eventBus.subscribe(projectId, (event) => {
        writeEvent('progress', event);
      });
    } catch (err) {
      request.log.error({ err, projectId }, 'Failed to subscribe to Redis SSE channel');
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      return;
    }

    const keepAliveTimer = setInterval(() => {
      if (!closed && !reply.raw.writableEnded) {
        reply.raw.write(': keepalive\n\n');
      }
    }, 15_000);

    const cleanup = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      clearInterval(keepAliveTimer);
      if (unsubscribe) {
        await unsubscribe();
      }
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    request.raw.on('close', () => {
      void cleanup();
    });

    // Send initial retry interval for browser EventSource reconnection.
    reply.raw.write('retry: 3000\n\n');

    try {
      // Replay persisted events after `lastEventId`.
      const missedEvents = await fetchProjectEventsAfter(pool, projectId, lastEventId);
      if (missedEvents.length > 0) {
        for (const evt of missedEvents) {
          writeEvent('progress', evt);
        }
      } else {
        // Fallback snapshot if no events matched yet.
        writeEvent('progress', {
          projectId: project.id,
          queueName: QUEUE_NAMES.ANALYZE,
          stage: project.status,
          progressPercent: project.progress_percent,
          message: project.status_message ?? `Status: ${project.status}`,
          createdAt: project.updated_at.toISOString(),
        });
      }
    } catch (err) {
      request.log.error({ err, projectId }, 'Failed to replay SSE backlog events');
      await cleanup();
    }
  });

  /**
   * 6) Editor payload: returns project metadata, transcript words/segments,
   *    highlights, and Presigned GET URLs for original audio + peaks JSON.
   */
  app.get(
    '/api/projects/:id/editor-data',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
      }

      const user = request.authUser!;
      const projectResult = await pool.query<ProjectRow>(
        `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [params.data.id, user.id],
      );

      const project = projectResult.rows[0];
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }

      const [transcriptResult, highlightsResult] = await Promise.all([
        pool.query<{
          provider: string;
          model: string;
          detected_language: string | null;
          full_text: string;
          words: unknown;
          segments: unknown;
        }>(
          `SELECT provider, model, detected_language, full_text, words, segments
           FROM transcripts
           WHERE project_id = $1
           LIMIT 1`,
          [project.id],
        ),
        pool.query<HighlightRow>(
          `SELECT * FROM highlights WHERE project_id = $1 ORDER BY rank ASC`,
          [project.id],
        ),
      ]);

      // Same-origin media proxy (no reachable object-storage hostname needed).
      const audioUrl = `/api/projects/${project.id}/media/audio`;
      const peaksUrl = project.peaks_storage_key
        ? `/api/projects/${project.id}/media/peaks`
        : null;

      const transcriptRow = transcriptResult.rows[0];

      return reply.send({
        project: mapProjectRow(project),
        media: {
          audioUrl,
          peaksUrl,
          waveformMetadata: project.waveform_metadata,
        },
        transcript: transcriptRow
          ? {
              provider: transcriptRow.provider,
              model: transcriptRow.model,
              detectedLanguage: transcriptRow.detected_language,
              fullText: transcriptRow.full_text,
              words: transcriptRow.words,
              segments: transcriptRow.segments,
            }
          : null,
        highlights: highlightsResult.rows.map(mapHighlightRow),
      });
    },
  );

  /**
   * 7) Update user-adjusted trim bounds (0.1s precision), title, or batch selection.
   */
  app.patch(
    '/api/projects/:id/highlights/:highlightId',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = highlightParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_PARAMS' });
      }

      const body = updateHighlightSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          details: body.error.flatten().fieldErrors,
        });
      }

      const user = request.authUser!;
      const existingResult = await pool.query<HighlightRow & { duration_seconds: string | null }>(
        `SELECT h.*, p.duration_seconds
         FROM highlights h
         INNER JOIN projects p ON p.id = h.project_id
         WHERE h.id = $1 AND h.project_id = $2 AND p.user_id = $3
         LIMIT 1`,
        [params.data.highlightId, params.data.id, user.id],
      );

      const existing = existingResult.rows[0];
      if (!existing) {
        return reply.code(404).send({ error: 'HIGHLIGHT_NOT_FOUND' });
      }

      const roundTenth = (n: number): number => Math.round(n * 10) / 10;
      const maxDuration =
        existing.duration_seconds !== null ? Number(existing.duration_seconds) : Infinity;

      const nextStart =
        body.data.userStartSec !== undefined
          ? roundTenth(body.data.userStartSec)
          : Number(existing.user_start_sec);
      const nextEnd =
        body.data.userEndSec !== undefined
          ? roundTenth(body.data.userEndSec)
          : Number(existing.user_end_sec);

      if (nextEnd <= nextStart || nextEnd - nextStart < 1) {
        return reply.code(400).send({
          error: 'INVALID_TRIM_RANGE',
          message: 'End time must be at least 1 second after start time.',
        });
      }

      if (nextEnd > maxDuration + 0.1) {
        return reply.code(400).send({
          error: 'TRIM_OUT_OF_BOUNDS',
          message: `End time exceeds audio duration (${maxDuration}s).`,
        });
      }

      const updatedResult = await pool.query<HighlightRow>(
        `UPDATE highlights
         SET title = COALESCE($1, title),
             user_start_sec = $2,
             user_end_sec = $3,
             is_selected = COALESCE($4, is_selected)
         WHERE id = $5 AND project_id = $6
         RETURNING *`,
        [
          body.data.title ?? null,
          nextStart,
          Math.min(nextEnd, maxDuration),
          body.data.isSelected ?? null,
          existing.id,
          existing.project_id,
        ],
      );

      return reply.send({ highlight: mapHighlightRow(updatedResult.rows[0]!) });
    },
  );

  /**
   * 8) Delete project and purge associated objects from private storage.
   */
  app.delete('/api/projects/:id', { preHandler: requireAuth }, async (request, reply) => {
    const params = uuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'INVALID_PROJECT_ID' });
    }

    const user = request.authUser!;
    const projectResult = await pool.query<ProjectRow>(
      `SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [params.data.id, user.id],
    );

    const project = projectResult.rows[0];
    if (!project) {
      return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    }

    const exportsResult = await pool.query<{ storage_key: string | null }>(
      `SELECT storage_key FROM exports WHERE project_id = $1 AND storage_key IS NOT NULL`,
      [project.id],
    );

    const keysToDelete = [
      project.source_storage_key,
      project.asr_storage_key ?? '',
      project.peaks_storage_key ?? '',
      ...exportsResult.rows.map((r) => r.storage_key ?? ''),
    ].filter(Boolean);

    await storage.deleteObjects(keysToDelete);
    await pool.query('DELETE FROM projects WHERE id = $1 AND user_id = $2', [
      project.id,
      user.id,
    ]);

    return reply.code(204).send();
  });
}
