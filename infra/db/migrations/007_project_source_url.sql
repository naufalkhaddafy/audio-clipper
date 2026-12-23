-- ============================================================================
-- URL import: projects can originate from a remote audio URL (yt-dlp) instead
-- of a direct browser upload. `source_url` holds the original link; the worker
-- downloads it, re-uploads the original to object storage, and continues the
-- normal pipeline (ASR -> LLM -> snap -> highlight).
-- ============================================================================

ALTER TABLE projects ADD COLUMN IF NOT EXISTS source_url TEXT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'upload';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_projects_source_kind'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT chk_projects_source_kind
      CHECK (source_kind IN ('upload', 'url'));
  END IF;
END $$;
