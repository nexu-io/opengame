import { createHash } from 'node:crypto';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, UploadPartCommand,
  type CompletedPart, type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const IMMUTABLE_BLOB_CACHE_CONTROL = 'private, max-age=31536000, immutable';
const BLOB_KEY_RE = /^ws\/[\w-]+\/blobs\/[a-f0-9]{64}$/;

export function inlinePreviewCacheControl(expiresInSec: number): string {
  const maxAge = Math.max(60, Math.floor(expiresInSec));
  return `private, max-age=${maxAge}, immutable`;
}

/**
 * Floors inline preview presign timestamps to a fixed time bucket so repeated
 * loads within the same window emit identical S3 URLs and hit browser disk
 * cache, while always preserving at least 2/3 of `expiresInSec` validity.
 */
export function alignPresignDate(nowMs: number, expiresInSec: number): Date {
  const bucketSec = Math.max(60, Math.min(300, Math.floor(expiresInSec / 3)));
  const bucketMs = bucketSec * 1000;
  return new Date(Math.floor(nowMs / bucketMs) * bucketMs);
}

export function blobKey(workspaceId: string, sha256: string) {
  if (!/^[\w-]+$/.test(workspaceId) || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid blob key');
  return 'ws/' + workspaceId + '/blobs/' + sha256;
}

export function temporaryKey(workspaceId: string, uploadId: string) {
  if (!/^[\w-]+$/.test(workspaceId) || !/^[\w-]+$/.test(uploadId)) throw new Error('Invalid upload key');
  return 'ws/' + workspaceId + '/uploads/' + uploadId;
}

export function storage(env: NodeJS.ProcessEnv, config: S3ClientConfig = {}, publicConfig?: S3ClientConfig) {
  const Bucket = env.S3_BUCKET;
  if (!Bucket) throw new Error('S3_BUCKET required');
  const ttl = Number(env.S3_PRESIGN_GET_TTL_SEC);
  const expiresIn = Number.isInteger(ttl) && ttl >= 900 && ttl <= 604800 ? ttl : 900;
  const region = env.S3_REGION || env.AWS_REGION || 'us-east-1';
  const endpoint = env.S3_ENDPOINT?.trim() || undefined;
  const publicEndpoint = env.S3_PUBLIC_ENDPOINT?.trim() || undefined;
  const forcePathStyle = endpoint ? env.S3_FORCE_PATH_STYLE !== 'false' : env.S3_FORCE_PATH_STYLE === 'true';
  const credentials =
    env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
      : undefined;
  const baseConfig: S3ClientConfig = {
    region,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    ...(endpoint ? { endpoint } : {}),
    ...(forcePathStyle ? { forcePathStyle: true } : {}),
    ...(credentials ? { credentials } : {}),
  };
  const client = new S3Client({ ...baseConfig, ...config });
  const resolvedPublicConfig = publicConfig ?? (publicEndpoint ? { endpoint: publicEndpoint } : undefined);
  const signer = resolvedPublicConfig
    ? new S3Client({ ...baseConfig, ...resolvedPublicConfig })
    : client;
  return {
    client,
    async begin(Key: string) {
      const result = await client.send(new CreateMultipartUploadCommand({ Bucket, Key }));
      if (!result.UploadId) throw new Error('Missing upload ID');
      return result.UploadId;
    },
    signPart(Key: string, UploadId: string, PartNumber: number, ContentLength: number) {
      return getSignedUrl(signer, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, ContentLength }), {
        expiresIn: 900, signableHeaders: new Set(['content-length']),
      });
    },
    complete(Key: string, UploadId: string, Parts: CompletedPart[]) {
      return client.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } }));
    },
    abort(Key: string, UploadId: string) {
      return client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }));
    },
    signGet(
      Key: string,
      options?: {
        responseContentDisposition?: string;
        responseContentType?: string;
        responseCacheControl?: string;
        signingDate?: Date;
      },
    ) {
      const isInlineBlob = !options?.responseContentDisposition && BLOB_KEY_RE.test(Key);
      const responseCacheControl =
        options?.responseCacheControl ??
        (isInlineBlob ? inlinePreviewCacheControl(expiresIn) : undefined);
      const signingDate =
        options?.signingDate ??
        (isInlineBlob ? alignPresignDate(Date.now(), expiresIn) : undefined);
      return getSignedUrl(
        signer,
        new GetObjectCommand({
          Bucket,
          Key,
          ...(options?.responseContentDisposition
            ? { ResponseContentDisposition: options.responseContentDisposition }
            : {}),
          ...(options?.responseContentType
            ? { ResponseContentType: options.responseContentType }
            : {}),
          ...(responseCacheControl
            ? { ResponseCacheControl: responseCacheControl }
            : {}),
        }),
        { expiresIn, ...(signingDate ? { signingDate } : {}) },
      );
    },
    async exists(Key: string) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key }));
        return true;
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
        throw error;
      }
    },
    put(Key: string, Body: Buffer | Uint8Array, ContentType?: string) {
      return client.send(
        new PutObjectCommand({
          Bucket,
          Key,
          Body,
          ...(ContentType && { ContentType }),
          ...(BLOB_KEY_RE.test(Key) ? { CacheControl: IMMUTABLE_BLOB_CACHE_CONTROL } : {}),
        }),
      );
    },
    async hash(Key: string) {
      const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
      if (!Body) throw new Error('Missing object body');
      const hash = createHash('sha256');
      for await (const chunk of Body.transformToWebStream()) hash.update(chunk);
      return hash.digest('hex');
    },
  };
}
export type Storage = ReturnType<typeof storage>;
