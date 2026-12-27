import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../config/config.js';

export type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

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

  /**
   * Runs work in one transaction. Aborting closes the connection, so a statement
   * that is still waiting can never commit later.
   */
  async transaction<T>(signal: AbortSignal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    const client = await this.connect(signal);
    let failed = true;
    const release = () => {
      signal.removeEventListener('abort', release);
      client.release(failed); // true closes the connection instead of reusing it
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      const result = await drizzle({ client }).transaction(work);
      failed = false;
      return result;
    } catch (error) {
      // Closing the connection also fails the rollback; report the original reason.
      throw signal.aborted ? signal.reason : error;
    } finally {
      if (!signal.aborted) release();
    }
  }

  private async connect(signal: AbortSignal): Promise<PoolClient> {
    signal.throwIfAborted();
    const pending = this.pool.connect();
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const client = await Promise.race([pending, aborted.promise]);
      // The running query reports a lost connection; without a listener the
      // same event would also crash the process.
      if (client.listenerCount('error') === 0) client.on('error', () => undefined);
      return client;
    } catch (error) {
      // Return a connection that arrives after the caller has given up.
      pending.then(
        (client) => client.release(),
        () => undefined,
      );
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** Runs after the HTTP server has drained. */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
