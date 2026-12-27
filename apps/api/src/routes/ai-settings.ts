import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AiSettingsDTO,
  AiTestResultDTO,
  AsrProviderType,
  AsrSelectionMode,
  FasterWhisperLanguage,
  LlmKeyDTO,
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
  keyId: z.string().uuid().optional(),
  baseUrl: z.string().trim().url('URL Base tidak valid.').optional(),
  model: z.string().trim().min(1).max(160).optional(),
  apiKey: z.string().trim().max(400).optional(),
});

const targetParamSchema = z.object({
  target: z.enum(['asr', 'llm']),
});

const llmKeyParamsSchema = z.object({ id: z.string().uuid() });

const llmKeyCreateSchema = z.object({
  label: z.string().trim().min(1, 'Label key wajib diisi.').max(80).optional(),
  baseUrl: z.string().trim().url('URL Base LLM tidak valid.'),
  model: z.string().trim().min(1, 'Nama model wajib diisi.').max(160),
  apiKey: z.string().trim().min(1, 'API key wajib diisi.').max(400),
  activate: z.boolean().optional(),
});

const llmKeyUpdateSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().trim().url('URL Base LLM tidak valid.').optional(),
  model: z.string().trim().min(1).max(160).optional(),
  apiKey: z.string().trim().min(1).max(400).optional(),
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

interface LlmKeyRow {
  id: string;
  user_id: string;
  label: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  key_hint: string;
  verified_at: Date | null;
  is_active: boolean;
  created_at: Date;
}

function mapLlmKeyRow(row: LlmKeyRow): LlmKeyDTO {
  return {
    id: row.id,
    label: row.label,
    baseUrl: row.base_url,
    model: row.model,
    keyHint: row.key_hint,
    verifiedAt: row.verified_at ? row.verified_at.toISOString() : null,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
  };
}

async function loadLlmKeys(pool: DbPool, userId: string): Promise<LlmKeyRow[]> {
  const res = await pool.query<LlmKeyRow>(
    `SELECT id, user_id, label, base_url, model, api_key_enc, key_hint,
            verified_at, is_active, created_at
     FROM user_llm_keys
     WHERE user_id = $1
     ORDER BY is_active DESC, created_at DESC`,
    [userId],
  );
  return res.rows;
}

/**
 * Copies the active entry of `user_llm_keys` into the legacy single-key columns
 * on `user_ai_settings` so the worker / auth / admin readers keep working.
 * With no active key the legacy columns are cleared.
 */
async function mirrorActiveLlmKey(pool: DbPool, userId: string): Promise<void> {
  await pool.query(
    `UPDATE user_ai_settings s
     SET llm_base_url = k.base_url,
         llm_model = k.model,
         llm_api_key_enc = k.api_key_enc,
         llm_key_hint = k.key_hint,
         llm_verified_at = k.verified_at
     FROM user_llm_keys k
     WHERE s.user_id = $1 AND k.user_id = s.user_id AND k.is_active`,
    [userId],
  );
  await pool.query(
    `UPDATE user_ai_settings s
     SET llm_api_key_enc = NULL,
         llm_key_hint = NULL,
         llm_verified_at = NULL
     WHERE s.user_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM user_llm_keys k WHERE k.user_id = s.user_id AND k.is_active
       )`,
    [userId],
  );
}

function mapSettingsRow(
  row: AiSettingsRow | undefined,
  selfHostedAsr: SelfHostedAsrPublicInfoDTO,
  llmKeys: LlmKeyRow[] = [],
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
    llmKeys: llmKeys.map(mapLlmKeyRow),
    activeLlmKeyId: llmKeys.find((k) => k.is_active)?.id ?? null,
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

  const loadSettingsPayload = async (userId: string) => {
    const [result, selfHostedAsr, llmKeys] = await Promise.all([
      pool.query<AiSettingsRow>(`SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`, [
        userId,
      ]),
      getSelfHostedAsrPublicInfo(pool, config),
      loadLlmKeys(pool, userId),
    ]);
    return { settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys) };
  };

  /**
   * GET /api/settings/ai — Returns masked BYOK configuration (never plaintext keys).
   */
  app.get('/api/settings/ai', { preHandler: requireAuth }, async (request, reply) => {
    const user = request.authUser!;
    const [result, selfHostedAsr, llmKeys] = await Promise.all([
      pool.query<AiSettingsRow>(
        `SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
        [user.id],
      ),
      getSelfHostedAsrPublicInfo(pool, config),
      loadLlmKeys(pool, user.id),
    ]);

    return reply.send({
      settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys),
    });
  });

  /**
   * POST /api/settings/ai/llm/reveal — Return the caller's own stored LLM API
   * key in plaintext, so it can be inspected and replaced from the settings page.
   * Owner-only: reads strictly the authenticated user's row.
   */
  app.post('/api/settings/ai/llm/reveal', { preHandler: requireAuth }, async (request, reply) => {
    const user = request.authUser!;
    const parsed = z.object({ keyId: z.string().uuid().optional() }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_KEY_ID' });

    let enc: string | null | undefined;
    if (parsed.data.keyId) {
      const res = await pool.query<{ api_key_enc: string | null }>(
        `SELECT api_key_enc FROM user_llm_keys WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [parsed.data.keyId, user.id],
      );
      enc = res.rows[0]?.api_key_enc;
    } else {
      const res = await pool.query<{ llm_api_key_enc: string | null }>(
        `SELECT llm_api_key_enc FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
        [user.id],
      );
      enc = res.rows[0]?.llm_api_key_enc;
    }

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
   * POST /api/settings/ai/llm/keys — Save an additional LLM API key.
   * `activate: true` (or the first key for this user) makes it the active one.
   */
  app.post('/api/settings/ai/llm/keys', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = llmKeyCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: firstError ?? 'Data key LLM tidak valid.',
      });
    }

    const user = request.authUser!;
    const { baseUrl, model, apiKey } = parsed.data;
    const existing = await loadLlmKeys(pool, user.id);
    const hasActive = existing.some((k) => k.is_active);
    const activate = parsed.data.activate ?? !hasActive;
    const label = parsed.data.label ?? model;

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO user_llm_keys (user_id, label, base_url, model, api_key_enc, key_hint, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, FALSE)
       RETURNING id`,
      [
        user.id,
        label,
        baseUrl,
        model,
        encryptSecret(apiKey, config.BYOK_ENCRYPTION_KEY),
        maskApiKey(apiKey),
      ],
    );

    await pool.query(
      `INSERT INTO user_ai_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [user.id],
    );

    if (activate) {
      await pool.query(
        `UPDATE user_llm_keys SET is_active = (id = $2) WHERE user_id = $1`,
        [user.id, inserted.rows[0]!.id],
      );
    }
    await mirrorActiveLlmKey(pool, user.id);

    const [result, selfHostedAsr, llmKeys] = await Promise.all([
      pool.query<AiSettingsRow>(`SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`, [
        user.id,
      ]),
      getSelfHostedAsrPublicInfo(pool, config),
      loadLlmKeys(pool, user.id),
    ]);

    return reply.code(201).send({
      settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys),
    });
  });

  /**
   * PATCH /api/settings/ai/llm/keys/:id — Edit label/base/model and optionally
   * replace the stored secret of one of the caller's LLM keys.
   */
  app.patch(
    '/api/settings/ai/llm/keys/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = llmKeyParamsSchema.safeParse(request.params);
      const parsed = llmKeyUpdateSchema.safeParse(request.body);
      if (!params.success) return reply.code(400).send({ error: 'INVALID_KEY_ID' });
      if (!parsed.success) {
        const firstError = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: firstError ?? 'Data key LLM tidak valid.',
        });
      }

      const user = request.authUser!;
      const { label, baseUrl, model, apiKey } = parsed.data;
      const updated = await pool.query<{ id: string }>(
        `UPDATE user_llm_keys
         SET label = COALESCE($3, label),
             base_url = COALESCE($4, base_url),
             model = COALESCE($5, model),
             api_key_enc = COALESCE($6, api_key_enc),
             key_hint = COALESCE($7, key_hint),
             verified_at = CASE
               WHEN $6 IS NOT NULL OR $4 IS NOT NULL OR $5 IS NOT NULL THEN NULL
               ELSE verified_at
             END
         WHERE id = $1 AND user_id = $2
         RETURNING id`,
        [
          params.data.id,
          user.id,
          label ?? null,
          baseUrl ?? null,
          model ?? null,
          apiKey ? encryptSecret(apiKey, config.BYOK_ENCRYPTION_KEY) : null,
          apiKey ? maskApiKey(apiKey) : null,
        ],
      );
      if (updated.rowCount === 0) {
        return reply.code(404).send({ error: 'KEY_NOT_FOUND' });
      }

      await mirrorActiveLlmKey(pool, user.id);

      const [result, selfHostedAsr, llmKeys] = await Promise.all([
        pool.query<AiSettingsRow>(`SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`, [
          user.id,
        ]),
        getSelfHostedAsrPublicInfo(pool, config),
        loadLlmKeys(pool, user.id),
      ]);
      return reply.send({ settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys) });
    },
  );

  /**
   * POST /api/settings/ai/llm/keys/:id/activate — Make one stored key active.
   * Exactly one active key per user is enforced by a partial unique index.
   */
  app.post(
    '/api/settings/ai/llm/keys/:id/activate',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = llmKeyParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'INVALID_KEY_ID' });

      const user = request.authUser!;
      const exists = await pool.query<{ id: string }>(
        `SELECT id FROM user_llm_keys WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [params.data.id, user.id],
      );
      if (exists.rowCount === 0) return reply.code(404).send({ error: 'KEY_NOT_FOUND' });

      await pool.query(`UPDATE user_llm_keys SET is_active = FALSE WHERE user_id = $1`, [user.id]);
      await pool.query(
        `UPDATE user_llm_keys SET is_active = TRUE WHERE id = $1 AND user_id = $2`,
        [params.data.id, user.id],
      );
      await mirrorActiveLlmKey(pool, user.id);

      const [result, selfHostedAsr, llmKeys] = await Promise.all([
        pool.query<AiSettingsRow>(`SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`, [
          user.id,
        ]),
        getSelfHostedAsrPublicInfo(pool, config),
        loadLlmKeys(pool, user.id),
      ]);
      return reply.send({ settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys) });
    },
  );

  /**
   * DELETE /api/settings/ai/llm/keys/:id — Remove one stored LLM key.
   * Deleting the active key leaves no active key (nothing silently promoted).
   */
  app.delete(
    '/api/settings/ai/llm/keys/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      const params = llmKeyParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'INVALID_KEY_ID' });

      const user = request.authUser!;
      const deleted = await pool.query(
        `DELETE FROM user_llm_keys WHERE id = $1 AND user_id = $2`,
        [params.data.id, user.id],
      );
      if (deleted.rowCount === 0) return reply.code(404).send({ error: 'KEY_NOT_FOUND' });

      await mirrorActiveLlmKey(pool, user.id);

      const [result, selfHostedAsr, llmKeys] = await Promise.all([
        pool.query<AiSettingsRow>(`SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`, [
          user.id,
        ]),
        getSelfHostedAsrPublicInfo(pool, config),
        loadLlmKeys(pool, user.id),
      ]);
      return reply.send({ settings: mapSettingsRow(result.rows[0], selfHostedAsr, llmKeys) });
    },
  );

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

    // Keep the multi-key table in sync: a key saved through the legacy form
    // becomes the user's active entry (creating or updating the active row).
    const activeKey = await pool.query<{ id: string }>(
      `SELECT id FROM user_llm_keys WHERE user_id = $1 AND is_active LIMIT 1`,
      [user.id],
    );
    const activeId = activeKey.rows[0]?.id ?? null;
    if (nextLlmKeyEnc) {
      if (activeId) {
        await pool.query(
          `UPDATE user_llm_keys
              SET base_url = $2, model = $3, api_key_enc = $4, key_hint = $5, verified_at = $6
            WHERE id = $1`,
          [activeId, nextLlmBaseUrl, nextLlmModel, nextLlmKeyEnc, nextLlmHint, nextLlmVerified],
        );
      } else {
        await pool.query(
          `INSERT INTO user_llm_keys
             (user_id, label, base_url, model, api_key_enc, key_hint, verified_at, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)`,
          [
            user.id,
            nextLlmModel,
            nextLlmBaseUrl,
            nextLlmModel,
            nextLlmKeyEnc,
            nextLlmHint ?? '••••',
            nextLlmVerified,
          ],
        );
      }
    } else if (activeId) {
      await pool.query(
        `UPDATE user_llm_keys
            SET base_url = $2, model = $3, verified_at = $4
          WHERE id = $1`,
        [activeId, nextLlmBaseUrl, nextLlmModel, nextLlmVerified],
      );
    }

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
      settings: mapSettingsRow(
        upsertResult.rows[0],
        selfHostedAsr,
        await loadLlmKeys(pool, user.id),
      ),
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

      if (params.data.target === 'llm') {
        // Legacy single-key delete clears the active key from the multi-key table too.
        await pool.query(`DELETE FROM user_llm_keys WHERE user_id = $1 AND is_active`, [
          user.id,
        ]);
      }

      return reply.send({
        settings: mapSettingsRow(
          result.rows[0],
          selfHostedAsr,
          await loadLlmKeys(pool, user.id),
        ),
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
      const { target, keyId } = parsed.data;

      const existingResult = await pool.query<AiSettingsRow>(
        `SELECT * FROM user_ai_settings WHERE user_id = $1 LIMIT 1`,
        [user.id],
      );
      const existing = existingResult.rows[0];

      const isAsr = target === 'asr';

      // Testing a specific saved multi-key entry: read that row instead of the mirror.
      let keyRow: LlmKeyRow | null = null;
      if (!isAsr && keyId) {
        const keyRes = await pool.query<LlmKeyRow>(
          `SELECT id, user_id, label, base_url, model, api_key_enc, key_hint,
                  verified_at, is_active, created_at
           FROM user_llm_keys WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [keyId, user.id],
        );
        keyRow = keyRes.rows[0] ?? null;
        if (!keyRow) return reply.code(404).send({ error: 'KEY_NOT_FOUND' });
      }

      const baseUrl =
        parsed.data.baseUrl ??
        (isAsr
          ? (existing?.asr_base_url ?? DEFAULT_ASR_BASE_URL)
          : (keyRow?.base_url ?? existing?.llm_base_url ?? DEFAULT_LLM_BASE_URL));
      const model =
        parsed.data.model ??
        (isAsr
          ? (existing?.asr_model ?? DEFAULT_ASR_MODEL)
          : (keyRow?.model ?? existing?.llm_model ?? DEFAULT_LLM_MODEL));

      const rawCandidate = parsed.data.apiKey?.trim() ?? '';
      let apiKeyToTest = rawCandidate;

      if (!apiKeyToTest) {
        const storedEnc = isAsr
          ? existing?.asr_api_key_enc
          : (keyRow?.api_key_enc ?? existing?.llm_api_key_enc);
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
        if (isAsr) {
          await pool.query(
            `UPDATE user_ai_settings SET asr_verified_at = NOW() WHERE user_id = $1`,
            [user.id],
          );
        } else {
          await pool.query(
            `UPDATE user_ai_settings SET llm_verified_at = NOW() WHERE user_id = $1`,
            [user.id],
          );
          await pool.query(
            `UPDATE user_llm_keys
                SET verified_at = NOW()
              WHERE user_id = $1 AND is_active = TRUE`,
            [user.id],
          );
        }
        if (keyRow) {
          await pool.query(
            `UPDATE user_llm_keys SET verified_at = NOW() WHERE id = $1 AND user_id = $2`,
            [keyRow.id, user.id],
          );
        }
      }

      let testLabel: string | null = keyRow?.label ?? null;
      // Only claim a saved label when we actually tested a stored key
      // (candidate key typed in the form is an unsaved draft).
      if (!isAsr && !testLabel && !rawCandidate) {
        const activeRes = await pool.query<{ label: string }>(
          `SELECT label FROM user_llm_keys WHERE user_id = $1 AND is_active LIMIT 1`,
          [user.id],
        );
        testLabel = activeRes.rows[0]?.label ?? null;
      }

      const result: AiTestResultDTO = {
        target,
        ...outcome,
        label: testLabel,
      };

      return reply.send({ result });
    },
  );
}
