-- 009: multiple LLM keys per user, exactly one active per user.

CREATE TABLE IF NOT EXISTS user_llm_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label text NOT NULL,
  base_url text NOT NULL,
  model text NOT NULL,
  api_key_enc text NOT NULL,
  key_hint text NOT NULL,
  verified_at timestamptz,
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_llm_keys_user_id ON user_llm_keys(user_id);

-- At most one active key per user.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_user_llm_keys_active
  ON user_llm_keys(user_id) WHERE is_active;

DROP TRIGGER IF EXISTS trg_user_llm_keys_updated_at ON user_llm_keys;
CREATE TRIGGER trg_user_llm_keys_updated_at
  BEFORE UPDATE ON user_llm_keys
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Backfill: existing single key in user_ai_settings becomes the active key.
-- user_ai_settings.llm_* stays as a mirror of the active key, so readers
-- (worker credential resolution, auth session flags, admin listing) are unchanged.
INSERT INTO user_llm_keys (user_id, label, base_url, model, api_key_enc, key_hint, verified_at, is_active)
SELECT
  s.user_id,
  s.llm_model,
  s.llm_base_url,
  s.llm_model,
  s.llm_api_key_enc,
  COALESCE(s.llm_key_hint, '••••'),
  s.llm_verified_at,
  true
FROM user_ai_settings s
WHERE s.llm_api_key_enc IS NOT NULL AND s.llm_api_key_enc <> ''
  AND NOT EXISTS (SELECT 1 FROM user_llm_keys k WHERE k.user_id = s.user_id);
