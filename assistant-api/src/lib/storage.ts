import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { MATERIAL_CDN_ORIGIN } from '@scswiki/shared';
import { Readable } from 'node:stream';
import type { Env } from '../env';
import { ApiError, fail } from '../http/errors';

export interface Storage {
  head(key: string): Promise<{ size: number; etag: string } | null>;
  get(key: string): Promise<{ stream: Readable; etag: string }>;
  put(key: string, stream: Readable, size: number, mime: string, name: string): Promise<void>;
  copy(source: string, target: string, etag: string, mime: string, name: string): Promise<void>;
  delete(key: string): Promise<void>;
  presignPut(key: string, size: number, mime: string): Promise<string>;
  presignGet(key: string, name: string): Promise<string>;
  close?(): void;
  status?(): 'ok' | 'unavailable' | 'not_configured';
}
function disposition(name: string, inline = false) {
  const file = name.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 200);
  return (inline ? 'inline' : 'attachment') + '; filename="' + file + '"';
}
function metadata(mime: string, name: string) {
  return {
    ContentType: mime,
    ContentDisposition: disposition(name, /^(application\/pdf|image\/(png|jpeg|webp))$/.test(mime)),
    CacheControl: 'public, max-age=31536000, immutable',
  };
}
export function createStorage(env: Env): Storage {
  const {
    storageEndpoint: endpoint,
    storageAccessKeyId: accessKeyId,
    storageSecretAccessKey: secretAccessKey,
    storagePublicBucket: pub,
    storageQuarantineBucket: quarantine,
    storagePublicBaseUrl: base,
  } = env;
  let client: S3Client | undefined;
  let available = true;
  const configured = Boolean(
    endpoint &&
    accessKeyId &&
    secretAccessKey &&
    pub &&
    pub !== quarantine &&
    base === MATERIAL_CDN_ORIGIN,
  );
  const bucket = (Key: string) => {
    const Bucket = Key.startsWith('public/')
      ? pub
      : Key.startsWith('quarantine/')
        ? quarantine
        : undefined;
    if (!Bucket || /(?:^|\/)\.{1,2}(?:\/|$)|[\\\u0000-\u001f]/.test(Key))
      fail('storage_unavailable');
    return { Bucket, Key };
  };
  async function run<T>(action: (s3: S3Client) => Promise<T>): Promise<T> {
    if (!configured || !accessKeyId || !secretAccessKey) fail('storage_unavailable');
    try {
      client ??= new S3Client({
        endpoint,
        region: env.storageRegion,
        credentials: { accessKeyId, secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        forcePathStyle: env.storageForcePathStyle,
        maxAttempts: 2,
        requestHandler: { connectionTimeout: 2000, requestTimeout: 30_000 },
      });
      const result = await action(client);
      available = true;
      return result;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      available = false;
      fail('storage_unavailable');
    }
  }
  return {
    status: () => (!configured ? 'not_configured' : available ? 'ok' : 'unavailable'),
    close: () => client?.destroy(),
    head: (key) =>
      run(async (s3) => {
        try {
          const res = await s3.send(new HeadObjectCommand(bucket(key)), {
            abortSignal: AbortSignal.timeout(5000),
          });
          return { size: res.ContentLength ?? -1, etag: res.ETag ?? '' };
        } catch (error) {
          if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)
            return null;
          throw error;
        }
      }),
    get: (key) =>
      run(async (s3) => {
        const result = await s3.send(new GetObjectCommand(bucket(key)));
        if (!(result.Body instanceof Readable) || !result.ETag) fail('storage_unavailable');
        return { stream: result.Body, etag: result.ETag };
      }),
    put: (key, stream, size, mime, name) =>
      run(async (s3) => {
        if (!key.startsWith('public/')) fail('storage_unavailable');
        await s3.send(
          new PutObjectCommand({
            ...bucket(key),
            ...metadata(mime, name),
            ContentLength: size,
            Body: stream,
            IfNoneMatch: '*',
          }),
        );
      }),
    copy: (source, target, etag, mime, name) =>
      run(async (s3) => {
        if (!source.startsWith('quarantine/') || !target.startsWith('public/') || !etag)
          fail('storage_unavailable');
        await s3.send(
          new CopyObjectCommand({
            ...bucket(target),
            CopySource:
              bucket(source).Bucket + '/' + source.split('/').map(encodeURIComponent).join('/'),
            CopySourceIfMatch: etag,
            MetadataDirective: 'REPLACE',
            ...metadata(mime, name),
          }),
        );
      }),
    delete: (key) =>
      run(async (s3) => {
        await s3.send(new DeleteObjectCommand(bucket(key)));
      }),
    presignPut: (key, size, mime) =>
      run(async (s3) => {
        if (!key.startsWith('quarantine/')) fail('storage_unavailable');
        const signed = await getSignedUrl(
          s3,
          new PutObjectCommand({ ...bucket(key), ContentLength: size, ContentType: mime }),
          { expiresIn: 900, signableHeaders: new Set(['content-type', 'content-length']) },
        );
        const headers = new URL(signed).searchParams.get('X-Amz-SignedHeaders')?.split(';');
        if (!headers?.includes('content-length') || !headers.includes('content-type'))
          fail('storage_unavailable');
        return signed;
      }),
    presignGet: (key, name) =>
      run((s3) =>
        getSignedUrl(
          s3,
          new GetObjectCommand({ ...bucket(key), ResponseContentDisposition: disposition(name) }),
          { expiresIn: 300 },
        ),
      ),
  };
}
