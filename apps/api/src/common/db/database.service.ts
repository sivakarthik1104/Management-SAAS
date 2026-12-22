import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from '../../config/env';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly appPool: Pool;
  private readonly adminPool: Pool;

  constructor() {
    this.appPool = new Pool({
      connectionString: env.databaseUrl,
      max: 20,
    });
    this.adminPool = new Pool({
      connectionString: env.databaseAdminUrl,
      max: 10,
    });
  }

  /**
   * Executes a callback inside a transaction scoped to a single organization.
   * Sets `app.org_id` locally so PostgreSQL RLS policies isolate all queries.
   */
  async withTenant<T>(
    orgId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Non-tenant query on app pool (for global tables like users, sessions,
   * organizations, org_members, plans, subscriptions).
   */
  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    return this.appPool.query<T>(text, params);
  }

  /** Executes a callback inside a transaction on the app pool without org scope. */
  async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** Admin pool for health checks or verified system tasks (e.g. share token resolution). */
  async adminQuery<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    return this.adminPool.query<T>(text, params);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.appPool.end(), this.adminPool.end()]);
  }
}
