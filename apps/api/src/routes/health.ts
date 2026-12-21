import type { FastifyInstance } from 'fastify';
import { QUEUE_NAMES } from '@clipper/shared';
import { checkDbHealth, type DbPool } from '../db.js';
import { checkRedisHealth, type RedisResources } from '../redis.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; redis: RedisResources },
): void {
  app.get('/health', async (_request, reply) => {
    const [dbOk, redisOk] = await Promise.all([
      checkDbHealth(deps.pool),
      checkRedisHealth(deps.redis.commandClient),
    ]);

    const healthy = dbOk && redisOk;
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      service: 'api',
      phase: 2,
      checks: {
        postgres: dbOk ? 'ok' : 'down',
        redis: redisOk ? 'ok' : 'down',
      },
      queues: Object.values(QUEUE_NAMES),
      timestamp: new Date().toISOString(),
    });
  });
}
