import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { WorkerConfig } from './config.js';

export interface WorkerStorage {
  downloadToFile: (key: string, destinationPath: string) => Promise<void>;
  uploadFile: (params: {
    key: string;
    filePath: string;
    contentType: string;
  }) => Promise<void>;
  uploadBuffer: (params: {
    key: string;
    body: Buffer | string;
    contentType: string;
  }) => Promise<void>;
}

export function createWorkerStorage(config: WorkerConfig): WorkerStorage {
  const client = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    },
  });

  return {
    async downloadToFile(key, destinationPath) {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: config.S3_BUCKET,
          Key: key,
        }),
      );

      if (!response.Body) {
        throw new Error(`Empty response body when downloading S3 object: ${key}`);
      }

      await pipeline(response.Body as Readable, createWriteStream(destinationPath));
    },

    async uploadFile({ key, filePath, contentType }) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.S3_BUCKET,
          Key: key,
          Body: createReadStream(filePath),
          ContentType: contentType,
        }),
      );
    },

    async uploadBuffer({ key, body, contentType }) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.S3_BUCKET,
          Key: key,
          Body: typeof body === 'string' ? Buffer.from(body, 'utf8') : body,
          ContentType: contentType,
        }),
      );
    },
  };
}
