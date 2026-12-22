import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { DatabaseService } from '../../common/db/database.service';
import {
  JwtAuthGuard,
  OrgContextGuard,
  RolesGuard,
} from '../../common/guards/auth.guards';
import { Roles } from '../../common/decorators/auth.decorators';
import { QuotaService } from '../billing/quota.service';
import { RollupService } from './rollup.service';

@Controller('orgs/:orgId/admin')
@UseGuards(JwtAuthGuard, OrgContextGuard, RolesGuard)
@Roles('admin')
export class AnalyticsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly quota: QuotaService,
    private readonly rollups: RollupService,
  ) {}

  @Get('analytics/overview')
  async overview(@Param('orgId') orgId: string) {
    const plan = await this.quota.getOrgPlan(orgId);

    const data = await this.db.withTenant(orgId, async (client) => {
      const tokenRes = await client.query<{
        input_tokens: string;
        output_tokens: string;
        cost: string;
      }>(
        `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(estimated_cost_usd), 0) AS cost
         FROM usage_events
         WHERE org_id = $1 AND created_at >= now() - INTERVAL '30 days'`,
        [orgId],
      );

      const docRes = await client.query<{
        total: number;
        ready: number;
        processing: number;
        failed: number;
        storage_bytes: string;
      }>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'ready')::int AS ready,
                COUNT(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS processing,
                COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
                COALESCE(SUM(size_bytes), 0) AS storage_bytes
         FROM documents WHERE org_id = $1`,
        [orgId],
      );

      const chatRes = await client.query<{
        messages: number;
        avg_latency_ms: number | null;
      }>(
        `SELECT COUNT(*)::int AS messages,
                ROUND(AVG(latency_ms))::int AS avg_latency_ms
         FROM messages
         WHERE org_id = $1 AND role = 'assistant'
           AND created_at >= now() - INTERVAL '30 days'`,
        [orgId],
      );

      return {
        tokens: {
          input: Number(tokenRes.rows[0]?.input_tokens ?? 0),
          output: Number(tokenRes.rows[0]?.output_tokens ?? 0),
          quota: plan.maxMonthlyTokens,
        },
        estimatedCostUsd: Number(Number(tokenRes.rows[0]?.cost ?? 0).toFixed(4)),
        documents: {
          total: docRes.rows[0]?.total ?? 0,
          ready: docRes.rows[0]?.ready ?? 0,
          processing: docRes.rows[0]?.processing ?? 0,
          failed: docRes.rows[0]?.failed ?? 0,
        },
        storageBytes: {
          used: Number(docRes.rows[0]?.storage_bytes ?? 0),
          quota: plan.maxStorageBytes,
        },
        chat: {
          messages: chatRes.rows[0]?.messages ?? 0,
          avgLatencyMs: chatRes.rows[0]?.avg_latency_ms ?? 0,
        },
        plan: { id: plan.planId, status: plan.status },
      };
    });

    return data;
  }

  @Get('analytics/usage')
  async usageSeries(
    @Param('orgId') orgId: string,
    @Query('days') daysParam?: string,
  ) {
    const days = Math.min(90, Math.max(7, Number(daysParam ?? 30) || 30));
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                COALESCE(SUM(input_tokens), 0)::bigint AS "inputTokens",
                COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens",
                COALESCE(SUM(estimated_cost_usd), 0)::numeric(12,6) AS "costUsd",
                COUNT(*) FILTER (WHERE event_type = 'chat')::int AS "chatRequests"
         FROM usage_events
         WHERE org_id = $1 AND created_at >= now() - ($2::int || ' days')::interval
         GROUP BY 1
         ORDER BY 1 ASC`,
        [orgId, days],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Get('analytics/models')
  async byModel(@Param('orgId') orgId: string) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT COALESCE(model, 'unknown') AS model,
                event_type AS "eventType",
                COUNT(*)::int AS requests,
                COALESCE(SUM(input_tokens), 0)::bigint AS "inputTokens",
                COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens",
                COALESCE(SUM(estimated_cost_usd), 0)::numeric(12,6) AS "costUsd"
         FROM usage_events
         WHERE org_id = $1 AND event_type IN ('chat', 'embedding')
           AND created_at >= now() - INTERVAL '30 days'
         GROUP BY 1, 2
         ORDER BY "costUsd" DESC, requests DESC`,
        [orgId],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Get('analytics/top-users')
  async topUsers(@Param('orgId') orgId: string) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT e.user_id AS "userId",
                COALESCE(u.full_name, 'System') AS "fullName",
                u.email,
                COUNT(*) FILTER (WHERE e.event_type = 'chat')::int AS "chatRequests",
                COALESCE(SUM(e.input_tokens + e.output_tokens), 0)::bigint AS "totalTokens",
                COALESCE(SUM(e.estimated_cost_usd), 0)::numeric(12,6) AS "costUsd"
         FROM usage_events e
         LEFT JOIN users u ON u.id = e.user_id
         WHERE e.org_id = $1
           AND e.event_type IN ('chat', 'embedding')
           AND e.created_at >= now() - INTERVAL '30 days'
         GROUP BY 1, 2, 3
         ORDER BY "totalTokens" DESC
         LIMIT 10`,
        [orgId],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Post('analytics/rollups/refresh')
  async refreshRollups(@Param('orgId') orgId: string) {
    await this.rollups.refreshOrgRollup(orgId, 90);
    return { ok: true, refreshedAt: new Date().toISOString() };
  }

  @Get('audit-logs')
  async auditLogs(
    @Param('orgId') orgId: string,
    @Query('limit') limitParam?: string,
  ) {
    const limit = Math.min(100, Math.max(10, Number(limitParam ?? 40) || 40));
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT a.id, a.action, a.target_type AS "targetType", a.target_id AS "targetId",
                a.metadata, a.created_at AS "createdAt",
                u.email AS "actorEmail", u.full_name AS "actorName"
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.org_id = $1
         ORDER BY a.created_at DESC
         LIMIT $2`,
        [orgId, limit],
      );
      return res.rows;
    });
    return { data: rows };
  }
}
