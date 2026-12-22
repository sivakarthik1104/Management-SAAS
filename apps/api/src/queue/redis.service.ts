import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import type { DocumentStatusEvent, IngestJobEnvelope } from '@ks/shared';
import { env } from '../config/env';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly client: Redis;

  constructor() {
    this.client = new Redis(env.redisUrl, {
      maxRetriesPerRequest: 3,
      lazyConnect: true,
    });
    this.client.on('error', (err) => {
      console.error('[Redis] error:', err.message);
    });
  }

  private async ensureConnected(): Promise<Redis> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
    return this.client;
  }

  /** Enqueues a document ingestion job onto Redis Streams for the Python worker. */
  async enqueueIngestJob(job: IngestJobEnvelope): Promise<string> {
    const r = await this.ensureConnected();
    const id = await r.xadd(
      env.ingestStreamKey,
      '*',
      'payload',
      JSON.stringify(job),
    );
    return id ?? '';
  }

  /** Publishes a document status event on org-scoped Pub/Sub channel. */
  async publishDocumentEvent(event: DocumentStatusEvent): Promise<void> {
    const r = await this.ensureConnected();
    await r.publish(`doc:events:${event.orgId}`, JSON.stringify(event));
  }

  /** Creates a dedicated subscriber connection for SSE live status streaming. */
  createSubscriber(): Redis {
    return new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  }

  /** Sliding-window rate limit check. Returns true if request is allowed. */
  async checkRateLimit(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const r = await this.ensureConnected();
    const now = Date.now();
    const windowStart = now - windowSeconds * 1000;
    const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;

    const pipe = r.multi();
    pipe.zremrangebyscore(key, 0, windowStart);
    pipe.zadd(key, now, member);
    pipe.zcard(key);
    pipe.expire(key, windowSeconds + 1);
    const results = await pipe.exec();
    const count = Number(results?.[2]?.[1] ?? 0);
    return count <= limit;
  }

  /** Returns cached monthly token usage for an org. */
  async getMonthlyTokens(orgId: string): Promise<number | null> {
    const r = await this.ensureConnected();
    const val = await r.get(this.tokenQuotaKey(orgId));
    return val === null ? null : Number(val);
  }

  async setMonthlyTokens(orgId: string, tokens: number): Promise<void> {
    const r = await this.ensureConnected();
    await r.set(this.tokenQuotaKey(orgId), String(tokens), 'EX', 60 * 60 * 24 * 35);
  }

  async incrementMonthlyTokens(orgId: string, delta: number): Promise<number> {
    const r = await this.ensureConnected();
    const key = this.tokenQuotaKey(orgId);
    const next = await r.incrby(key, delta);
    await r.expire(key, 60 * 60 * 24 * 35);
    return next;
  }

  private tokenQuotaKey(orgId: string): string {
    const month = new Date().toISOString().slice(0, 7);
    return `quota:${orgId}:${month}:tokens`;
  }

  async ping(): Promise<boolean> {
    try {
      const r = await this.ensureConnected();
      return (await r.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== 'end') {
      await this.client.quit().catch(() => this.client.disconnect());
    }
  }
}
