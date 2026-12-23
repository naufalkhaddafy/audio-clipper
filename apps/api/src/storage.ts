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
  createPresignedPutUrl: (params: {
    key: string;
    contentType: string;
    contentLength?: number;
    expiresInSeconds?: number;
  }) => Promise<string>;
  createPresignedGetUrl: (params: {
    key: string;
    downloadFilename?: string;
    responseContentType?: string;
    expiresInSeconds?: number;
  }) => Promise<string>;
  getObjectStream: (params: { key: string; range?: string }) => Promise<ObjectStream | null>;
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
  });

  // Public endpoint: used solely to sign Presigned URLs reachable by browsers
  // (e.g. http://localhost:9000 locally or R2 endpoint in production).
  const publicClient = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_PUBLIC_ENDPOINT,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials,
  });

  return {
    async createPresignedPutUrl({ key, contentType, contentLength, expiresInSeconds }) {
      const command = new PutObjectCommand({
        Bucket: config.S3_BUCKET,
        Key: key,
        ContentType: contentType,
        ...(contentLength ? { ContentLength: contentLength } : {}),
      });

      return getSignedUrl(publicClient, command, {
        expiresIn: expiresInSeconds ?? config.PRESIGNED_PUT_TTL_SECONDS,
      });
    },

    async createPresignedGetUrl({ key, downloadFilename, responseContentType, expiresInSeconds }) {
      const command = new GetObjectCommand({
        Bucket: config.S3_BUCKET,
        Key: key,
        ...(responseContentType ? { ResponseContentType: responseContentType } : {}),
        ...(downloadFilename
          ? {
              ResponseContentDisposition: `attachment; filename="${sanitizeHeaderFilename(downloadFilename)}"`,
            }
          : {}),
      });

      return getSignedUrl(publicClient, command, {
        expiresIn: expiresInSeconds ?? config.PRESIGNED_GET_TTL_SECONDS,
      });
    },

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

function sanitizeHeaderFilename(filename: string): string {
  return filename.replace(/["\\\r\n]/g, '_').slice(0, 180) || 'clip';
}
