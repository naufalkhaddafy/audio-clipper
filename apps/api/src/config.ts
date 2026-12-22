import { z } from 'zod';
import { MEDIA_LIMITS } from '@clipper/shared';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().positive().default(4000),

  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
  SESSION_SECRET: z.string().min(16).default('dev-session-secret-change-in-production'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  BYOK_ENCRYPTION_KEY: z.string().min(16).default('dev-byok-encryption-key-change-in-production'),

  ADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
  ADMIN_PASSWORD: z.string().min(8).max(128).optional(),
  ADMIN_DISPLAY_NAME: z.string().trim().min(2).max(80).default('Administrator'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  S3_ENDPOINT: z.string().url(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z
    .string()
    .transform((v) => v.toLowerCase() === 'true')
    .default('true'),

  PRESIGNED_PUT_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  PRESIGNED_GET_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),

  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(MEDIA_LIMITS.MAX_UPLOAD_BYTES),
  MAX_DURATION_SECONDS: z.coerce.number().int().positive().default(MEDIA_LIMITS.MAX_DURATION_SECONDS),
  RETENTION_DAYS: z.coerce.number().int().positive().default(MEDIA_LIMITS.DEFAULT_RETENTION_DAYS),

  FASTER_WHISPER_URL: z.string().url().default('http://whisper-asr:8000'),
  FASTER_WHISPER_API_KEY: z.string().default(''),
  FASTER_WHISPER_LANGUAGE: z.enum(['auto', 'ar', 'id']).default('auto'),
  FASTER_WHISPER_MODEL: z.string().min(1).default('small'),
  FASTER_WHISPER_COMPUTE_TYPE: z.string().min(1).default('int8'),
  FASTER_WHISPER_TIMEOUT: z.coerce.number().int().min(30).max(14400).default(3600),
});

export type AppConfig = Omit<z.infer<typeof envSchema>, 'S3_PUBLIC_ENDPOINT' | 'CORS_ALLOWED_ORIGINS'> & {
  S3_PUBLIC_ENDPOINT: string;
  CORS_ORIGINS: string[];
};

let cachedConfig: AppConfig | null = null;

export function loadConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('[config] Invalid environment variables:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid API environment configuration');
  }

  const raw = parsed.data;
  cachedConfig = {
    ...raw,
    S3_PUBLIC_ENDPOINT: raw.S3_PUBLIC_ENDPOINT ?? raw.S3_ENDPOINT,
    CORS_ORIGINS: raw.CORS_ALLOWED_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  };

  return cachedConfig;
}
