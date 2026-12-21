import { UnrecoverableError } from 'bullmq';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { decryptSecret } from '../utils/crypto.js';

export interface UserAiCredentials {
  asr: {
    provider: 'groq';
    baseUrl: string;
    model: string;
    apiKey: string;
  };
  llm: {
    provider: 'openai-compatible';
    baseUrl: string;
    model: string;
    apiKey: string;
  };
}

interface AiSettingsDbRow {
  asr_provider: string;
  asr_base_url: string;
  asr_model: string;
  asr_api_key_enc: string | null;
  llm_provider: string;
  llm_base_url: string;
  llm_model: string;
  llm_api_key_enc: string | null;
}

/**
 * Loads and decrypts mandatory per-user BYOK credentials strictly in-memory.
 * Never logs keys, never stores keys in Redis/BullMQ, and never falls back to
 * server-wide `.env` keys.
 */
export async function resolveUserAiCredentials(
  pool: DbPool,
  config: WorkerConfig,
  userId: string,
): Promise<UserAiCredentials> {
  const result = await pool.query<AiSettingsDbRow>(
    `SELECT
       asr_provider,
       asr_base_url,
       asr_model,
       asr_api_key_enc,
       llm_provider,
       llm_base_url,
       llm_model,
       llm_api_key_enc
     FROM user_ai_settings
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  );

  const row = result.rows[0];
  if (!row || !row.asr_api_key_enc || !row.llm_api_key_enc) {
    throw new UnrecoverableError(
      'API key BYOK belum lengkap. Harap atur API key ASR (Groq) dan LLM di halaman Pengaturan Kunci AI.',
    );
  }

  let asrApiKey: string;
  let llmApiKey: string;
  try {
    asrApiKey = decryptSecret(row.asr_api_key_enc, config.BYOK_ENCRYPTION_KEY);
    llmApiKey = decryptSecret(row.llm_api_key_enc, config.BYOK_ENCRYPTION_KEY);
  } catch {
    throw new UnrecoverableError(
      'Gagal mendekripsi API key BYOK Anda. Simpan ulang API key di halaman Pengaturan Kunci AI.',
    );
  }

  if (!asrApiKey.trim() || !llmApiKey.trim()) {
    throw new UnrecoverableError(
      'API key BYOK kosong. Harap perbarui di halaman Pengaturan Kunci AI.',
    );
  }

  return {
    asr: {
      provider: 'groq',
      baseUrl: row.asr_base_url,
      model: row.asr_model,
      apiKey: asrApiKey.trim(),
    },
    llm: {
      provider: 'openai-compatible',
      baseUrl: row.llm_base_url,
      model: row.llm_model,
      apiKey: llmApiKey.trim(),
    },
  };
}
