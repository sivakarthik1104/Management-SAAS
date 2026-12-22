import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import { createShareSchema } from '@ks/shared';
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
import { RedisService } from '../../queue/redis.service';

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

@Controller()
export class SharesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  @Post('orgs/:orgId/workspaces/:wsId/conversations/:convId/shares')
  @UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceAccessGuard, RolesGuard)
  @Roles('member')
  async createShare(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('convId') convId: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createShareSchema))
    body: { scope: 'org' | 'public_link'; expiresInDays?: number },
  ) {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const share = await this.db.withTenant(orgId, async (client) => {
      const exists = await client.query(
        `SELECT 1 FROM conversations WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [convId, orgId, wsId],
      );
      if (exists.rowCount === 0) return null;

      const res = await client.query(
        `INSERT INTO conversation_shares (org_id, conversation_id, token_hash, scope, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, scope, expires_at AS "expiresAt", created_at AS "createdAt"`,
        [orgId, convId, tokenHash, body.scope, user.id, expiresAt],
      );
      return res.rows[0];
    });

    if (!share) throw new NotFoundException('Conversation not found.');
    return {
      ...share,
      shareToken: rawToken,
      sharePath: `/share/${rawToken}`,
    };
  }

  @Delete('orgs/:orgId/workspaces/:wsId/conversations/:convId/shares/:shareId')
  @UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceAccessGuard, RolesGuard)
  @Roles('member')
  async revokeShare(
    @Param('orgId') orgId: string,
    @Param('shareId') shareId: string,
  ) {
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `UPDATE conversation_shares SET revoked_at = now() WHERE id = $1 AND org_id = $2`,
        [shareId, orgId],
      );
    });
    return { ok: true };
  }

  /** Public read-only shared conversation endpoint (rate limited). */
  @Get('shares/:token')
  async resolvePublicShare(@Param('token') token: string) {
    const allowed = await this.redis
      .checkRateLimit(`rl:share:${token.slice(0, 12)}`, 30, 60)
      .catch(() => true);
    if (!allowed) {
      throw new NotFoundException('Share temporarily rate-limited.');
    }

    const tokenHash = hashToken(token);
    const metaRes = await this.db.query<{
      share_id: string;
      org_id: string;
      conversation_id: string;
      scope: string;
      expires_at: Date | null;
    }>(`SELECT * FROM resolve_share_token($1)`, [tokenHash]);
    const meta = metaRes.rows[0];
    if (!meta || meta.scope !== 'public_link') {
      throw new NotFoundException('Shared conversation not found or expired.');
    }

    const payload = await this.db.withTenant(meta.org_id, async (client) => {
      const convRes = await client.query<{
        title: string;
        created_at: Date;
      }>(`SELECT title, created_at FROM conversations WHERE id = $1`, [
        meta.conversation_id,
      ]);
      const msgRes = await client.query(
        `SELECT m.id, m.role, m.content, m.created_at AS "createdAt",
                COALESCE(
                  (SELECT json_agg(
                     json_build_object(
                       'index', c.citation_index,
                       'documentTitle', d.title,
                       'pageNumber', c.page_number,
                       'sectionTitle', c.section_title,
                       'excerpt', c.excerpt
                     ) ORDER BY c.citation_index ASC
                   )
                   FROM message_citations c
                   JOIN documents d ON d.id = c.document_id
                   WHERE c.message_id = m.id),
                  '[]'::json
                ) AS citations
         FROM messages m
         WHERE m.conversation_id = $1
         ORDER BY m.created_at ASC`,
        [meta.conversation_id],
      );
      return {
        title: convRes.rows[0]?.title ?? 'Shared conversation',
        createdAt: convRes.rows[0]?.created_at ?? null,
        expiresAt: meta.expires_at,
        messages: msgRes.rows,
      };
    });

    return payload;
  }
}
