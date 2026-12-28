import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';

let output = '';
const logger = createLogger('info', { write: (line: string) => void (output += line) });

let container: StartedPostgreSqlContainer;
let admin: Pool;
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  admin = new Pool({ connectionString: container.getConnectionUri() });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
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
    body: JSON.stringify({ email }),
  });

describe('registration with PostgreSQL', () => {
  it('refuses to start without a database or before migrations', async () => {
    const unreachable = await newApp('postgres://127.0.0.1:1/none');
    await expect(unreachable.init()).rejects.toThrow('database connectivity check failed');
    const unmigrated = await newApp();
    await expect(unmigrated.init()).rejects.toThrow('IAM schema unavailable; run make migrate');
    await unmigrated.close();
  });

  it('applies migrations once and keeps existing rows', async () => {
    await migrateUp(container.getConnectionUri());
    await admin.query("INSERT INTO iam.users (email) VALUES ('kept@example.com')");
    await migrateUp(container.getConnectionUri());
    const kept = await admin.query("SELECT 1 FROM iam.users WHERE email = 'kept@example.com'");
    expect(kept.rowCount).toBe(1);
    expect((await admin.query('SELECT 1 FROM iam.drizzle_migrations')).rowCount).toBe(8);
  });

  it('drops passwords chosen before verification when upgrading', async () => {
    await admin.query('CREATE DATABASE upgrade');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/upgrade';
    const old = new Client({ connectionString: url.href });
    await old.connect();
    // The migrations as they were before this change.
    const source = resolve(import.meta.dirname, '../../../migrations/iam');
    const folder = await mkdtemp(join(tmpdir(), 'vexora-migrations-'));
    await cp(source, folder, { recursive: true });
    const journal = JSON.parse(await readFile(join(source, 'meta/_journal.json'), 'utf8')) as {
      entries: unknown[];
    };
    journal.entries = journal.entries.slice(0, 2);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    await migrate(drizzle({ client: old }), {
      migrationsFolder: folder,
      migrationsSchema: 'iam',
      migrationsTable: 'drizzle_migrations',
    });
    await rm(folder, { recursive: true });
    await old.query(`
      INSERT INTO iam.users (email, password_hash, status) VALUES
        ('pending@example.com', 'chosen-by-anyone', 'pending_verification'),
        ('active@example.com', 'chosen-by-owner', 'active');
      INSERT INTO iam.email_verifications
        SELECT id, sha256('token'), now(), now() + interval '30 minutes', NULL, 'sent'
        FROM iam.users WHERE email = 'pending@example.com'`);

    await migrateUp(url.href);
    const { rows } = await old.query('SELECT email, password_hash FROM iam.users ORDER BY email');
    expect(rows).toEqual([
      { email: 'active@example.com', password_hash: 'chosen-by-owner' },
      { email: 'pending@example.com', password_hash: null },
    ]);
    expect((await old.query('SELECT 1 FROM iam.email_verifications')).rowCount).toBe(1);
    for (const change of ["status = 'active'", "password_hash = 'early'"]) {
      const update = `UPDATE iam.users SET ${change} WHERE email = 'pending@example.com'`;
      await expect(old.query(update)).rejects.toThrow('iam_users_password_after_verification');
    }
    await old.end();
  });

  it('persists an account across restarts without a password or logged email', async () => {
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
        password_hash: null,
        display_name: null,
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
    expect(output).not.toContain('broken@example.com');
  });

  it('creates exactly one account for simultaneous inserts', async () => {
    const app = await newApp();
    await app.init();
    const repository = app.get(PostgresUserRepository, { strict: false });
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, () => repository.create('race@example.com')),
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
    await expect(repository.create('blocked@example.com')).rejects.toMatchObject({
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
