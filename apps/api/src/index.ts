import { loadConfig } from './config.js';
import { createDbPool } from './db.js';
import { createRedisResources } from './redis.js';
import { createStorageService } from './storage.js';
import { ensureInitialAdmin } from './services/seed-admin.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createDbPool(config);
  const redis = createRedisResources(config);
  const storage = createStorageService(config);

  await ensureInitialAdmin(pool, config);

  const app = await buildApp({ config, pool, redis, storage });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await app.close();
      await redis.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({
    host: '0.0.0.0',
    port: config.API_PORT,
  });

  app.log.info(`AI Audio Highlight Clipper API listening on http://0.0.0.0:${config.API_PORT}`);
}

main().catch((err) => {
  console.error('[api] Fatal startup error:', err);
  process.exit(1);
});
