import type { Readable } from 'node:stream';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppConfig } from './config.js';

export interface ObjectStream {
  body: Readable;
  contentLength: number | null;
  contentType: string | null;
  contentRange: string | null;
  acceptRanges: string | null;
}

export interface StorageService {
  getObjectStream: (params: { key: string; range?: string }) => Promise<ObjectStream | null>;
  putObjectStream: (params: {
    key: string;
    body: Readable;
    contentLength: number;
    contentType: string;
  }) => Promise<void>;
  headObject: (key: string) => Promise<{ contentLength: number; contentType?: string } | null>;
  deleteObjects: (keys: string[]) => Promise<void>;
}

export function createStorageService(config: AppConfig): StorageService {
  const credentials = {
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  };

  // Internal endpoint: used by API inside Docker network (e.g. http://minio:9000)
  const internalClient = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials,
    // Streaming uploads: never ask the SDK to compute checksums client-side
    // (it cannot hash a flowing request stream without buffering the whole body).
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  return {
    async getObjectStream({ key, range }) {
      try {
        const response = await internalClient.send(
          new GetObjectCommand({
            Bucket: config.S3_BUCKET,
            Key: key,
            ...(range ? { Range: range } : {}),
          }),
        );
        if (!response.Body) return null;
        return {
          body: response.Body as Readable,
          contentLength: response.ContentLength ?? null,
          contentType: response.ContentType ?? null,
          contentRange: response.ContentRange ?? null,
          acceptRanges: response.AcceptRanges ?? null,
        };
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && '$metadata' in err
            ? (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
            : undefined;
        if (statusCode === 404) return null;
        throw err;
      }
    },

    async putObjectStream({ key, body, contentLength, contentType }) {
      // Stream straight to MinIO over a presigned internal URL. The SDK's own
      // PutObject path insists on buffering for flexible checksums, which
      // breaks (503 RequestTimeout) on multi-MB bodies; a raw fetch pipe does not.
      const url = await getSignedUrl(
        internalClient,
        new PutObjectCommand({
          Bucket: config.S3_BUCKET,
          Key: key,
          ContentType: contentType,
        }),
        { expiresIn: 60 },
      );
      const res = await fetch(url, {
        method: 'PUT',
        body,
        duplex: 'half',
        headers: {
          'content-type': contentType,
          'content-length': String(contentLength),
        },
      } as RequestInit);
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`PUT ${key} failed: ${res.status} ${detail.slice(0, 200)}`);
      }
    },

    async headObject(key) {
      try {
        const result = await internalClient.send(
          new HeadObjectCommand({
            Bucket: config.S3_BUCKET,
            Key: key,
          }),
        );
        return {
          contentLength: result.ContentLength ?? 0,
          contentType: result.ContentType,
        };
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && '$metadata' in err
            ? (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
            : undefined;
        if (statusCode === 404) {
          return null;
        }
        throw err;
      }
    },

    async deleteObjects(keys) {
      const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
      if (uniqueKeys.length === 0) return;

      for (let i = 0; i < uniqueKeys.length; i += 1000) {
        const chunk = uniqueKeys.slice(i, i + 1000);
        await internalClient.send(
          new DeleteObjectsCommand({
            Bucket: config.S3_BUCKET,
            Delete: {
              Objects: chunk.map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
        );
      }
    },
  };
}
