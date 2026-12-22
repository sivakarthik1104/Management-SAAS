import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from './common/db/database.service';
import { RedisService } from './queue/redis.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check() {
    let dbOk = false;
    try {
      await this.db.adminQuery('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const redisOk = await this.redis.ping();
    return {
      status: dbOk && redisOk ? 'ok' : 'degraded',
      services: { postgres: dbOk, redis: redisOk },
      timestamp: new Date().toISOString(),
    };
  }
}
