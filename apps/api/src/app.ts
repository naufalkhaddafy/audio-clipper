import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import type { AppConfig } from './config.js';
import type { DbPool } from './db.js';
import type { RedisResources } from './redis.js';
import type { StorageService } from './storage.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAiSettingsRoutes } from './routes/ai-settings.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAdminAsrRoutes } from './routes/admin-asr.js';
import { registerSystemConfigRoutes } from './routes/system-config.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerExportRoutes } from './routes/exports.js';
import { registerMediaRoutes } from './routes/media.js';

export interface AppDependencies {
  config: AppConfig;
  pool: DbPool;
  redis: RedisResources;
  storage: StorageService;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config, pool, redis, storage } = deps;

  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
    },
    trustProxy: true,
    bodyLimit: 1024 * 1024, // 1 MB JSON limit (audio uploads go directly via Presigned PUT)
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      // Allow non-browser clients (curl/healthchecks) without Origin header.
      if (!origin || config.CORS_ORIGINS.includes(origin)) {
        cb(null, true);
        return;
      }
      cb(new Error('Origin not allowed by CORS'), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Last-Event-ID'],
  });

  await app.register(cookie, {
    secret: config.SESSION_SECRET,
  });

  // Upload proxy receives raw binary streams: hand the payload stream through
  // untouched so it can be piped straight into object storage (no buffering).
  for (const mime of [
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/aac',
    'audio/ogg',
    'audio/flac',
    'audio/x-flac',
    'audio/webm',
    'audio/opus',
    'application/octet-stream',
  ]) {
    app.addContentTypeParser(mime, (_request, payload, done) => done(null, payload));
  }

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, 'Unhandled request error');

    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number((error as { statusCode?: number }).statusCode) || 500
        : 500;

    if (statusCode >= 500) {
      return reply.code(500).send({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Terjadi kesalahan pada server. Silakan coba lagi.',
      });
    }

    return reply.code(statusCode).send({
      error: 'REQUEST_ERROR',
      message: error instanceof Error ? error.message : 'Request failed',
    });
  });

  registerHealthRoutes(app, { pool, redis });
  registerAuthRoutes(app, { pool, config });
  registerAiSettingsRoutes(app, { pool, config });
  registerAdminRoutes(app, { pool, config, redis, storage });
  registerAdminAsrRoutes(app, { pool, config });
  registerSystemConfigRoutes(app, { pool, config });
  registerProjectRoutes(app, { pool, config, redis, storage });
  registerExportRoutes(app, { pool, config, redis, storage });
  registerMediaRoutes(app, { pool, config, storage });

  return app;
}
