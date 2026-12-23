import { z } from 'zod';
import { EXPORT_DEFAULTS, MEDIA_LIMITS, SNAP_DEFAULTS } from '@clipper/shared';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  BYOK_ENCRYPTION_KEY: z.string().min(16).default('dev-byok-encryption-key-change-in-production'),

  WORKER_ANALYZE_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  WORKER_EXPORT_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  WORKER_TEMP_DIR: z.string().min(1).default('/tmp/audio-clipper'),

  // Object Storage (internal endpoint inside Docker network)
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z
    .string()
    .transform((v) => v.toLowerCase() === 'true')
    .default('true'),

  // ASR Adapter Config
  ASR_PROVIDER: z.enum(['groq', 'external', 'faster-whisper']).default('external'),
  GROQ_API_KEY: z.string().default(''),
  GROQ_API_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  GROQ_ASR_MODEL: z.string().min(1).default('whisper-large-v3-turbo'),

  // Self-Hosted Faster-Whisper Service Config (optional Docker profile `asr-local`)
  FASTER_WHISPER_URL: z.string().url().default('http://whisper-asr:8000'),
  FASTER_WHISPER_API_KEY: z.string().default(''),
  FASTER_WHISPER_LANGUAGE: z.enum(['auto', 'ar', 'id']).default('auto'),
  FASTER_WHISPER_MODEL: z.string().min(1).default('small'),
  FASTER_WHISPER_COMPUTE_TYPE: z.string().min(1).default('int8'),
  FASTER_WHISPER_TIMEOUT: z.coerce.number().int().min(30).max(14400).default(3600),

  // LLM Adapter Config (OpenAI-compatible)
  LLM_PROVIDER: z.enum(['openai-compatible']).default('openai-compatible'),
  LLM_API_KEY: z.string().default(''),
  LLM_BASE_URL: z
    .string()
    .url()
    .default('https://generativelanguage.googleapis.com/v1beta/openai/'),
  LLM_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(1.5).default(0.2),
  LLM_MAX_TOKENS: z.coerce.number().int().min(512).max(16384).default(4096),

  // Limits & Media settings
  MAX_DURATION_SECONDS: z.coerce.number().int().positive().default(MEDIA_LIMITS.MAX_DURATION_SECONDS),
  ASR_AUDIO_FORMAT: z.enum(['mp3', 'ogg']).default('mp3'),
  ASR_AUDIO_SAMPLE_RATE: z.coerce.number().int().min(8000).max(48000).default(16000),
  ASR_AUDIO_CHANNELS: z.coerce.number().int().min(1).max(2).default(1),
  ASR_AUDIO_BITRATE: z.string().min(2).default('64k'),

  WAVEFORM_PIXELS_PER_SECOND: z.coerce.number().int().min(5).max(200).default(20),
  WAVEFORM_BITS: z.union([z.literal(8), z.literal(16)]).or(z.coerce.number().transform((v) => (v === 16 ? 16 : 8))).default(8),

  SILENCE_NOISE_DB: z.coerce.number().min(-80).max(-5).default(SNAP_DEFAULTS.SILENCE_NOISE_DB),
  SILENCE_MIN_DURATION_SEC: z.coerce.number().min(0.1).max(5).default(SNAP_DEFAULTS.SILENCE_MIN_DURATION_SEC),
  SNAP_PADDING_START_SEC: z.coerce.number().min(0).max(1.5).default(SNAP_DEFAULTS.PADDING_START_SEC),
  SNAP_PADDING_END_SEC: z.coerce.number().min(0).max(1.5).default(SNAP_DEFAULTS.PADDING_END_SEC),

  EXPORT_TARGET_LUFS: z.coerce.number().min(-30).max(-5).default(EXPORT_DEFAULTS.TARGET_LUFS),
  EXPORT_TRUE_PEAK_DB: z.coerce.number().min(-6).max(0).default(EXPORT_DEFAULTS.TRUE_PEAK_DB),
  EXPORT_LRA: z.coerce.number().min(1).max(20).default(EXPORT_DEFAULTS.LRA),
  EXPORT_FADE_MS: z.coerce.number().int().min(0).max(2000).default(EXPORT_DEFAULTS.FADE_MS),

  // URL import (yt-dlp) — worker downloads remote media before preprocessing.
  YTDLP_BIN: z.string().min(1).default('yt-dlp'),
  YTDLP_TIMEOUT_SEC: z.coerce.number().int().min(60).max(14400).default(1800),
  VIDEO_FONT_NAME: z.string().min(1).default('DejaVu Sans'),
});

export type WorkerConfig = z.infer<typeof envSchema>;

let cachedConfig: WorkerConfig | null = null;

export function loadWorkerConfig(): WorkerConfig {
  if (cachedConfig) return cachedConfig;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('[worker-config] Invalid environment variables:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid worker environment configuration');
  }

  cachedConfig = parsed.data;
  return cachedConfig;
}
