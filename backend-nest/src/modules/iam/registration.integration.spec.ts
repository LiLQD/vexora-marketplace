import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';

const PASSWORD = 'a unique long passphrase';
let output = '';
const logger = createLogger('info', { write: (line: string) => void (output += line) });

let container: StartedPostgreSqlContainer;
let admin: Pool;
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  admin = new Pool({ connectionString: container.getConnectionUri() });
  admin.on('error', () => undefined); // The last test stops the server.
}, 90_000);
afterAll(async () => {
  await admin?.end();
  await container?.stop();
});
beforeEach(() => (output = ''));

const newApp = (url = container.getConnectionUri()) =>
  createApp(AppModule.forRoot(loadConfig({ DATABASE_URL: url }), logger), logger);

async function listen(app: INestApplication<Server>): Promise<string> {
  await app.listen(0, '127.0.0.1');
  return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}
const register = (url: string, email: string) =>
  fetch(`${url}/api/v1/iam/registrations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });

describe('registration with PostgreSQL', () => {
  it('refuses to start without a database or before migrations', async () => {
    const unreachable = await newApp('postgres://127.0.0.1:1/none');
    await expect(unreachable.init()).rejects.toThrow('database connectivity check failed');
    const unmigrated = await newApp();
    await expect(unmigrated.init()).rejects.toThrow(
      'IAM schema unavailable; run make nest-migrate',
    );
    await unmigrated.close();
  });

  it('applies migrations once and keeps existing rows', async () => {
    await migrateUp(container.getConnectionUri());
    await admin.query(
      "INSERT INTO iam.users (email, password_hash) VALUES ('kept@example.com', 'x')",
    );
    await migrateUp(container.getConnectionUri());
    const kept = await admin.query("SELECT 1 FROM iam.users WHERE email = 'kept@example.com'");
    expect(kept.rowCount).toBe(1);
    expect((await admin.query('SELECT 1 FROM iam.drizzle_migrations')).rowCount).toBe(2);
  });

  it('persists an account across restarts without logging credentials', async () => {
    let app = await newApp();
    const created = await register(await listen(app), ' Persist@EXAMPLE.com ');
    expect(created.status).toBe(201);
    const user = (await created.json()) as { id: string; created_at: string };
    await app.close();

    const { rows } = await admin.query(
      "SELECT * FROM iam.users WHERE email = 'persist@example.com'",
    );
    expect(rows).toEqual([
      expect.objectContaining({
        id: user.id,
        status: 'pending_verification',
        email_verified_at: null,
        created_at: new Date(user.created_at),
        password_hash: expect.stringMatching(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/),
      }),
    ]);

    app = await newApp();
    const url = await listen(app);
    expect((await register(url, 'persist@example.com')).status).toBe(409);

    // An unexpected database error is hidden, and logged without its parameters.
    await admin.query(
      "ALTER TABLE iam.users ADD CONSTRAINT injected CHECK (email <> 'broken@example.com')",
    );
    expect((await register(url, 'broken@example.com')).status).toBe(500);
    await admin.query('ALTER TABLE iam.users DROP CONSTRAINT injected');
    await app.close();
    expect(output).toContain('violates check constraint');
    for (const secret of ['$argon2id$', PASSWORD, 'broken@example.com']) {
      expect(output).not.toContain(secret);
    }
  });

  it('creates exactly one account for simultaneous inserts', async () => {
    const app = await newApp();
    await app.init();
    const repository = app.get(PostgresUserRepository, { strict: false });
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, () => repository.create('race@example.com', 'encoded-hash')),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ code: 'email_exists' });
    }
    const { rowCount } = await admin.query(
      "SELECT 1 FROM iam.users WHERE email = 'race@example.com'",
    );
    expect(rowCount).toBe(1);
    await app.close();
  });

  it('gives up on a blocked insert without saving it later', async () => {
    const app = await newApp();
    await app.init();
    const repository = app.get(PostgresUserRepository, { strict: false });
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN; LOCK TABLE iam.users IN ACCESS EXCLUSIVE MODE');
    await expect(repository.create('blocked@example.com', 'encoded-hash')).rejects.toMatchObject({
      code: 'database_unavailable',
    });
    await blocker.query('ROLLBACK');
    await blocker.end();
    const { rowCount } = await admin.query(
      "SELECT 1 FROM iam.users WHERE email = 'blocked@example.com'",
    );
    expect(rowCount).toBe(0);
    await app.close();
  }, 15_000);

  // Stops the shared container, so it runs last.
  it('returns 503 while the database is down and survives losing connections', async () => {
    const app = await newApp();
    const url = await listen(app);
    expect((await register(url, 'before@example.com')).status).toBe(201);
    await container.stop();
    const response = await register(url, 'outage@example.com');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'database_unavailable' } });
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    await app.close();
  }, 30_000);
});
