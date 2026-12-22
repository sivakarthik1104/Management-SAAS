import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../../common/db/database.service';

@Injectable()
export class RollupService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private readonly intervalMs = 15 * 60 * 1000;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit(): void {
    // Periodically materialize daily usage rollups for fast admin dashboard queries.
    this.timer = setInterval(() => {
      this.refreshAllOrgs().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refreshAllOrgs(daysBack = 30): Promise<number> {
    const orgsRes = await this.db.query<{ id: string }>(
      `SELECT id FROM organizations`,
    );
    let updated = 0;
    for (const org of orgsRes.rows) {
      await this.refreshOrgRollup(org.id, daysBack);
      updated += 1;
    }
    return updated;
  }

  async refreshOrgRollup(orgId: string, daysBack = 30): Promise<void> {
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `INSERT INTO usage_daily_rollups (
           day, org_id, model, chat_requests, embedding_requests,
           input_tokens, output_tokens, estimated_cost_usd
         )
         SELECT
           date_trunc('day', created_at)::date AS day,
           org_id,
           COALESCE(model, '_all') AS model,
           COUNT(*) FILTER (WHERE event_type = 'chat')::int,
           COUNT(*) FILTER (WHERE event_type = 'embedding')::int,
           COALESCE(SUM(input_tokens), 0)::bigint,
           COALESCE(SUM(output_tokens), 0)::bigint,
           COALESCE(SUM(estimated_cost_usd), 0)::numeric(12,6)
         FROM usage_events
         WHERE org_id = $1
           AND event_type IN ('chat', 'embedding')
           AND created_at >= now() - ($2::int || ' days')::interval
         GROUP BY 1, 2, 3
         ON CONFLICT (day, org_id, model) DO UPDATE SET
           chat_requests = EXCLUDED.chat_requests,
           embedding_requests = EXCLUDED.embedding_requests,
           input_tokens = EXCLUDED.input_tokens,
           output_tokens = EXCLUDED.output_tokens,
           estimated_cost_usd = EXCLUDED.estimated_cost_usd`,
        [orgId, daysBack],
      );
    });
  }
}
