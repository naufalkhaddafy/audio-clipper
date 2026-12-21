import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import {
  QUEUE_NAMES,
  REDIS_CHANNELS,
  type AnalyzeJobPayload,
  type ExportJobPayload,
  type ProjectProgressEvent,
} from '@clipper/shared';
import type { AppConfig } from './config.js';

export interface RedisResources {
  commandClient: Redis;
  subscriberClient: Redis;
  queueClient: Redis;
  analyzeQueue: Queue<AnalyzeJobPayload>;
  exportQueue: Queue<ExportJobPayload>;
  eventBus: ProjectEventBus;
  close: () => Promise<void>;
}

/**
 * Shared Redis Pub/Sub multiplexer.
 * Prevents opening one Redis connection per SSE client by ref-counting active
 * subscriptions per project channel.
 */
export class ProjectEventBus {
  private readonly emitter = new EventEmitter();
  private readonly refCounts = new Map<string, number>();

  constructor(private readonly subscriber: Redis) {
    this.emitter.setMaxListeners(0);

    this.subscriber.on('message', (channel: string, rawMessage: string) => {
      try {
        const event = JSON.parse(rawMessage) as ProjectProgressEvent;
        this.emitter.emit(channel, event);
      } catch (err) {
        console.error('[redis-bus] Failed to parse Pub/Sub message:', err);
      }
    });
  }

  async subscribe(
    projectId: string,
    listener: (event: ProjectProgressEvent) => void,
  ): Promise<() => Promise<void>> {
    const channel = REDIS_CHANNELS.projectEvents(projectId);
    const current = this.refCounts.get(channel) ?? 0;

    if (current === 0) {
      await this.subscriber.subscribe(channel);
    }

    this.refCounts.set(channel, current + 1);
    this.emitter.on(channel, listener);

    let unsubscribed = false;
    return async () => {
      if (unsubscribed) return;
      unsubscribed = true;

      this.emitter.off(channel, listener);
      const next = (this.refCounts.get(channel) ?? 1) - 1;
      if (next <= 0) {
        this.refCounts.delete(channel);
        try {
          await this.subscriber.unsubscribe(channel);
        } catch {
          // Ignore unsubscribe errors during shutdown
        }
      } else {
        this.refCounts.set(channel, next);
      }
    };
  }
}

export function createRedisResources(config: AppConfig): RedisResources {
  const commandClient = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const subscriberClient = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  // Dedicated ioredis connection required by BullMQ queues (maxRetriesPerRequest: null)
  const queueClient = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const analyzeQueue = new Queue<AnalyzeJobPayload>(QUEUE_NAMES.ANALYZE, {
    connection: queueClient,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5_000,
      },
      removeOnComplete: { age: 24 * 3600, count: 500 },
      removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
    },
  });

  const exportQueue = new Queue<ExportJobPayload>(QUEUE_NAMES.EXPORT, {
    connection: queueClient,
    defaultJobOptions: {
      attempts: 2,
      backoff: {
        type: 'fixed',
        delay: 2_000,
      },
      removeOnComplete: { age: 24 * 3600, count: 1000 },
      removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
    },
  });

  const eventBus = new ProjectEventBus(subscriberClient);

  const close = async (): Promise<void> => {
    await Promise.allSettled([
      analyzeQueue.close(),
      exportQueue.close(),
      queueClient.quit(),
      subscriberClient.quit(),
      commandClient.quit(),
    ]);
  };

  return {
    commandClient,
    subscriberClient,
    queueClient,
    analyzeQueue,
    exportQueue,
    eventBus,
    close,
  };
}

export async function checkRedisHealth(client: Redis): Promise<boolean> {
  try {
    const reply = await client.ping();
    return reply === 'PONG';
  } catch {
    return false;
  }
}
