-- ============================================================================
-- Migration 002: Required Email/Password Auth + Encrypted BYOK AI Settings
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_hash TEXT;

-- Enforce case-insensitive unique email addresses for registered accounts
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower_unique
  ON users (LOWER(email))
  WHERE email IS NOT NULL;

-- Per-user BYOK (Bring Your Own Key) AI provider credentials.
-- API keys are encrypted at rest using AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`).
CREATE TABLE IF NOT EXISTS user_ai_settings (
  user_id           UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

  -- ASR provider settings (e.g. Groq Whisper)
  asr_provider      TEXT NOT NULL DEFAULT 'groq',
  asr_base_url      TEXT NOT NULL DEFAULT 'https://api.groq.com/openai/v1',
  asr_model         TEXT NOT NULL DEFAULT 'whisper-large-v3-turbo',
  asr_api_key_enc   TEXT,
  asr_key_hint      TEXT,
  asr_verified_at   TIMESTAMPTZ,

  -- LLM provider settings (OpenAI-compatible: Gemini, DeepSeek, OpenAI, OpenRouter, Custom)
  llm_provider      TEXT NOT NULL DEFAULT 'openai-compatible',
  llm_base_url      TEXT NOT NULL DEFAULT 'https://generativelanguage.googleapis.com/v1beta/openai/',
  llm_model         TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  llm_api_key_enc   TEXT,
  llm_key_hint      TEXT,
  llm_verified_at   TIMESTAMPTZ,

  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_user_ai_settings_updated_at ON user_ai_settings;
CREATE TRIGGER trg_user_ai_settings_updated_at
  BEFORE UPDATE ON user_ai_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
