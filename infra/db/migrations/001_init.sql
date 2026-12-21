-- ============================================================================
-- AI Audio Highlight Clipper - Initial PostgreSQL Schema (Phase 1)
-- ============================================================================
-- Design notes:
--   - All identifiers, columns, enums, and comments are in English.
--   - Uses JSONB for word-level timestamps, indexed segments, silence intervals,
--     waveform metadata, and AI/export metadata.
--   - Strict CHECK constraints enforce valid state transitions and bounds.
--   - `job_events` persists progress emissions so SSE reconnects never lose state.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Enums
-- ----------------------------------------------------------------------------
CREATE TYPE project_language AS ENUM ('id', 'en', 'mixed');

CREATE TYPE project_status AS ENUM (
  'UPLOADING',
  'PREPROCESSING',
  'TRANSCRIBING',
  'ANALYZING',
  'SNAPPING',
  'READY',
  'FAILED',
  'EXPIRED'
);

CREATE TYPE export_type AS ENUM ('single', 'batch_zip');

CREATE TYPE export_format AS ENUM ('mp3', 'wav', 'zip');

CREATE TYPE export_status AS ENUM (
  'QUEUED',
  'PROCESSING',
  'READY',
  'FAILED',
  'EXPIRED'
);

-- ----------------------------------------------------------------------------
-- Shared trigger function for automatic `updated_at` maintenance
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- users: Supports anonymous guest sessions (MVP) and future full auth
-- ----------------------------------------------------------------------------
CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT UNIQUE,
  display_name    TEXT,
  is_guest        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- sessions: Stores SHA-256 hashed session tokens for cookie/header auth
-- ----------------------------------------------------------------------------
CREATE TABLE sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash      TEXT NOT NULL UNIQUE,
  user_agent      TEXT,
  ip_address      TEXT,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

-- ----------------------------------------------------------------------------
-- projects: Represents one uploaded long-form audio file and its pipeline state
-- ----------------------------------------------------------------------------
CREATE TABLE projects (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                 TEXT NOT NULL,
  original_filename     TEXT NOT NULL,
  mime_type             TEXT NOT NULL,
  file_size_bytes       BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 209715200),
  duration_seconds      NUMERIC(10, 3) CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 7200)),

  -- User preferences captured during upload
  language              project_language NOT NULL DEFAULT 'id',
  target_clip_min_sec   SMALLINT NOT NULL DEFAULT 30 CHECK (target_clip_min_sec >= 10),
  target_clip_max_sec   SMALLINT NOT NULL DEFAULT 60 CHECK (target_clip_max_sec >= target_clip_min_sec AND target_clip_max_sec <= 300),

  -- Pipeline status tracking (mirrored to Redis Pub/Sub -> SSE)
  status                project_status NOT NULL DEFAULT 'UPLOADING',
  progress_percent      SMALLINT NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  status_message        TEXT,
  error_code            TEXT,
  error_message         TEXT,

  -- Object storage keys (private bucket; accessed exclusively via Presigned URLs)
  source_storage_key    TEXT NOT NULL,
  asr_storage_key       TEXT,
  peaks_storage_key     TEXT,

  -- Audio & analysis metadata
  source_audio_meta     JSONB NOT NULL DEFAULT '{}'::jsonb,
  waveform_metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
  silence_intervals     JSONB NOT NULL DEFAULT '[]'::jsonb,

  -- Retention lifecycle (default 7 days)
  expires_at            TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  processed_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_projects_user_created ON projects(user_id, created_at DESC);
CREATE INDEX idx_projects_status ON projects(status);
CREATE INDEX idx_projects_expires_at ON projects(expires_at) WHERE status <> 'EXPIRED';

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- transcripts: Stored separately to keep project list queries fast & light
-- ----------------------------------------------------------------------------
-- `words` JSONB shape:
--   [{ "index": 0, "word": "Assalamualaikum", "start": 0.42, "end": 1.18, "probability": 0.98 }]
-- `segments` JSONB shape (for anti-hallucination LLM Segment-ID mapping):
--   [{ "id": "S001", "text": "...", "start": 0.42, "end": 5.90, "start_word_idx": 0, "end_word_idx": 12 }]
CREATE TABLE transcripts (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          UUID NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,
  model               TEXT NOT NULL,
  detected_language   TEXT,
  full_text           TEXT NOT NULL,
  words               JSONB NOT NULL DEFAULT '[]'::jsonb,
  segments            JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_transcripts_segments_gin ON transcripts USING GIN (segments jsonb_path_ops);

CREATE TRIGGER trg_transcripts_updated_at
  BEFORE UPDATE ON transcripts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- highlights: 3-10 AI-recommended segments mapped from Segment IDs -> timestamps
-- ----------------------------------------------------------------------------
CREATE TABLE highlights (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id            UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rank                  SMALLINT NOT NULL CHECK (rank > 0),

  -- Exact segment IDs returned by the LLM (anti-hallucination mapping)
  start_segment_id      TEXT NOT NULL,
  end_segment_id        TEXT NOT NULL,

  -- Editorial metadata generated by the LLM
  title                 TEXT NOT NULL,
  summary               TEXT NOT NULL,
  virality_score        SMALLINT NOT NULL CHECK (virality_score BETWEEN 1 AND 100),
  reasoning             TEXT NOT NULL,
  transcript_excerpt    TEXT NOT NULL,

  -- Three-layer timestamp traceability:
  --   1) raw_*     = exact ASR word-level boundaries before snapping
  --   2) snapped_* = boundaries after FFmpeg silencedetect + padding (0.3-0.5s)
  --   3) user_*    = current editable trim boundaries (0.1s precision in UI)
  raw_start_sec         NUMERIC(10, 3) NOT NULL CHECK (raw_start_sec >= 0),
  raw_end_sec           NUMERIC(10, 3) NOT NULL CHECK (raw_end_sec > raw_start_sec),
  snapped_start_sec     NUMERIC(10, 3) NOT NULL CHECK (snapped_start_sec >= 0),
  snapped_end_sec       NUMERIC(10, 3) NOT NULL CHECK (snapped_end_sec > snapped_start_sec),
  user_start_sec        NUMERIC(10, 3) NOT NULL CHECK (user_start_sec >= 0),
  user_end_sec          NUMERIC(10, 3) NOT NULL CHECK (user_end_sec > user_start_sec),

  snap_metadata         JSONB NOT NULL DEFAULT '{}'::jsonb,
  llm_metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_selected           BOOLEAN NOT NULL DEFAULT TRUE,

  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE (project_id, rank)
);

CREATE INDEX idx_highlights_project_score ON highlights(project_id, virality_score DESC);

CREATE TRIGGER trg_highlights_updated_at
  BEFORE UPDATE ON highlights
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- exports: On-demand single clip (MP3/WAV) and batch ZIP jobs (`queue:export`)
-- ----------------------------------------------------------------------------
CREATE TABLE exports (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  highlight_id        UUID REFERENCES highlights(id) ON DELETE SET NULL,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  export_type         export_type NOT NULL,
  format              export_format NOT NULL,
  status              export_status NOT NULL DEFAULT 'QUEUED',
  progress_percent    SMALLINT NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),

  storage_key         TEXT,
  file_size_bytes     BIGINT CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
  duration_seconds    NUMERIC(10, 3) CHECK (duration_seconds IS NULL OR duration_seconds > 0),

  -- Exact FFmpeg parameters used (cut start/end, LUFS target, fade ms, highlight IDs)
  render_settings     JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message       TEXT,

  expires_at          TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  completed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_export_type_format CHECK (
    (export_type = 'single' AND format IN ('mp3', 'wav') AND highlight_id IS NOT NULL)
    OR (export_type = 'batch_zip' AND format = 'zip')
  )
);

CREATE INDEX idx_exports_project_created ON exports(project_id, created_at DESC);
CREATE INDEX idx_exports_status ON exports(status);
CREATE INDEX idx_exports_expires_at ON exports(expires_at) WHERE status <> 'EXPIRED';

CREATE TRIGGER trg_exports_updated_at
  BEFORE UPDATE ON exports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- job_events: Persistent progress log supporting SSE replay on reconnect
-- ----------------------------------------------------------------------------
CREATE TABLE job_events (
  id                  BIGSERIAL PRIMARY KEY,
  project_id          UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  export_id           UUID REFERENCES exports(id) ON DELETE CASCADE,
  queue_name          TEXT NOT NULL,
  stage               TEXT NOT NULL,
  progress_percent    SMALLINT NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  message             TEXT NOT NULL,
  payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_job_events_project_id ON job_events(project_id, id ASC);
CREATE INDEX idx_job_events_export_id ON job_events(export_id, id ASC) WHERE export_id IS NOT NULL;
