import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../common/db/database.service';

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async log(params: {
    orgId: string;
    actorId: string | null;
    action: string;
    targetType?: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.db.withTenant(params.orgId, async (client) => {
      await client.query(
        `INSERT INTO audit_logs (org_id, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          params.orgId,
          params.actorId,
          params.action,
          params.targetType ?? null,
          params.targetId ?? null,
          JSON.stringify(params.metadata ?? {}),
        ],
      );
    });
  }
}
