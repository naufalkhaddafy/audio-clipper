import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AsrHealthStatusDTO,
  AsrSelectionMode,
  FasterWhisperLanguage,
  SystemAsrSettingsDTO,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import { createRequireAdmin } from '../plugins/auth.js';
import { encryptSecret, maskApiKey } from '../utils/crypto.js';

interface SystemAsrRow {
  id: number;
  asr_default_provider: string;
  allow_self_hosted_asr: boolean;
  faster_whisper_url: string;
  faster_whisper_api_key_enc: string | null;
  faster_whisper_key_hint: string | null;
  faster_whisper_model: string;
  faster_whisper_language: string;
  faster_whisper_compute_type: string;
  faster_whisper_vad_enabled: boolean;
  faster_whisper_verified_at: Date | null;
  updated_at: Date;
}

const updateSystemAsrSchema = z.object({
  asrDefaultProvider: z.enum(['external', 'faster-whisper']).optional(),
  allowSelfHostedAsr: z.boolean().optional(),
  fasterWhisperUrl: z.string().trim().url('URL service Faster-Whisper tidak valid.').optional(),
  apiKey: z.string().trim().max(400).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  language: z.enum(['auto', 'ar', 'id']).optional(),
  computeType: z.string().trim().min(1).max(40).optional(),
  vadEnabled: z.boolean().optional(),
});

const testSystemAsrSchema = z
  .object({
    fasterWhisperUrl: z.string().trim().url('URL service Faster-Whisper tidak valid.').optional(),
  })
  .optional();

function mapSystemRow(row: SystemAsrRow): SystemAsrSettingsDTO {
  const defaultProvider: AsrSelectionMode =
    row.asr_default_provider === 'faster-whisper' ? 'faster-whisper' : 'external';
  const language: FasterWhisperLanguage =
    row.faster_whisper_language === 'ar' || row.faster_whisper_language === 'id'
      ? row.faster_whisper_language
      : 'auto';

  return {
    asrDefaultProvider: defaultProvider,
    allowSelfHostedAsr: row.allow_self_hosted_asr,
    fasterWhisperUrl: row.faster_whisper_url,
    hasApiKey: Boolean(row.faster_whisper_api_key_enc),
    apiKeyHint: row.faster_whisper_api_key_enc
      ? (row.faster_whisper_key_hint ?? '••••')
      : null,
    model: row.faster_whisper_model,
    language,
    computeType: row.faster_whisper_compute_type,
    vadEnabled: row.faster_whisper_vad_enabled,
    verifiedAt: row.faster_whisper_verified_at
      ? row.faster_whisper_verified_at.toISOString()
      : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function checkFasterWhisperHealth(
  baseUrl: string,
  timeoutMs = 5_000,
): Promise<AsrHealthStatusDTO> {
  const normalizedUrl = baseUrl.replace(/\/+$/, '');
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${normalizedUrl}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      return {
        ok: false,
        provider: 'faster-whisper',
        status: 'unhealthy',
        latencyMs,
        message: `Service merespons HTTP ${response.status}.`,
      };
    }

    const body = (await response.json().catch(() => ({}))) as {
      status?: string;
      model?: string;
      compute_type?: string;
      device?: string;
      model_loaded?: boolean;
    };

    return {
      ok: true,
      provider: 'faster-whisper',
      status: body.status ?? 'ok',
      model: body.model,
      computeType: body.compute_type,
      device: body.device,
      latencyMs,
      message: body.model_loaded
        ? `Service aktif & model "${body.model}" sudah termuat (${latencyMs} ms).`
        : `Service aktif (${latencyMs} ms). Model "${body.model ?? 'small'}" akan dimuat saat job pertama.`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        provider: 'faster-whisper',
        status: 'timeout',
        latencyMs,
        message: `Timeout menghubungi ${normalizedUrl}/health (${timeoutMs} ms).`,
      };
    }
    return {
      ok: false,
      provider: 'faster-whisper',
      status: 'offline',
      latencyMs,
      message: `Service Faster-Whisper tidak terjangkau di ${normalizedUrl}. Jalankan: docker compose --profile asr-local up -d whisper-asr`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function ensureSystemRow(pool: DbPool, config: AppConfig): Promise<SystemAsrRow> {
  await pool.query(
    `INSERT INTO system_ai_settings (
       id,
       faster_whisper_url,
       faster_whisper_model,
       faster_whisper_language,
       faster_whisper_compute_type
     )
     VALUES (1, $1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [
      config.FASTER_WHISPER_URL,
      config.FASTER_WHISPER_MODEL,
      config.FASTER_WHISPER_LANGUAGE,
      config.FASTER_WHISPER_COMPUTE_TYPE,
    ],
  );
  const res = await pool.query<SystemAsrRow>(
    `SELECT * FROM system_ai_settings WHERE id = 1 LIMIT 1`,
  );
  return res.rows[0]!;
}

export function registerAdminAsrRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig },
): void {
  const { pool, config } = deps;
  const requireAdmin = createRequireAdmin(pool, config);

  app.get('/api/admin/asr-settings', { preHandler: requireAdmin }, async (_req, reply) => {
    const row = await ensureSystemRow(pool, config);
    const health = await checkFasterWhisperHealth(row.faster_whisper_url);
    return reply.send({
      settings: mapSystemRow(row),
      health,
    });
  });

  app.put('/api/admin/asr-settings', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = updateSystemAsrSchema.safeParse(request.body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: firstError ?? 'Pengaturan ASR global tidak valid.',
      });
    }

    const existing = await ensureSystemRow(pool, config);
    const rawKey = parsed.data.apiKey?.trim() ?? '';
    const nextKeyEnc =
      rawKey.length > 0
        ? encryptSecret(rawKey, config.BYOK_ENCRYPTION_KEY)
        : existing.faster_whisper_api_key_enc;
    const nextKeyHint =
      rawKey.length > 0 ? maskApiKey(rawKey) : existing.faster_whisper_key_hint;

    const nextUrl = parsed.data.fasterWhisperUrl ?? existing.faster_whisper_url;
    const nextVerified =
      nextUrl !== existing.faster_whisper_url || rawKey.length > 0
        ? null
        : existing.faster_whisper_verified_at;

    const res = await pool.query<SystemAsrRow>(
      `UPDATE system_ai_settings
       SET asr_default_provider = $1,
           allow_self_hosted_asr = $2,
           faster_whisper_url = $3,
           faster_whisper_api_key_enc = $4,
           faster_whisper_key_hint = $5,
           faster_whisper_model = $6,
           faster_whisper_language = $7,
           faster_whisper_compute_type = $8,
           faster_whisper_vad_enabled = $9,
           faster_whisper_verified_at = $10
       WHERE id = 1
       RETURNING *`,
      [
        parsed.data.asrDefaultProvider ?? existing.asr_default_provider,
        parsed.data.allowSelfHostedAsr ?? existing.allow_self_hosted_asr,
        nextUrl,
        nextKeyEnc,
        nextKeyHint,
        parsed.data.model ?? existing.faster_whisper_model,
        parsed.data.language ?? existing.faster_whisper_language,
        parsed.data.computeType ?? existing.faster_whisper_compute_type,
        parsed.data.vadEnabled ?? existing.faster_whisper_vad_enabled,
        nextVerified,
      ],
    );

    const updated = res.rows[0]!;
    const health = await checkFasterWhisperHealth(updated.faster_whisper_url);
    return reply.send({
      settings: mapSystemRow(updated),
      health,
    });
  });

  app.delete(
    '/api/admin/asr-settings/api-key',
    { preHandler: requireAdmin },
    async (_req, reply) => {
      await ensureSystemRow(pool, config);
      const res = await pool.query<SystemAsrRow>(
        `UPDATE system_ai_settings
         SET faster_whisper_api_key_enc = NULL,
             faster_whisper_key_hint = NULL,
             faster_whisper_verified_at = NULL
         WHERE id = 1
         RETURNING *`,
      );
      return reply.send({ settings: mapSystemRow(res.rows[0]!) });
    },
  );

  app.post(
    '/api/admin/asr-settings/test',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = testSystemAsrSchema.safeParse(request.body);
      const existing = await ensureSystemRow(pool, config);
      const urlToTest =
        parsed.success && parsed.data?.fasterWhisperUrl
          ? parsed.data.fasterWhisperUrl
          : existing.faster_whisper_url;

      const health = await checkFasterWhisperHealth(urlToTest, 8_000);
      if (health.ok && urlToTest === existing.faster_whisper_url) {
        await pool.query(
          `UPDATE system_ai_settings SET faster_whisper_verified_at = NOW() WHERE id = 1`,
        );
      }

      return reply.send({ health });
    },
  );
}
