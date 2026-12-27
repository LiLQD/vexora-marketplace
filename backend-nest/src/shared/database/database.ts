import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../config/config.js';

/** Owns the connection pool; repositories query through `orm`. */
export class Database implements OnModuleInit, OnApplicationShutdown {
  readonly orm: NodePgDatabase;
  private readonly pool: Pool;

  constructor({ url, maxConnections }: Config['database'], logger: Logger) {
    this.pool = new Pool({
      connectionString: url,
      max: maxConnections,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 5 * 60_000,
      maxLifetimeSeconds: 30 * 60,
      // PostgreSQL cancels the statement first; the client limit covers a lost connection.
      statement_timeout: 5_000,
      query_timeout: 5_500,
    });
    // Without a listener, losing an idle connection would crash the process.
    this.pool.on('error', (error) => logger.warn({ error }, 'Idle database connection failed'));
    this.orm = drizzle({ client: this.pool });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.pool.query('SELECT 1');
    } catch (cause) {
      throw new Error('database connectivity check failed', { cause });
    }
  }

  /** Runs after the HTTP server has drained. */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
