import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { presignUploadSchema } from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import {
  JwtAuthGuard,
  OrgContextGuard,
  RolesGuard,
  WorkspaceAccessGuard,
} from '../../common/guards/auth.guards';
import {
  CurrentUser,
  Roles,
  type AuthUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { StorageService } from '../../storage/storage.service';
import { RedisService } from '../../queue/redis.service';
import { QuotaService } from '../billing/quota.service';
import { AuditService } from '../audit/audit.service';
import { env } from '../../config/env';
import { signFileToken } from './document-file.controller';

@Controller('orgs/:orgId/workspaces/:wsId/documents')
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceAccessGuard)
export class DocumentsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly storage: StorageService,
    private readonly redis: RedisService,
    private readonly quota: QuotaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Param('orgId') orgId: string, @Param('wsId') wsId: string) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT id, title, original_name AS "originalName", mime_type AS "mimeType",
                size_bytes AS "sizeBytes", page_count AS "pageCount",
                chunk_count AS "chunkCount", status, error_message AS "errorMessage",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM documents
         WHERE org_id = $1 AND workspace_id = $2
         ORDER BY created_at DESC`,
        [orgId, wsId],
      );
      return res.rows;
    });
    return { data: rows };
  }

  /**
   * Reliable server-side upload endpoint (avoids browser-to-S3 CORS and AWS SDK
   * presigned checksum quirks on Supabase Storage / Cloudflare R2).
   */
  @Post('upload')
  @UseGuards(RolesGuard)
  @Roles('member')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }),
  )
  async uploadDirect(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @CurrentUser() user: AuthUser,
    @UploadedFile()
    file:
      | {
          originalname: string;
          mimetype: string;
          size: number;
          buffer: Buffer;
        }
      | undefined,
  ) {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('No file uploaded.');
    }

    const lowerName = file.originalname.toLowerCase();
    const mimeType =
      file.mimetype && file.mimetype !== 'application/octet-stream'
        ? file.mimetype
        : lowerName.endsWith('.pdf')
          ? 'application/pdf'
          : lowerName.endsWith('.docx')
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : lowerName.endsWith('.md')
              ? 'text/markdown'
              : 'text/plain';

    await this.quota.assertCanUpload(orgId, file.size);

    if (
      mimeType === 'application/pdf' &&
      !file.buffer.subarray(0, 4).equals(Buffer.from('%PDF'))
    ) {
      throw new BadRequestException({
        code: 'INVALID_FILE_SIGNATURE',
        message: 'Uploaded file is not a valid PDF.',
      });
    }
    if (
      mimeType ===
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
      !(file.buffer[0] === 0x50 && file.buffer[1] === 0x4b)
    ) {
      throw new BadRequestException({
        code: 'INVALID_FILE_SIGNATURE',
        message: 'Uploaded file is not a valid DOCX archive.',
      });
    }

    const documentId = crypto.randomUUID();
    const usePostgres = env.storageProvider === 'postgres';
    const storageKey = usePostgres
      ? `pg://${orgId}/${wsId}/${documentId}`
      : this.storage.buildStorageKey(orgId, wsId, documentId, file.originalname);
    const title = file.originalname.replace(/\.[^/.]+$/, '').slice(0, 180);

    if (!usePostgres) {
      try {
        await this.storage.uploadBuffer(storageKey, file.buffer, mimeType);
      } catch (err) {
        console.error('[UPLOAD S3 ERROR]', err);
        throw new BadRequestException({
          code: 'STORAGE_UPLOAD_FAILED',
          message:
            err instanceof Error
              ? `Storage upload failed: ${err.message}`
              : 'Storage upload failed.',
        });
      }
    }

    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `INSERT INTO documents (
           id, org_id, workspace_id, uploaded_by, title, original_name,
           mime_type, size_bytes, storage_key, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued')`,
        [
          documentId,
          orgId,
          wsId,
          user.id,
          title,
          file.originalname,
          mimeType,
          file.size,
          storageKey,
        ],
      );
      if (usePostgres) {
        await client.query(
          `INSERT INTO document_files (document_id, org_id, mime_type, content)
           VALUES ($1, $2, $3, $4)`,
          [documentId, orgId, mimeType, file.buffer],
        );
      }
    });

    await this.redis.enqueueIngestJob({
      jobId: crypto.randomUUID(),
      documentId,
      orgId,
      workspaceId: wsId,
      uploadedBy: user.id,
      storageKey,
      mimeType,
      originalName: file.originalname,
      attempt: 1,
      enqueuedAt: new Date().toISOString(),
    });

    await this.quota.recordUsageEvent({
      orgId,
      workspaceId: wsId,
      userId: user.id,
      eventType: 'storage_add',
      storageDeltaBytes: file.size,
    });

    await this.redis.publishDocumentEvent({
      documentId,
      orgId,
      workspaceId: wsId,
      status: 'queued',
      updatedAt: new Date().toISOString(),
    });

    return { documentId, status: 'queued' };
  }

  @Post('presign')
  @UseGuards(RolesGuard)
  @Roles('member')
  async presign(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(presignUploadSchema))
    body: {
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      title?: string;
    },
  ) {
    await this.quota.assertCanUpload(orgId, body.sizeBytes);

    const documentId = crypto.randomUUID();
    const storageKey = this.storage.buildStorageKey(
      orgId,
      wsId,
      documentId,
      body.fileName,
    );
    const title =
      body.title?.trim() || body.fileName.replace(/\.[^/.]+$/, '').slice(0, 180);

    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `INSERT INTO documents (
           id, org_id, workspace_id, uploaded_by, title, original_name,
           mime_type, size_bytes, storage_key, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_upload')`,
        [
          documentId,
          orgId,
          wsId,
          user.id,
          title,
          body.fileName,
          body.mimeType,
          body.sizeBytes,
          storageKey,
        ],
      );
    });

    const uploadUrl = await this.storage.createPresignedPutUrl(
      storageKey,
      body.mimeType,
      300,
    );

    return {
      documentId,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': body.mimeType },
      expiresInSeconds: 300,
    };
  }

  @Post(':docId/confirm')
  @UseGuards(RolesGuard)
  @Roles('member')
  async confirm(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('docId') docId: string,
    @CurrentUser() user: AuthUser,
  ) {
    const doc = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query<{
        id: string;
        storage_key: string;
        mime_type: string;
        original_name: string;
        status: string;
      }>(
        `SELECT id, storage_key, mime_type, original_name, status
         FROM documents
         WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [docId, orgId, wsId],
      );
      return res.rows[0] ?? null;
    });

    if (!doc) throw new NotFoundException('Document not found.');

    const head = await this.storage.headObject(doc.storage_key);
    await this.quota.assertCanUpload(orgId, head.contentLength);

    // Light magic-byte validation for PDF and DOCX (ZIP container)
    const prefix = await this.storage.readPrefixBytes(doc.storage_key, 8);
    if (doc.mime_type === 'application/pdf') {
      if (!prefix.subarray(0, 4).equals(Buffer.from('%PDF'))) {
        throw new BadRequestException({
          code: 'INVALID_FILE_SIGNATURE',
          message: 'Uploaded file is not a valid PDF.',
        });
      }
    } else if (
      doc.mime_type ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      if (!(prefix[0] === 0x50 && prefix[1] === 0x4b)) {
        throw new BadRequestException({
          code: 'INVALID_FILE_SIGNATURE',
          message: 'Uploaded file is not a valid DOCX archive.',
        });
      }
    }

    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `UPDATE documents
         SET status = 'queued', size_bytes = $1, error_message = NULL, updated_at = now()
         WHERE id = $2 AND org_id = $3`,
        [head.contentLength, doc.id, orgId],
      );
    });

    await this.redis.enqueueIngestJob({
      jobId: crypto.randomUUID(),
      documentId: doc.id,
      orgId,
      workspaceId: wsId,
      uploadedBy: user.id,
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalName: doc.original_name,
      attempt: 1,
      enqueuedAt: new Date().toISOString(),
    });

    await this.quota.recordUsageEvent({
      orgId,
      workspaceId: wsId,
      userId: user.id,
      eventType: 'storage_add',
      storageDeltaBytes: head.contentLength,
    });

    await this.redis.publishDocumentEvent({
      documentId: doc.id,
      orgId,
      workspaceId: wsId,
      status: 'queued',
      updatedAt: new Date().toISOString(),
    });

    return { documentId: doc.id, status: 'queued' };
  }

  @Post(':docId/retry')
  @UseGuards(RolesGuard)
  @Roles('member')
  async retry(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('docId') docId: string,
    @CurrentUser() user: AuthUser,
  ) {
    const doc = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query<{
        id: string;
        storage_key: string;
        mime_type: string;
        original_name: string;
      }>(
        `UPDATE documents
         SET status = 'queued', error_message = NULL, updated_at = now()
         WHERE id = $1 AND org_id = $2 AND workspace_id = $3
         RETURNING id, storage_key, mime_type, original_name`,
        [docId, orgId, wsId],
      );
      return res.rows[0] ?? null;
    });
    if (!doc) throw new NotFoundException('Document not found.');

    await this.redis.enqueueIngestJob({
      jobId: crypto.randomUUID(),
      documentId: doc.id,
      orgId,
      workspaceId: wsId,
      uploadedBy: user.id,
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalName: doc.original_name,
      attempt: 1,
      enqueuedAt: new Date().toISOString(),
    });

    return { documentId: doc.id, status: 'queued' };
  }

  @Get(':docId/download')
  async download(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('docId') docId: string,
    @Req() req: Request,
  ) {
    const doc = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query<{
        storage_key: string;
        original_name: string;
        mime_type: string;
      }>(
        `SELECT storage_key, original_name, mime_type
         FROM documents
         WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [docId, orgId, wsId],
      );
      return res.rows[0] ?? null;
    });
    if (!doc) throw new NotFoundException('Document not found.');

    if (doc.storage_key.startsWith('pg://')) {
      const proto =
        (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ||
        req.protocol ||
        'https';
      const host = req.get('host');
      const token = signFileToken(orgId, docId, 900);
      return {
        url: `${proto}://${host}/api/v1/documents/${docId}/file?token=${encodeURIComponent(token)}`,
        mimeType: doc.mime_type,
        fileName: doc.original_name,
      };
    }

    const url = await this.storage.createPresignedGetUrl(
      doc.storage_key,
      doc.original_name,
      900,
    );
    return { url, mimeType: doc.mime_type, fileName: doc.original_name };
  }

  /** SSE live stream of document ingestion status changes in this workspace. */
  @Get('events')
  async events(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sub = this.redis.createSubscriber();
    const channel = `doc:events:${orgId}`;
    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15_000);

    sub.on('message', (_chan, raw) => {
      try {
        const parsed = JSON.parse(raw) as { workspaceId?: string };
        if (parsed.workspaceId === wsId) {
          res.write(`event: status\ndata: ${raw}\n\n`);
        }
      } catch {
        // ignore malformed pub/sub message
      }
    });

    await sub.subscribe(channel);
    res.on('close', () => {
      clearInterval(keepalive);
      sub.unsubscribe(channel).catch(() => undefined);
      sub.quit().catch(() => sub.disconnect());
    });
  }

  @Delete(':docId')
  @UseGuards(RolesGuard)
  @Roles('member')
  async remove(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('docId') docId: string,
    @CurrentUser() user: AuthUser,
  ) {
    const doc = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query<{
        id: string;
        storage_key: string;
        size_bytes: string;
      }>(
        `DELETE FROM documents
         WHERE id = $1 AND org_id = $2 AND workspace_id = $3
         RETURNING id, storage_key, size_bytes`,
        [docId, orgId, wsId],
      );
      return res.rows[0] ?? null;
    });
    if (!doc) throw new NotFoundException('Document not found.');

    if (!doc.storage_key.startsWith('pg://')) {
      await this.storage.deleteObject(doc.storage_key).catch(() => undefined);
    }
    await this.quota.recordUsageEvent({
      orgId,
      workspaceId: wsId,
      userId: user.id,
      eventType: 'storage_del',
      storageDeltaBytes: -Number(doc.size_bytes),
    });
    await this.audit.log({
      orgId,
      actorId: user.id,
      action: 'document.deleted',
      targetType: 'document',
      targetId: docId,
    });
    return { ok: true };
  }
}
