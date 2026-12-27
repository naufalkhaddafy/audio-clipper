import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AiSettingsDTO,
  AiTestResultDTO,
  AsrProviderType,
  AsrSelectionMode,
  FasterWhisperLanguage,
  SelfHostedAsrPublicInfoDTO,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import { createRequireAuth } from '../plugins/auth.js';
import { decryptSecret, encryptSecret, maskApiKey } from '../utils/crypto.js';
import { checkFasterWhisperHealth } from './admin-asr.js';

const DEFAULT_ASR_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_ASR_MODEL = 'whisper-large-v3-turbo';
const DEFAULT_LLM_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
const DEFAULT_LLM_MODEL = 'gemini-2.5-flash';

interface AiSettingsRow {
  user_id: string;
  asr_selection: string;
  asr_provider: string;
  asr_base_url: string;
  asr_model: string;
  asr_api_key_enc: string | null;
  asr_key_hint: string | null;
  asr_verified_at: Date | null;
  llm_provider: string;
  llm_base_url: string;
  llm_model: string;
  llm_api_key_enc: string | null;
  llm_key_hint: string | null;
  llm_verified_at: Date | null;
  updated_at: Date;
}

const saveSettingsSchema = z.object({
  asrSelection: z.enum(['external', 'faster-whisper']).optional(),
  asr: z
    .object({
      provider: z.enum(['groq', 'openai-compatible', 'elevenlabs', 'faster-whisper']).optional(),
      baseUrl: z.string().trim().url('URL Base ASR tidak valid.').optional(),
      model: z.string().trim().min(1, 'Nama model ASR wajib diisi.').max(160).optional(),
      apiKey: z.string().trim().max(400).optional(),
    })
    .optional(),
  llm: z
    .object({
      baseUrl: z.string().trim().url('URL Base LLM tidak valid.').optional(),
      model: z.string().trim().min(1, 'Nama model LLM wajib diisi.').max(160).optional(),
      apiKey: z.string().trim().max(400).optional(),
    })
    .optional(),
});

function inferAsrProvider(
  baseUrl: string,
  explicit?: string,
): 'groq' | 'openai-compatible' | 'elevenlabs' {
  if (explicit === 'openai-compatible') return 'openai-compatible';
  if (explicit === 'groq') return 'groq';
  if (explicit === 'elevenlabs') return 'elevenlabs';
  const lower = baseUrl.toLowerCase();
  if (lower.includes('elevenlabs')) return 'elevenlabs';
  return lower.includes('api.groq.com') ? 'groq' : 'openai-compatible';
}

const testSettingsSchema = z.object({
  target: z.enum(['asr', 'llm']),
  baseUrl: z.string().trim().url('URL Base tidak valid.').optional(),
  model: z.string().trim().min(1).max(160).optional(),
  apiKey: z.string().trim().max(400).optional(),
});

const targetParamSchema = z.object({
  target: z.enum(['asr', 'llm']),
});

async function getSelfHostedAsrPublicInfo(
  pool: DbPool,
  config: AppConfig,
): Promise<SelfHostedAsrPublicInfoDTO> {
  const sysRes = await pool.query<{
    allow_self_hosted_asr: boolean;
    faster_whisper_url: string;
    faster_whisper_model: string;
    faster_whisper_language: string;
  }>(
    `SELECT
       allow_self_hosted_asr,
       faster_whisper_url,
       faster_whisper_model,
       faster_whisper_language
     FROM system_ai_settings
     WHERE id = 1
     LIMIT 1`,
  );

  const row = sysRes.rows[0];
  const enabled = row?.allow_self_hosted_asr ?? false;
  const model = row?.faster_whisper_model ?? config.FASTER_WHISPER_MODEL;
  const defaultLanguage: FasterWhisperLanguage =
    row?.faster_whisper_language === 'ar' || row?.faster_whisper_language === 'id'
      ? row.faster_whisper_language
      : 'auto';

  if (!enabled) {
    return { enabled: false, available: false, model, defaultLanguage };
  }

  const health = await checkFasterWhisperHealth(
    row?.faster_whisper_url ?? config.FASTER_WHISPER_URL,
    2_500,
  );
  return {
    enabled: true,
    available: health.ok,
    model,
    defaultLanguage,
  };
}

function mapSettingsRow(
  row: AiSettingsRow | undefined,
  selfHostedAsr: SelfHostedAsrPublicInfoDTO,
): AiSettingsDTO {
  const hasAsrKey = Boolean(row?.asr_api_key_enc);
  const hasLlmKey = Boolean(row?.llm_api_key_enc);
  const asrSelection: AsrSelectionMode =
    row?.asr_selection === 'faster-whisper' ? 'faster-whisper' : 'external';
  const asrBaseUrl = row?.asr_base_url ?? DEFAULT_ASR_BASE_URL;
  const asrProvider: AsrProviderType = inferAsrProvider(asrBaseUrl, row?.asr_provider);

  const asrReady =
    asrSelection === 'faster-whisper' ? selfHostedAsr.enabled : hasAsrKey;

  return {
    asrSelection,
    selfHostedAsr,
    asr: {
      provider: asrProvider,
      baseUrl: asrBaseUrl,
      model: row?.asr_model ?? DEFAULT_ASR_MODEL,
      hasKey: hasAsrKey,
      keyHint: hasAsrKey ? (row?.asr_key_hint ?? '••••') : null,
      verifiedAt: row?.asr_verified_at ? row.asr_verified_at.toISOString() : null,
    },
    llm: {
      provider: 'openai-compatible',
      baseUrl: row?.llm_base_url ?? DEFAULT_LLM_BASE_URL,
      model: row?.llm_model ?? DEFAULT_LLM_MODEL,
      hasKey: hasLlmKey,
      keyHint: hasLlmKey ? (row?.llm_key_hint ?? '••••') : null,
      verifiedAt: row?.llm_verified_at ? row.llm_verified_at.toISOString() : null,
    },
    aiReady: hasLlmKey && asrReady,
    updatedAt: row?.updated_at ? row.updated_at.toISOString() : null,
  };
}

async function pingOpenAiCompatibleModels(params: {
  baseUrl: string;
  apiKey: string;
  targetModel: string;
  authScheme?: 'bearer' | 'xi-api-key';
}): Promise<{ ok: boolean; message: string; latencyMs: number; modelFound?: boolean }> {
  const normalizedBase = params.baseUrl.replace(/\/+$/, '');
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);

  try {
    const response = await fetch(`${normalizedBase}/models`, {
      method: 'GET',
      headers:
        params.authScheme === 'xi-api-key'
          ? { 'xi-api-key': params.apiKey }
          : { Authorization: `Bearer ${params.apiKey}` },
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        latencyMs,
        message: 'API key ditolak oleh provider (401/403). Periksa kembali key Anda.',
      };
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return {
        ok: false,
        latencyMs,
        message: `Provider merespons HTTP ${response.status}. ${detail.slice(0, 140)}`.trim(),
      };
    }

    const body = (await response.json().catch(() => null)) as unknown;
    const rawModels = Array.isArray(body)
      ? body
      : Array.isArray((body as { data?: unknown } | null)?.data)
        ? (body as { data: unknown[] }).data
        : [];
    const modelIds = rawModels
      .map((m) => {
        const row = m as { id?: unknown; model_id?: unknown };
        if (typeof row.id === 'string') return row.id;
        if (typeof row.model_id === 'string') return row.model_id;
        return '';
      })
      .filter(Boolean);
    const normalizedTarget = params.targetModel.replace(/^models\//, '').toLowerCase();
    const modelFound =
      modelIds.length === 0
        ? undefined
        : modelIds.some((id) => id.replace(/^models\//, '').toLowerCase() === normalizedTarget);

    if (modelFound === false) {
      return {
        ok: true,
        latencyMs,
        modelFound: false,
        message: `API key valid (${latencyMs} ms), namun model "${params.targetModel}" tidak tercantum di daftar /models provider.`,
      };
    }

    return {
      ok: true,
      latencyMs,
      modelFound: modelFound ?? true,
      message: `Koneksi berhasil! API key & model valid (${latencyMs} ms).`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        latencyMs,
        message: 'Koneksi ke provider melebihi batas waktu (12 detik).',
      };
    }
    return {
      ok: false,
      latencyMs,
      message: `Gagal menghubungi endpoint provider: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function registerAiSettingsRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig },
): void {
  const { pool, config } = deps;
  const requireAuth = createRequireAuth(pool, config);

  /**
   * GET /api/settings/ai — Returns masked BYOK configuration (never plaintext keys).
   */
  app.get('/api/settings/ai', { preHandler: requireAuth }, async (request, reply) => {
    const user = request.authUser!;
    const [result, selfHostedAsr] = await Promise.all([
      pool.query<AiSettingsRow>(
        `SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
        [user.id],
      ),
      getSelfHostedAsrPublicInfo(pool, config),
    ]);

    return reply.send({
      settings: mapSettingsRow(result.rows[0], selfHostedAsr),
    });
  });

  /**
   * POST /api/settings/ai/llm/reveal — Return the caller's own stored LLM API
   * key in plaintext, so it can be inspected and replaced from the settings page.
   * Owner-only: reads strictly the authenticated user's row.
   */
  app.post('/api/settings/ai/llm/reveal', { preHandler: requireAuth }, async (request, reply) => {
    const user = request.authUser!;
    const result = await pool.query<{ llm_api_key_enc: string | null }>(
      `SELECT llm_api_key_enc FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
      [user.id],
    );
    const enc = result.rows[0]?.llm_api_key_enc;
    if (!enc) {
      return reply.code(404).send({
        error: 'LLM_KEY_MISSING',
        message: 'Belum ada API key LLM tersimpan.',
      });
    }
    try {
      return reply.send({ apiKey: decryptSecret(enc, config.BYOK_ENCRYPTION_KEY) });
    } catch {
      return reply.code(500).send({
        error: 'DECRYPT_FAILED',
        message: 'Gagal mendekripsi API key LLM tersimpan. Simpan ulang key.',
      });
    }
  });

  /**
   * PUT /api/settings/ai — Save/update encrypted BYOK settings.
   * Passing an empty/undefined `apiKey` preserves the existing encrypted key.
   */
  app.put('/api/settings/ai', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = saveSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: firstError ?? 'Pengaturan AI tidak valid.',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const user = request.authUser!;
    const existingResult = await pool.query<AiSettingsRow>(
      `SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
      [user.id],
    );
    const existing = existingResult.rows[0];
    const selfHostedAsr = await getSelfHostedAsrPublicInfo(pool, config);

    const requestedSelection = parsed.data.asrSelection;
    if (requestedSelection === 'faster-whisper' && !selfHostedAsr.enabled) {
      return reply.code(403).send({
        error: 'SELF_HOSTED_ASR_DISABLED',
        message: 'Self-Hosted Faster-Whisper sedang dinonaktifkan oleh administrator.',
      });
    }

    const nextAsrSelection: AsrSelectionMode =
      requestedSelection ??
      (existing?.asr_selection === 'faster-whisper' ? 'faster-whisper' : 'external');

    const nextAsrBaseUrl = parsed.data.asr?.baseUrl ?? existing?.asr_base_url ?? DEFAULT_ASR_BASE_URL;
    const nextAsrProvider = inferAsrProvider(nextAsrBaseUrl, parsed.data.asr?.provider);
    const nextAsrModel = parsed.data.asr?.model ?? existing?.asr_model ?? DEFAULT_ASR_MODEL;
    const rawAsrKey = parsed.data.asr?.apiKey?.trim() ?? '';

    const nextAsrKeyEnc =
      rawAsrKey.length > 0
        ? encryptSecret(rawAsrKey, config.BYOK_ENCRYPTION_KEY)
        : (existing?.asr_api_key_enc ?? null);
    const nextAsrHint =
      rawAsrKey.length > 0
        ? maskApiKey(rawAsrKey)
        : (existing?.asr_key_hint ?? null);
    const nextAsrVerified =
      rawAsrKey.length > 0 ||
      nextAsrBaseUrl !== existing?.asr_base_url ||
      nextAsrModel !== existing?.asr_model
        ? null
        : (existing?.asr_verified_at ?? null);

    const nextLlmBaseUrl = parsed.data.llm?.baseUrl ?? existing?.llm_base_url ?? DEFAULT_LLM_BASE_URL;
    const nextLlmModel = parsed.data.llm?.model ?? existing?.llm_model ?? DEFAULT_LLM_MODEL;
    const rawLlmKey = parsed.data.llm?.apiKey?.trim() ?? '';

    const nextLlmKeyEnc =
      rawLlmKey.length > 0
        ? encryptSecret(rawLlmKey, config.BYOK_ENCRYPTION_KEY)
        : (existing?.llm_api_key_enc ?? null);
    const nextLlmHint =
      rawLlmKey.length > 0
        ? maskApiKey(rawLlmKey)
        : (existing?.llm_key_hint ?? null);
    const nextLlmVerified =
      rawLlmKey.length > 0 ||
      nextLlmBaseUrl !== existing?.llm_base_url ||
      nextLlmModel !== existing?.llm_model
        ? null
        : (existing?.llm_verified_at ?? null);

    const upsertResult = await pool.query<AiSettingsRow>(
      `INSERT INTO user_ai_settings (
         user_id,
         asr_selection,
         asr_provider,
         asr_base_url,
         asr_model,
         asr_api_key_enc,
         asr_key_hint,
         asr_verified_at,
         llm_provider,
         llm_base_url,
         llm_model,
         llm_api_key_enc,
         llm_key_hint,
         llm_verified_at
       )
       VALUES ($1, $13, $12, $2, $3, $4, $5, $6, 'openai-compatible', $7, $8, $9, $10, $11)
       ON CONFLICT (user_id) DO UPDATE SET
         asr_selection = EXCLUDED.asr_selection,
         asr_provider = EXCLUDED.asr_provider,
         asr_base_url = EXCLUDED.asr_base_url,
         asr_model = EXCLUDED.asr_model,
         asr_api_key_enc = EXCLUDED.asr_api_key_enc,
         asr_key_hint = EXCLUDED.asr_key_hint,
         asr_verified_at = EXCLUDED.asr_verified_at,
         llm_base_url = EXCLUDED.llm_base_url,
         llm_model = EXCLUDED.llm_model,
         llm_api_key_enc = EXCLUDED.llm_api_key_enc,
         llm_key_hint = EXCLUDED.llm_key_hint,
         llm_verified_at = EXCLUDED.llm_verified_at
       RETURNING *`,
      [
        user.id,
        nextAsrBaseUrl,
        nextAsrModel,
        nextAsrKeyEnc,
        nextAsrHint,
        nextAsrVerified,
        nextLlmBaseUrl,
        nextLlmModel,
        nextLlmKeyEnc,
        nextLlmHint,
        nextLlmVerified,
        nextAsrProvider,
        nextAsrSelection,
      ],
    );

    return reply.send({
      settings: mapSettingsRow(upsertResult.rows[0], selfHostedAsr),
    });
  });

  /**
   * DELETE /api/settings/ai/:target — Clear stored ASR or LLM API key.
   */
  app.delete(
    '/api/settings/ai/:target',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = targetParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'INVALID_TARGET' });
      }

      const user = request.authUser!;
      const columnPrefix = params.data.target === 'asr' ? 'asr' : 'llm';

      const [result, selfHostedAsr] = await Promise.all([
        pool.query<AiSettingsRow>(
          `UPDATE user_ai_settings
           SET ${columnPrefix}_api_key_enc = NULL,
               ${columnPrefix}_key_hint = NULL,
               ${columnPrefix}_verified_at = NULL
           WHERE user_id = $1
           RETURNING *`,
          [user.id],
        ),
        getSelfHostedAsrPublicInfo(pool, config),
      ]);

      return reply.send({
        settings: mapSettingsRow(result.rows[0], selfHostedAsr),
      });
    },
  );

  /**
   * POST /api/settings/ai/test — Live connectivity test for ASR or LLM key.
   * Tests candidate key from body if provided, otherwise tests the stored encrypted key.
   */
  app.post(
    '/api/settings/ai/test',
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = testSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: 'Parameter tes koneksi tidak valid.',
        });
      }

      const user = request.authUser!;
      const { target } = parsed.data;

      const existingResult = await pool.query<AiSettingsRow>(
        `SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
        [user.id],
      );
      const existing = existingResult.rows[0];

      const isAsr = target === 'asr';
      const baseUrl =
        parsed.data.baseUrl ??
        (isAsr
          ? (existing?.asr_base_url ?? DEFAULT_ASR_BASE_URL)
          : (existing?.llm_base_url ?? DEFAULT_LLM_BASE_URL));
      const model =
        parsed.data.model ??
        (isAsr
          ? (existing?.asr_model ?? DEFAULT_ASR_MODEL)
          : (existing?.llm_model ?? DEFAULT_LLM_MODEL));

      const rawCandidate = parsed.data.apiKey?.trim() ?? '';
      let apiKeyToTest = rawCandidate;

      if (!apiKeyToTest) {
        const storedEnc = isAsr ? existing?.asr_api_key_enc : existing?.llm_api_key_enc;
        if (!storedEnc) {
          return reply.code(400).send({
            error: 'API_KEY_MISSING',
            message: `Masukkan API key ${isAsr ? 'ASR' : 'LLM'} terlebih dahulu untuk diuji.`,
          });
        }
        apiKeyToTest = decryptSecret(storedEnc, config.BYOK_ENCRYPTION_KEY);
      }

      const outcome = await pingOpenAiCompatibleModels({
        baseUrl,
        apiKey: apiKeyToTest,
        targetModel: model,
        authScheme:
          isAsr && inferAsrProvider(baseUrl) === 'elevenlabs' ? 'xi-api-key' : 'bearer',
      });

      // Mark verified timestamp when testing the currently saved key.
      if (outcome.ok && !rawCandidate && existing) {
        const col = isAsr ? 'asr_verified_at' : 'llm_verified_at';
        await pool.query(
          `UPDATE user_ai_settings SET ${col} = NOW() WHERE user_id = $1`,
          [user.id],
        );
      }

      const result: AiTestResultDTO = {
        target,
        ...outcome,
      };

      return reply.send({ result });
    },
  );
}
