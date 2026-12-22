-- ============================================================================
-- Migration 004: Self-Hosted Faster-Whisper ASR + Arabic/Auto Language Support
-- ============================================================================
-- All changes are additive and non-breaking for existing rows.

-- 1. Extend project_language enum with Arabic ('ar') and Auto Detection ('auto')
ALTER TYPE project_language ADD VALUE IF NOT EXISTS 'ar';
ALTER TYPE project_language ADD VALUE IF NOT EXISTS 'auto';

-- 2. Store non-secret ASR provider snapshot per project/job for retry traceability
--    Example: { "provider": "faster-whisper", "model": "small", "languageMode": "auto" }
--    API keys are NEVER stored in this column or in Redis job payloads.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS asr_provider_snapshot JSONB;

-- 3. Global administrator-managed ASR configuration (singleton row id = 1)
CREATE TABLE IF NOT EXISTS system_ai_settings (
  id                           SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  asr_default_provider         TEXT NOT NULL DEFAULT 'external'
                               CHECK (asr_default_provider IN ('external', 'faster-whisper')),
  allow_self_hosted_asr        BOOLEAN NOT NULL DEFAULT TRUE,
  faster_whisper_url           TEXT NOT NULL DEFAULT 'http://arabic-asr:8000',
  faster_whisper_api_key_enc   TEXT,
  faster_whisper_key_hint      TEXT,
  faster_whisper_model         TEXT NOT NULL DEFAULT 'small',
  faster_whisper_language      TEXT NOT NULL DEFAULT 'auto'
                               CHECK (faster_whisper_language IN ('auto', 'ar', 'id')),
  faster_whisper_compute_type  TEXT NOT NULL DEFAULT 'int8',
  faster_whisper_vad_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
  faster_whisper_verified_at   TIMESTAMPTZ,
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_system_ai_settings_updated_at ON system_ai_settings;
CREATE TRIGGER trg_system_ai_settings_updated_at
  BEFORE UPDATE ON system_ai_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO system_ai_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 4. Allow users to explicitly choose between External BYOK ASR and Self-Hosted Faster-Whisper
ALTER TABLE user_ai_settings
  ADD COLUMN IF NOT EXISTS asr_selection TEXT NOT NULL DEFAULT 'external';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_user_ai_settings_asr_selection'
  ) THEN
    ALTER TABLE user_ai_settings
      ADD CONSTRAINT chk_user_ai_settings_asr_selection
      CHECK (asr_selection IN ('external', 'faster-whisper'));
  END IF;
END $$;
