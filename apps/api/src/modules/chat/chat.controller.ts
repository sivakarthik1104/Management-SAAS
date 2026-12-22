import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  createConversationSchema,
  sendMessageSchema,
} from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import {
  JwtAuthGuard,
  OrgContextGuard,
  WorkspaceAccessGuard,
} from '../../common/guards/auth.guards';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { LlmService, type ChatTurn } from '../../llm/llm.service';
import { RagService } from '../rag/rag.service';
import { QuotaService } from '../billing/quota.service';
import { env } from '../../config/env';

@Controller('orgs/:orgId/workspaces/:wsId/conversations')
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceAccessGuard)
export class ChatController {
  constructor(
    private readonly db: DatabaseService,
    private readonly llm: LlmService,
    private readonly rag: RagService,
    private readonly quota: QuotaService,
  ) {}

  @Get()
  async list(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @CurrentUser() user: AuthUser,
  ) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT id, title, document_filter_ids AS "documentFilterIds",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM conversations
         WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3
         ORDER BY updated_at DESC`,
        [orgId, wsId, user.id],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Post()
  async create(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createConversationSchema))
    body: { title?: string; documentFilterIds?: string[] },
  ) {
    return this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `INSERT INTO conversations (org_id, workspace_id, user_id, title, document_filter_ids)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, title, document_filter_ids AS "documentFilterIds",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          orgId,
          wsId,
          user.id,
          body.title?.trim() || 'New conversation',
          body.documentFilterIds ?? null,
        ],
      );
      return res.rows[0];
    });
  }

  @Get(':convId')
  async get(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('convId') convId: string,
  ) {
    const result = await this.db.withTenant(orgId, async (client) => {
      const convRes = await client.query(
        `SELECT id, title, document_filter_ids AS "documentFilterIds",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM conversations
         WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [convId, orgId, wsId],
      );
      if (convRes.rowCount === 0) return null;

      const msgRes = await client.query(
        `SELECT m.id, m.role, m.content, m.model,
                m.prompt_tokens AS "promptTokens",
                m.completion_tokens AS "completionTokens",
                m.latency_ms AS "latencyMs",
                m.created_at AS "createdAt",
                COALESCE(
                  (SELECT json_agg(
                     json_build_object(
                       'index', c.citation_index,
                       'documentId', c.document_id,
                       'documentTitle', d.title,
                       'chunkId', c.chunk_id,
                       'pageNumber', c.page_number,
                       'sectionTitle', c.section_title,
                       'excerpt', c.excerpt,
                       'score', c.score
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
        [convId],
      );

      return { conversation: convRes.rows[0], messages: msgRes.rows };
    });

    if (!result) throw new NotFoundException('Conversation not found.');
    return result;
  }

  @Post(':convId/messages')
  async sendMessage(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('convId') convId: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(sendMessageSchema))
    body: { content: string; documentFilterIds?: string[] },
    @Res() res: Response,
  ) {
    await this.quota.assertTokenQuota(orgId);

    const convData = await this.db.withTenant(orgId, async (client) => {
      const cRes = await client.query<{
        id: string;
        title: string;
        document_filter_ids: string[] | null;
      }>(
        `SELECT id, title, document_filter_ids
         FROM conversations WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [convId, orgId, wsId],
      );
      if (cRes.rowCount === 0) return null;

      const histRes = await client.query<{ role: 'user' | 'assistant'; content: string }>(
        `SELECT role, content FROM messages
         WHERE conversation_id = $1 AND role IN ('user', 'assistant')
         ORDER BY created_at DESC LIMIT 6`,
        [convId],
      );

      await client.query(
        `INSERT INTO messages (org_id, conversation_id, role, content)
         VALUES ($1, $2, 'user', $3)`,
        [orgId, convId, body.content],
      );

      if (cRes.rows[0].title === 'New conversation') {
        await client.query(
          `UPDATE conversations SET title = $1, updated_at = now() WHERE id = $2`,
          [body.content.slice(0, 80), convId],
        );
      } else {
        await client.query(
          `UPDATE conversations SET updated_at = now() WHERE id = $1`,
          [convId],
        );
      }

      return {
        conv: cRes.rows[0],
        history: histRes.rows.reverse() as ChatTurn[],
      };
    });

    if (!convData) {
      throw new NotFoundException('Conversation not found.');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const startMs = Date.now();
    try {
      const embed = await this.llm.embedText(body.content);
      await this.quota.recordUsageEvent({
        orgId,
        workspaceId: wsId,
        userId: user.id,
        eventType: 'embedding',
        provider: env.llmProvider,
        model: embed.model,
        inputTokens: embed.tokens,
      });

      const docFilters =
        body.documentFilterIds ?? convData.conv.document_filter_ids ?? null;
      const sources = await this.rag.hybridSearch({
        orgId,
        workspaceId: wsId,
        queryText: body.content,
        queryEmbedding: embed.embedding,
        documentFilterIds: docFilters,
        limit: 8,
      });

      writeEvent('sources', { sources });

      const prompt = this.rag.buildPrompt(
        convData.history,
        body.content,
        sources,
      );
      const completion = await this.llm.streamChat(prompt, sources, (delta) => {
        writeEvent('delta', { text: delta });
      });

      const latencyMs = Date.now() - startMs;
      const validCitations = this.rag.extractValidCitations(
        completion.text,
        sources,
      );

      const savedMessageId = await this.db.withTenant(orgId, async (client) => {
        const msgRes = await client.query<{ id: string }>(
          `INSERT INTO messages (
             org_id, conversation_id, role, content, model,
             prompt_tokens, completion_tokens, latency_ms
           ) VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            orgId,
            convId,
            completion.text,
            completion.model,
            completion.promptTokens,
            completion.completionTokens,
            latencyMs,
          ],
        );
        const msgId = msgRes.rows[0].id;
        for (const c of validCitations) {
          await client.query(
            `INSERT INTO message_citations (
               org_id, message_id, document_id, chunk_id, citation_index,
               page_number, section_title, excerpt, score
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              orgId,
              msgId,
              c.documentId,
              c.chunkId,
              c.index,
              c.pageNumber,
              c.sectionTitle,
              c.excerpt,
              c.score,
            ],
          );
        }
        return msgId;
      });

      await this.quota.recordUsageEvent({
        orgId,
        workspaceId: wsId,
        userId: user.id,
        eventType: 'chat',
        provider: env.llmProvider,
        model: completion.model,
        inputTokens: completion.promptTokens,
        outputTokens: completion.completionTokens,
      });

      writeEvent('done', {
        messageId: savedMessageId,
        model: completion.model,
        usage: {
          promptTokens: completion.promptTokens,
          completionTokens: completion.completionTokens,
        },
        latencyMs,
        citations: validCitations,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Streaming failed.';
      writeEvent('error', { code: 'RAG_ERROR', message: msg });
    } finally {
      res.end();
    }
  }

  @Patch(':convId')
  async update(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('convId') convId: string,
    @Body() body: { title?: string; documentFilterIds?: string[] | null },
  ) {
    const updated = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `UPDATE conversations
         SET title = COALESCE($1, title),
             document_filter_ids = CASE WHEN $2::boolean THEN $3::uuid[] ELSE document_filter_ids END,
             updated_at = now()
         WHERE id = $4 AND org_id = $5 AND workspace_id = $6
         RETURNING id, title, document_filter_ids AS "documentFilterIds", updated_at AS "updatedAt"`,
        [
          body.title?.trim().slice(0, 200) || null,
          body.documentFilterIds !== undefined,
          body.documentFilterIds ?? null,
          convId,
          orgId,
          wsId,
        ],
      );
      return res.rows[0] ?? null;
    });
    if (!updated) throw new NotFoundException('Conversation not found.');
    return updated;
  }

  @Delete(':convId')
  async remove(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('convId') convId: string,
  ) {
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `DELETE FROM conversations WHERE id = $1 AND org_id = $2 AND workspace_id = $3`,
        [convId, orgId, wsId],
      );
    });
    return { ok: true };
  }
}
