import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { resolveSecret } from '../livekit/adapter.js';

/** What the Console knows about a storage target. The keys themselves are resolved at use time. */
export type StorageTarget = {
  id: string;
  bucket: string;
  region: string;
  endpoint: string | null;
  forcePathStyle: boolean;
  pathPrefix: string;
  credentialsRef: string;
};

export type S3Credentials = { accessKeyId: string; secretAccessKey: string };

/** R5: `<REF>_ACCESS_KEY_ID` / `<REF>_SECRET_ACCESS_KEY` from SECRETS_DIR or the environment. */
export function resolveS3Credentials(ref: string, secretsDir?: string): S3Credentials {
  return {
    accessKeyId: resolveSecret(`${ref}_ACCESS_KEY_ID`, process.env, secretsDir),
    secretAccessKey: resolveSecret(`${ref}_SECRET_ACCESS_KEY`, process.env, secretsDir),
  };
}

/** Object key under the target's prefix, without a leading slash. */
export function objectKey(t: Pick<StorageTarget, 'pathPrefix'>, rest: string): string {
  const prefix = t.pathPrefix.replace(/^\/+|\/+$/g, '');
  return prefix ? `${prefix}/${rest}` : rest;
}

/** The narrow S3 surface the services use; tests replace it. */
export interface ObjectStore {
  test(t: StorageTarget): Promise<void>;
  presignGet(
    t: StorageTarget,
    key: string,
    seconds: number,
    downloadName?: string,
  ): Promise<string>;
  delete(t: StorageTarget, key: string): Promise<void>;
  credentials(t: StorageTarget): S3Credentials;
}

export class S3ObjectStore implements ObjectStore {
  constructor(private readonly secretsDir?: string) {}

  credentials(t: StorageTarget): S3Credentials {
    return resolveS3Credentials(t.credentialsRef, this.secretsDir);
  }

  private client(t: StorageTarget): S3Client {
    return new S3Client({
      region: t.region || 'us-east-1',
      ...(t.endpoint ? { endpoint: t.endpoint } : {}),
      forcePathStyle: t.forcePathStyle,
      credentials: this.credentials(t),
    });
  }

  /** Writes and removes a small object: proves the bucket, the keys and the write permission. */
  async test(t: StorageTarget): Promise<void> {
    const s3 = this.client(t);
    const key = objectKey(t, `.livekit-console-test-${Date.now()}`);
    try {
      await s3.send(new PutObjectCommand({ Bucket: t.bucket, Key: key, Body: 'ok' }));
      await s3.send(new DeleteObjectCommand({ Bucket: t.bucket, Key: key }));
    } finally {
      s3.destroy();
    }
  }

  async presignGet(t: StorageTarget, key: string, seconds: number, downloadName?: string) {
    const s3 = this.client(t);
    try {
      return await getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: t.bucket,
          Key: key,
          ...(downloadName
            ? {
                ResponseContentDisposition: `attachment; filename="${downloadName.replace(/["\\]/g, '_')}"`,
              }
            : {}),
        }),
        { expiresIn: seconds },
      );
    } finally {
      s3.destroy();
    }
  }

  async delete(t: StorageTarget, key: string): Promise<void> {
    const s3 = this.client(t);
    try {
      await s3.send(new DeleteObjectCommand({ Bucket: t.bucket, Key: key }));
    } finally {
      s3.destroy();
    }
  }
}
