import { Redis } from 'ioredis';
import type { WorkerConfig } from './config.js';

export interface WorkerRedis {
  publisher: Redis;
  workerConnection: Redis;
  close: () => Promise<void>;
}

export function createWorkerRedis(config: WorkerConfig): WorkerRedis {
  const publisher = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const workerConnection = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  return {
    publisher,
    workerConnection,
    close: async () => {
      await Promise.allSettled([workerConnection.quit(), publisher.quit()]);
    },
  };
}
