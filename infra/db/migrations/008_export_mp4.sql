-- ============================================================================
-- Vertical video export: single clips can be rendered as MP4 (1080x1920,
-- waveform + burned captions) instead of audio-only MP3/WAV.
-- ============================================================================

ALTER TYPE export_format ADD VALUE IF NOT EXISTS 'mp4';

ALTER TABLE exports DROP CONSTRAINT IF EXISTS chk_export_type_format;

ALTER TABLE exports
  ADD CONSTRAINT chk_export_type_format CHECK (
    (export_type = 'single' AND format IN ('mp3', 'wav', 'mp4') AND highlight_id IS NOT NULL)
    OR (export_type = 'batch_zip' AND format = 'zip')
  );
