import { UnrecoverableError } from 'bullmq';
import type {
  AsrProviderSnapshot,
  AsrProviderType,
  AsrSelectionMode,
  FasterWhisperLanguage,
} from '@clipper/shared';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { AsrSelectionConfig } from '../adapters/asr/index.js';
import { decryptSecret } from '../utils/crypto.js';

export interface ResolvedLlmCredentials {
  provider: 'openai-compatible';
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface ResolvedAiCredentials {
  asrSelection: AsrSelectionConfig;
  llm: ResolvedLlmCredentials;
}

/**
 * Resolves only the user's encrypted BYOK LLM credentials strictly in-memory.
 * Used when re-analyzing an existing saved transcript without touching ASR.
 */
export async function resolveUserLlmCredentials(
  pool: DbPool,
  config: WorkerConfig,
  userId: string,
): Promise<ResolvedLlmCredentials> {
  const res = await pool.query<Pick<UserAiRow, 'llm_base_url' | 'llm_model' | 'llm_api_key_enc'>>(
    `SELECT llm_base_url, llm_model, llm_api_key_enc
     FROM user_ai_settings
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  );
  const userRow = res.rows[0];
  if (!userRow || !userRow.llm_api_key_enc) {
    throw new UnrecoverableError(
      'API key LLM BYOK belum lengkap. Harap atur API key LLM di halaman Pengaturan Kunci AI.',
    );
  }

  let llmApiKey: string;
  try {
    llmApiKey = decryptSecret(userRow.llm_api_key_enc, config.BYOK_ENCRYPTION_KEY);
  } catch {
    throw new UnrecoverableError(
      'Gagal mendekripsi API key LLM BYOK Anda. Simpan ulang di halaman Pengaturan Kunci AI.',
    );
  }

  if (!llmApiKey.trim()) {
    throw new UnrecoverableError(
      'API key LLM BYOK kosong. Harap perbarui di halaman Pengaturan Kunci AI.',
    );
  }

  return {
    provider: 'openai-compatible',
    baseUrl: userRow.llm_base_url,
    model: userRow.llm_model,
    apiKey: llmApiKey.trim(),
  };
}

interface UserAiRow {
  asr_selection: string;
  asr_provider: string;
  asr_base_url: string;
  asr_model: string;
  asr_api_key_enc: string | null;
  llm_provider: string;
  llm_base_url: string;
  llm_model: string;
  llm_api_key_enc: string | null;
}

interface SystemAsrRow {
  asr_default_provider: string;
  allow_self_hosted_asr: boolean;
  faster_whisper_url: string;
  faster_whisper_api_key_enc: string | null;
  faster_whisper_model: string;
  faster_whisper_language: string;
  faster_whisper_compute_type: string;
  faster_whisper_vad_enabled: boolean;
}

/**
 * Resolves per-job ASR and LLM credentials strictly in-memory.
 *
 * Precedence for ASR:
 *   1. Uses `jobSnapshot.selection` if recorded on the project when queued (preserves
 *      provider selection for already-running / retrying jobs!).
 *   2. Otherwise uses `user_ai_settings.asr_selection`.
 *   - If `'faster-whisper'`: uses global admin `system_ai_settings` (no user key required).
 *   - If `'external'`: requires user's encrypted BYOK ASR key (no silent fallback).
 *
 * LLM always uses the user's encrypted BYOK key.
 */
export async function resolveUserAiCredentials(
  pool: DbPool,
  config: WorkerConfig,
  userId: string,
  jobSnapshot?: AsrProviderSnapshot | null,
): Promise<ResolvedAiCredentials> {
  const [userRes, sysRes] = await Promise.all([
    pool.query<UserAiRow>(
      `SELECT
         asr_selection,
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
    ),
    pool.query<SystemAsrRow>(
      `SELECT
         asr_default_provider,
         allow_self_hosted_asr,
         faster_whisper_url,
         faster_whisper_api_key_enc,
         faster_whisper_model,
         faster_whisper_language,
         faster_whisper_compute_type,
         faster_whisper_vad_enabled
       FROM system_ai_settings
       WHERE id = 1
       LIMIT 1`,
    ),
  ]);

  const userRow = userRes.rows[0];
  const sysRow = sysRes.rows[0];

  if (!userRow || !userRow.llm_api_key_enc) {
    throw new UnrecoverableError(
      'API key LLM BYOK belum lengkap. Harap atur API key LLM di halaman Pengaturan Kunci AI.',
    );
  }

  let llmApiKey: string;
  try {
    llmApiKey = decryptSecret(userRow.llm_api_key_enc, config.BYOK_ENCRYPTION_KEY);
  } catch {
    throw new UnrecoverableError(
      'Gagal mendekripsi API key LLM BYOK Anda. Simpan ulang di halaman Pengaturan Kunci AI.',
    );
  }

  if (!llmApiKey.trim()) {
    throw new UnrecoverableError(
      'API key LLM BYOK kosong. Harap perbarui di halaman Pengaturan Kunci AI.',
    );
  }

  const effectiveSelection: AsrSelectionMode =
    jobSnapshot?.selection === 'faster-whisper' || jobSnapshot?.selection === 'external'
      ? jobSnapshot.selection
      : userRow.asr_selection === 'faster-whisper'
        ? 'faster-whisper'
        : 'external';

  if (effectiveSelection === 'faster-whisper') {
    if (!sysRow || !sysRow.allow_self_hosted_asr) {
      throw new UnrecoverableError(
        'Provider Self-Hosted Faster-Whisper sedang dinonaktifkan oleh administrator.',
      );
    }

    let fwApiKey = config.FASTER_WHISPER_API_KEY.trim();
    if (sysRow.faster_whisper_api_key_enc) {
      try {
        fwApiKey = decryptSecret(
          sysRow.faster_whisper_api_key_enc,
          config.BYOK_ENCRYPTION_KEY,
        ).trim();
      } catch {
        throw new UnrecoverableError(
          'Gagal mendekripsi API key Faster-Whisper. Hubungi administrator.',
        );
      }
    }

    const defaultLang: FasterWhisperLanguage =
      sysRow.faster_whisper_language === 'ar' || sysRow.faster_whisper_language === 'id'
        ? sysRow.faster_whisper_language
        : 'auto';

    return {
      asrSelection: {
        selection: 'faster-whisper',
        fasterWhisper: {
          baseUrl: sysRow.faster_whisper_url || config.FASTER_WHISPER_URL,
          apiKey: fwApiKey || undefined,
          model: jobSnapshot?.model || sysRow.faster_whisper_model || config.FASTER_WHISPER_MODEL,
          defaultLanguage: defaultLang,
          computeType: sysRow.faster_whisper_compute_type || config.FASTER_WHISPER_COMPUTE_TYPE,
          vadEnabled: sysRow.faster_whisper_vad_enabled,
          timeoutSeconds: config.FASTER_WHISPER_TIMEOUT,
        },
      },
      llm: {
        provider: 'openai-compatible',
        baseUrl: userRow.llm_base_url,
        model: userRow.llm_model,
        apiKey: llmApiKey.trim(),
      },
    };
  }

  // External BYOK ASR path (strictly no silent fallback to Faster-Whisper)
  if (!userRow.asr_api_key_enc) {
    throw new UnrecoverableError(
      'API key ASR eksternal belum diisi. Pilih Self-Hosted Faster-Whisper atau isi API key ASR di Pengaturan Kunci AI.',
    );
  }

  let asrApiKey: string;
  try {
    asrApiKey = decryptSecret(userRow.asr_api_key_enc, config.BYOK_ENCRYPTION_KEY);
  } catch {
    throw new UnrecoverableError(
      'Gagal mendekripsi API key ASR BYOK Anda. Simpan ulang di halaman Pengaturan Kunci AI.',
    );
  }

  if (!asrApiKey.trim()) {
    throw new UnrecoverableError(
      'API key ASR BYOK kosong. Harap perbarui di halaman Pengaturan Kunci AI.',
    );
  }

  const asrProvider: AsrProviderType =
    userRow.asr_provider === 'elevenlabs' ||
    userRow.asr_base_url.toLowerCase().includes('elevenlabs')
      ? 'elevenlabs'
      : userRow.asr_provider === 'openai-compatible' ||
          !userRow.asr_base_url.toLowerCase().includes('api.groq.com')
        ? 'openai-compatible'
        : 'groq';

  return {
    asrSelection: {
      selection: 'external',
      external: {
        provider: asrProvider,
        baseUrl: userRow.asr_base_url,
        model: userRow.asr_model,
        apiKey: asrApiKey.trim(),
      },
    },
    llm: {
      provider: 'openai-compatible',
      baseUrl: userRow.llm_base_url,
      model: userRow.llm_model,
      apiKey: llmApiKey.trim(),
    },
  };
}
