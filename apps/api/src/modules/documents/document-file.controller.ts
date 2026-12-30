import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import crypto from 'node:crypto';
import { DatabaseService } from '../../common/db/database.service';
import { env } from '../../config/env';

export function signFileToken(
  orgId: string,
  documentId: string,
  ttlSeconds = 900,
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${orgId}.${documentId}.${exp}`;
  const sig = crypto
    .createHmac('sha256', env.jwtAccessSecret)
    .update(payload)
    .digest('base64url');
  return Buffer.from(`${payload}.${sig}`).toString('base64url');
}

export function verifyFileToken(
  token: string,
  expectedDocId: string,
): { orgId: string; documentId: string } {
  let decoded = '';
  try {
    decoded = Buffer.from(token, 'base64url').toString('utf8');
  } catch {
    throw new UnauthorizedException('Invalid preview token.');
  }
  const parts = decoded.split('.');
  if (parts.length !== 4) {
    throw new UnauthorizedException('Invalid preview token.');
  }
  const [orgId, documentId, expStr, providedSig] = parts;
  if (documentId !== expectedDocId) {
    throw new UnauthorizedException('Token does not match document.');
  }
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    throw new UnauthorizedException('Preview link expired.');
  }
  const payload = `${orgId}.${documentId}.${expStr}`;
  const expectedSig = crypto
    .createHmac('sha256', env.jwtAccessSecret)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(expectedSig, 'utf8');
  const b = Buffer.from(providedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Invalid preview signature.');
  }
  return { orgId, documentId };
}

/** Streams Postgres-stored documents using short-lived HMAC-signed URLs for iframe preview. */
@Controller('documents')
export class DocumentFileController {
  constructor(private readonly db: DatabaseService) {}

  @Get(':docId/file')
  async streamFile(
    @Param('docId') docId: string,
    @Query('token') token: string | undefined,
    @Res() res: Response,
  ) {
    if (!token) throw new UnauthorizedException('Missing preview token.');
    const { orgId } = verifyFileToken(token, docId);

    const row = await this.db.withTenant(orgId, async (client) => {
      const r = await client.query<{
        content: Buffer;
        mime_type: string;
        original_name: string;
      }>(
        `SELECT f.content, f.mime_type, d.original_name
         FROM document_files f
         JOIN documents d ON d.id = f.document_id
         WHERE f.document_id = $1 AND f.org_id = $2`,
        [docId, orgId],
      );
      return r.rows[0] ?? null;
    });

    if (!row) throw new NotFoundException('Document file not found.');
    const safeName = row.original_name.replace(/"/g, '');
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(row.content);
  }
}
