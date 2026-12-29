import { Injectable } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env';

@Injectable()
export class StorageService {
  private readonly internalClient: S3Client;
  private readonly publicClient: S3Client;

  constructor() {
    const baseConfig = {
      region: env.s3Region,
      forcePathStyle: env.s3ForcePathStyle,
      credentials: {
        accessKeyId: env.s3AccessKeyId,
        secretAccessKey: env.s3SecretAccessKey,
      },
    };
    this.internalClient = new S3Client({
      ...baseConfig,
      endpoint: env.s3Endpoint,
    });
    this.publicClient = new S3Client({
      ...baseConfig,
      endpoint: env.s3PublicEndpoint,
    });
  }

  buildStorageKey(
    orgId: string,
    workspaceId: string,
    documentId: string,
    fileName: string,
  ): string {
    const sanitized = fileName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 120);
    return `orgs/${orgId}/workspaces/${workspaceId}/docs/${documentId}/${sanitized}`;
  }

  async uploadBuffer(
    key: string,
    body: Buffer,
    mimeType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: env.s3Bucket,
        Key: key,
        Body: body,
        ContentType: mimeType,
      }),
    );
  }

  async createPresignedPutUrl(
    key: string,
    mimeType: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: env.s3Bucket,
      Key: key,
      ContentType: mimeType,
    });
    return getSignedUrl(this.publicClient, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async createPresignedGetUrl(
    key: string,
    downloadName?: string,
    expiresInSeconds = 900,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: env.s3Bucket,
      Key: key,
      ...(downloadName
        ? { ResponseContentDisposition: `inline; filename="${downloadName.replace(/"/g, '')}"` }
        : {}),
    });
    return getSignedUrl(this.publicClient, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async headObject(
    key: string,
  ): Promise<{ contentLength: number; contentType: string | undefined }> {
    const res = await this.internalClient.send(
      new HeadObjectCommand({ Bucket: env.s3Bucket, Key: key }),
    );
    return {
      contentLength: res.ContentLength ?? 0,
      contentType: res.ContentType,
    };
  }

  async readPrefixBytes(key: string, bytes = 8): Promise<Buffer> {
    const res = await this.internalClient.send(
      new GetObjectCommand({
        Bucket: env.s3Bucket,
        Key: key,
        Range: `bytes=0-${Math.max(0, bytes - 1)}`,
      }),
    );
    if (!res.Body) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: key }),
    );
  }
}
