-- ============================================================================
-- Migration 005: Global System Configuration (branding & default theme)
-- ============================================================================
-- Additive, non-breaking singleton row (id = 1).

CREATE TABLE IF NOT EXISTS system_config (
  id                  SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  site_title          TEXT NOT NULL DEFAULT 'AudioClip AI',
  site_tagline        TEXT NOT NULL DEFAULT 'Pemotong Highlight Audio Otomatis',
  site_description    TEXT NOT NULL DEFAULT 'Unggah podcast, kajian, webinar, atau wawancara panjang. Transkrip otomatis, deteksi highlight berbasis AI, dan editor waveform presisi.',
  site_icon_type      TEXT NOT NULL DEFAULT 'preset'
                      CHECK (site_icon_type IN ('preset', 'custom')),
  site_icon_name      TEXT NOT NULL DEFAULT 'audio-lines'
                      CHECK (site_icon_name IN ('audio-lines', 'mic', 'radio', 'scissors', 'waves', 'headphones')),
  site_icon_data_url  TEXT,
  default_theme       TEXT NOT NULL DEFAULT 'dark'
                      CHECK (default_theme IN ('dark', 'light')),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_system_config_updated_at ON system_config;
CREATE TRIGGER trg_system_config_updated_at
  BEFORE UPDATE ON system_config
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO system_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;
