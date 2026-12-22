-- ============================================================================
-- Migration 006: Rename self-hosted ASR internal URL default to `whisper-asr`
-- ============================================================================
-- Additive, non-breaking update keeping custom external URLs untouched.

ALTER TABLE system_ai_settings
  ALTER COLUMN faster_whisper_url SET DEFAULT 'http://whisper-asr:8000';

UPDATE system_ai_settings
SET faster_whisper_url = 'http://whisper-asr:8000'
WHERE faster_whisper_url = 'http://arabic-asr:8000';
