import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { DatabaseService } from './common/db/database.service';
import { RedisService } from './queue/redis.service';
import { StorageService } from './storage/storage.service';
import { LlmService } from './llm/llm.service';
import { AuditService } from './modules/audit/audit.service';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { OrgsController } from './modules/orgs/orgs.controller';
import { WorkspacesController } from './modules/workspaces/workspaces.controller';
import { DocumentsController } from './modules/documents/documents.controller';
import { DocumentFileController } from './modules/documents/document-file.controller';
import { RagService } from './modules/rag/rag.service';
import { ChatController } from './modules/chat/chat.controller';
import { SharesController } from './modules/shares/shares.controller';
import { QuotaService } from './modules/billing/quota.service';
import { BillingController } from './modules/billing/billing.controller';
import { AnalyticsController } from './modules/analytics/analytics.controller';
import { RollupService } from './modules/analytics/rollup.service';

@Module({
  controllers: [
    HealthController,
    AuthController,
    OrgsController,
    WorkspacesController,
    DocumentsController,
    DocumentFileController,
    ChatController,
    SharesController,
    BillingController,
    AnalyticsController,
  ],
  providers: [
    DatabaseService,
    RedisService,
    StorageService,
    LlmService,
    AuditService,
    AuthService,
    RagService,
    QuotaService,
    RollupService,
  ],
})
export class AppModule {}
