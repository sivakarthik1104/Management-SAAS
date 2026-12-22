import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { estimateCostUsd } from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import { RedisService } from '../../queue/redis.service';

export interface OrgQuotaSnapshot {
  planId: string;
  maxSeats: number;
  maxWorkspaces: number;
  maxStorageBytes: number;
  maxMonthlyTokens: number;
  maxFileSizeBytes: number;
  status: string;
}

@Injectable()
export class QuotaService {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  async getOrgPlan(orgId: string): Promise<OrgQuotaSnapshot> {
    const res = await this.db.query<{
      plan_id: string;
      status: string;
      max_seats: number;
      max_workspaces: number;
      max_storage_bytes: string;
      max_monthly_tokens: string;
      max_file_size_bytes: string;
    }>(
      `SELECT s.plan_id, s.status, p.max_seats, p.max_workspaces,
              p.max_storage_bytes, p.max_monthly_tokens, p.max_file_size_bytes
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.org_id = $1`,
      [orgId],
    );
    const row = res.rows[0];
    if (!row) {
      return {
        planId: 'free',
        status: 'active',
        maxSeats: 3,
        maxWorkspaces: 2,
        maxStorageBytes: 100 * 1024 * 1024,
        maxMonthlyTokens: 100_000,
        maxFileSizeBytes: 10 * 1024 * 1024,
      };
    }
    return {
      planId: row.plan_id,
      status: row.status,
      maxSeats: row.max_seats,
      maxWorkspaces: row.max_workspaces,
      maxStorageBytes: Number(row.max_storage_bytes),
      maxMonthlyTokens: Number(row.max_monthly_tokens),
      maxFileSizeBytes: Number(row.max_file_size_bytes),
    };
  }

  async assertCanUpload(orgId: string, sizeBytes: number): Promise<void> {
    const plan = await this.getOrgPlan(orgId);
    if (sizeBytes > plan.maxFileSizeBytes) {
      throw new HttpException(
        {
          code: 'FILE_TOO_LARGE',
          message: `File exceeds max upload size (${plan.maxFileSizeBytes} bytes) for the ${plan.planId} plan.`,
          details: { sizeBytes, limit: plan.maxFileSizeBytes },
        },
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    const usedBytes = await this.db.withTenant(orgId, async (client) => {
      const r = await client.query<{ used: string }>(
        `SELECT COALESCE(SUM(size_bytes), 0) AS used
         FROM documents WHERE org_id = $1 AND status != 'failed'`,
        [orgId],
      );
      return Number(r.rows[0]?.used ?? 0);
    });

    if (usedBytes + sizeBytes > plan.maxStorageBytes) {
      throw new HttpException(
        {
          code: 'STORAGE_QUOTA_EXCEEDED',
          message: 'Workspace storage quota exceeded for your current plan.',
          details: { usedBytes, requestedBytes: sizeBytes, limit: plan.maxStorageBytes },
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  }

  async assertTokenQuota(orgId: string): Promise<void> {
    const plan = await this.getOrgPlan(orgId);
    let used = await this.redis.getMonthlyTokens(orgId).catch(() => null);
    if (used === null) {
      used = await this.db.withTenant(orgId, async (client) => {
        const r = await client.query<{ total: string }>(
          `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS total
           FROM usage_events
           WHERE org_id = $1
             AND created_at >= date_trunc('month', now())`,
          [orgId],
        );
        return Number(r.rows[0]?.total ?? 0);
      });
      await this.redis.setMonthlyTokens(orgId, used).catch(() => undefined);
    }

    if (used >= plan.maxMonthlyTokens) {
      throw new HttpException(
        {
          code: 'TOKEN_QUOTA_EXCEEDED',
          message: 'Monthly AI token quota reached for your current plan.',
          details: { used, limit: plan.maxMonthlyTokens },
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  }

  async recordUsageEvent(params: {
    orgId: string;
    workspaceId?: string | null;
    userId?: string | null;
    eventType: 'chat' | 'embedding' | 'storage_add' | 'storage_del';
    provider?: string;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    storageDeltaBytes?: number;
    requestId?: string;
  }): Promise<void> {
    const inputTokens = params.inputTokens ?? 0;
    const outputTokens = params.outputTokens ?? 0;
    const cost = params.model
      ? estimateCostUsd(params.model, inputTokens, outputTokens)
      : 0;

    await this.db.withTenant(params.orgId, async (client) => {
      await client.query(
        `INSERT INTO usage_events (
           org_id, workspace_id, user_id, event_type, provider, model,
           input_tokens, output_tokens, storage_delta_bytes, estimated_cost_usd, request_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          params.orgId,
          params.workspaceId ?? null,
          params.userId ?? null,
          params.eventType,
          params.provider ?? null,
          params.model ?? null,
          inputTokens,
          outputTokens,
          params.storageDeltaBytes ?? 0,
          cost,
          params.requestId ?? null,
        ],
      );
    });

    const totalTokens = inputTokens + outputTokens;
    if (totalTokens > 0) {
      await this.redis
        .incrementMonthlyTokens(params.orgId, totalTokens)
        .catch(() => undefined);
    }
  }
}
