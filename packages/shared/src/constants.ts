// ============================================================================
// Shared constants for queues, Redis Pub/Sub channels, limits, and media rules
// ============================================================================

export const QUEUE_NAMES = {
  /** Heavy processing queue: preprocessing, ASR, LLM highlight detection, snapping (max 3 retries). Note: BullMQ forbids ':' in queue names. */
  ANALYZE: 'queue-analyze',
  /** Fast on-demand queue: FFmpeg clip cutting, fade, -14 LUFS, batch ZIP packaging */
  EXPORT: 'queue-export',
} as const;

export const REDIS_CHANNELS = {
  projectEvents: (projectId: string): string => `clipper:project:${projectId}:events`,
} as const;

export const MEDIA_LIMITS = {
  MAX_UPLOAD_BYTES: 200 * 1024 * 1024, // 200 MB
  MAX_DURATION_SECONDS: 2 * 60 * 60, // 2 hours
  MIN_CLIP_DURATION_SECONDS: 10,
  MAX_CLIP_DURATION_SECONDS: 300,
  DEFAULT_CLIP_MIN_SECONDS: 30,
  DEFAULT_CLIP_MAX_SECONDS: 60,
  DEFAULT_RETENTION_DAYS: 7,
} as const;

export const ALLOWED_AUDIO_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/ogg',
  'application/ogg',
] as const;

export const ALLOWED_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.ogg'] as const;

export const EXPORT_DEFAULTS = {
  TARGET_LUFS: -14,
  TRUE_PEAK_DB: -1.5,
  LRA: 11,
  FADE_MS: 150,
} as const;

/** Vertical short-form video render defaults (1080x1920, MP4/H.264). */
export const VIDEO_EXPORT_DEFAULTS = {
  WIDTH: 1080,
  HEIGHT: 1920,
  FPS: 30,
  WAVE_HEIGHT: 700,
  BG_COLOR: '0x0F1115',
  WAVE_COLOR: '0xF5B301',
  FONT_NAME: 'DejaVu Sans',
  MAX_CAPTION_WORDS: 8,
  MAX_CAPTION_SEC: 6,
} as const;

export const SNAP_DEFAULTS = {
  SILENCE_NOISE_DB: -35,
  SILENCE_MIN_DURATION_SEC: 0.3,
  PADDING_START_SEC: 0.35,
  PADDING_END_SEC: 0.45,
} as const;

/**
 * Deterministic S3 object key builders.
 * All objects live in a private bucket and are accessed strictly via Presigned URLs.
 */
export const STORAGE_KEYS = {
  sourceAudio: (projectId: string, ext: string): string =>
    `projects/${projectId}/source/original.${ext.replace(/^\./, '').toLowerCase()}`,
  asrAudio: (projectId: string, format: 'mp3' | 'ogg' = 'mp3'): string =>
    `projects/${projectId}/derived/asr.${format}`,
  waveformPeaks: (projectId: string): string =>
    `projects/${projectId}/derived/peaks.json`,
  singleExport: (projectId: string, exportId: string, format: 'mp3' | 'wav' | 'mp4'): string =>
    `projects/${projectId}/exports/${exportId}.${format}`,
  batchExport: (projectId: string, exportId: string): string =>
    `projects/${projectId}/exports/${exportId}.zip`,
} as const;

export const ASR_MODEL_OPTIONS = [
  { id: 'whisper-large-v3-turbo', label: 'Whisper Large v3 Turbo (Cepat & Hemat)' },
  { id: 'whisper-large-v3', label: 'Whisper Large v3 (Akurasi Maksimal)' },
] as const;

export const ASR_PROVIDER_PRESETS = [
  {
    id: 'groq',
    label: 'Groq Whisper',
    provider: 'groq' as const,
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'whisper-large-v3-turbo',
    keyPlaceholder: 'gsk_...',
    keyHintUrl: 'https://console.groq.com/keys',
    keyHintLabel: 'Ambil key di Groq Console',
  },
  {
    id: 'openai',
    label: 'OpenAI Whisper',
    provider: 'openai-compatible' as const,
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'whisper-1',
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://platform.openai.com/api-keys',
    keyHintLabel: 'Ambil key di OpenAI Platform',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs Scribe',
    provider: 'elevenlabs' as const,
    baseUrl: 'https://api.elevenlabs.io/v1',
    defaultModel: 'scribe_v1',
    keyPlaceholder: 'xi-...',
    keyHintUrl: 'https://elevenlabs.io/app/settings/api-keys',
    keyHintLabel: 'Ambil key di ElevenLabs',
  },
  {
    id: 'speaches',
    label: 'Speaches / Lokal',
    provider: 'openai-compatible' as const,
    baseUrl: 'http://speaches:8000/v1',
    defaultModel: 'Systran/faster-whisper-small',
    keyPlaceholder: 'local-no-key (bebas jika tanpa auth)',
    keyHintUrl: '',
    keyHintLabel: '',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    provider: 'openai-compatible' as const,
    baseUrl: '',
    defaultModel: '',
    keyPlaceholder: 'Masukkan API key endpoint kustom...',
    keyHintUrl: '',
    keyHintLabel: '',
  },
] as const;

export const FASTER_WHISPER_MODELS = [
  { id: 'small', label: 'Small INT8 (~1–1,5 GB RAM — direkomendasikan CPU 2 GB)' },
  { id: 'base', label: 'Base INT8 (~400 MB RAM — lebih cepat, akurasi lebih rendah)' },
  { id: 'medium', label: 'Medium INT8 (~2,5–3+ GB RAM — khusus server RAM besar)' },
] as const;

export const FASTER_WHISPER_DEFAULTS = {
  URL: 'http://whisper-asr:8000',
  MODEL: 'small',
  LANGUAGE: 'auto' as const,
  COMPUTE_TYPE: 'int8',
  TIMEOUT_SECONDS: 3600,
} as const;

export const LLM_PROVIDER_PRESETS = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-2.5-flash',
    keyHintUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyHintUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    keyHintUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    keyHintUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    baseUrl: '',
    defaultModel: '',
    keyHintUrl: '',
  },
] as const;

export const SITE_ICON_PRESETS = [
  { id: 'audio-lines', label: 'Gelombang' },
  { id: 'mic', label: 'Mikrofon' },
  { id: 'radio', label: 'Siaran' },
  { id: 'scissors', label: 'Pemotong' },
  { id: 'waves', label: 'Frekuensi' },
  { id: 'headphones', label: 'Studio' },
] as const;

export const DEFAULT_SYSTEM_CONFIG = {
  siteTitle: 'AudioClip AI',
  siteTagline: 'Pemotong Highlight Audio Otomatis',
  siteDescription:
    'Unggah podcast, kajian, webinar, atau wawancara panjang. Transkrip otomatis, deteksi highlight berbasis AI, dan editor waveform presisi.',
  siteIconType: 'preset' as const,
  siteIconName: 'audio-lines' as const,
  siteIconDataUrl: null,
  defaultTheme: 'dark' as const,
} as const;
