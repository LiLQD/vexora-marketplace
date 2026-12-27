import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { Database } from '../../shared/database/database.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { RequestVerification } from './application/request-verification.js';
import { newVerificationToken, type TokenDigest } from './domain/verification.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';
import { PostgresVerificationRepository } from './infrastructure/postgres/postgres-verification.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication;
let users: PostgresUserRepository;
let verifications: PostgresVerificationRepository;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  await migrateUp(url);
  const logger = createLogger('error');
  const config = loadConfig({ DATABASE_URL: url, DATABASE_MAX_CONNS: '5' });
  app = await createApp(AppModule.forRoot(config, logger), logger);
  await app.init();
  users = app.get(PostgresUserRepository, { strict: false });
  verifications = app.get(PostgresVerificationRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const newUser = (email: string) => users.create(email, 'encoded-hash');
const confirm = (digest: TokenDigest) => verifications.confirm(digest, soon());

async function reserve(email: string): Promise<TokenDigest | undefined> {
  const { digest } = newVerificationToken();
  return (await verifications.reserve(email, digest, soon())) ? digest : undefined;
}
async function issue(email: string): Promise<TokenDigest> {
  const digest = await reserve(email);
  if (!digest) throw new Error(`no token issued for ${email}`);
  return digest;
}
const age = (digest: TokenDigest, interval: string) =>
  admin.query(
    `UPDATE iam.email_verifications
     SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval
     WHERE token_hash = $1`,
    [digest, interval],
  );
async function row(email: string) {
  const { rows } = await admin.query(
    `SELECT u.status, u.email_verified_at, v.token_hash, v.consumed_at, v.delivery_state,
            v.expires_at - v.created_at = interval '30 minutes' AS half_hour
     FROM iam.users u LEFT JOIN iam.email_verifications v ON v.user_id = u.id
     WHERE u.email = $1`,
    [email],
  );
  return rows[0] as Record<string, unknown>;
}

describe('verification with PostgreSQL', () => {
  it('stores the digest for 30 minutes and activates the account once', async () => {
    await newUser('once@example.com');
    const digest = await issue('once@example.com');
    expect(await row('once@example.com')).toMatchObject({
      status: 'pending_verification',
      token_hash: digest,
      delivery_state: 'sending',
      half_hour: true,
    });
    expect(await confirm(digest)).toBe(true);
    expect(await row('once@example.com')).toMatchObject({
      status: 'active',
      email_verified_at: expect.any(Date),
      consumed_at: expect.any(Date),
    });
    expect(await confirm(digest)).toBe(false);
    expect(await reserve('once@example.com')).toBeUndefined();
    expect(await reserve('unknown@example.com')).toBeUndefined();
    expect(await confirm(newVerificationToken().digest)).toBe(false);
  });

  it('expires tokens after 30 minutes', async () => {
    await newUser('early@example.com');
    const early = await issue('early@example.com');
    await age(early, '29 minutes 50 seconds');
    expect(await confirm(early)).toBe(true);
    await newUser('late@example.com');
    const late = await issue('late@example.com');
    await age(late, '30 minutes');
    expect(await confirm(late)).toBe(false);
  });

  it('replaces a token only after the cooldown and ignores late bookkeeping', async () => {
    await newUser('resend@example.com');
    const old = await issue('resend@example.com');
    await age(old, '50 seconds');
    expect(await reserve('resend@example.com')).toBeUndefined();
    await age(old, '10 seconds');
    const current = await issue('resend@example.com');
    await verifications.finishDelivery(old, false, soon());
    expect(await confirm(old)).toBe(false);
    expect(await confirm(current)).toBe(true);
  });

  it('lets a failed delivery be retried at once, but never undoes an activation', async () => {
    await newUser('failed@example.com');
    const failed = await issue('failed@example.com');
    await verifications.finishDelivery(failed, false, soon());
    expect(await confirm(failed)).toBe(false);
    const retry = await issue('failed@example.com');
    expect(await confirm(retry)).toBe(true);
    await verifications.finishDelivery(retry, false, soon());
    expect(await row('failed@example.com')).toMatchObject({
      status: 'active',
      delivery_state: 'sending',
    });
  });

  it('issues one token and activates once under simultaneous requests', async () => {
    await newUser('parallel@example.com');
    const many = <T>(work: () => Promise<T>) => Promise.all(Array.from({ length: 16 }, work));
    const issued = (await many(() => reserve('parallel@example.com'))).filter(
      (d) => d !== undefined,
    );
    expect(issued).toHaveLength(1);
    const confirmed = await many(() => confirm(issued[0]!));
    expect(confirmed.filter(Boolean)).toHaveLength(1);
  });

  it('lets either a resend or a confirmation win, never both', async () => {
    const winners = await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        const email = `mixed-${i}@example.com`;
        await newUser(email);
        const previous = await issue(email);
        await age(previous, '61 seconds');
        const both = [() => reserve(email), () => confirm(previous)] as const;
        // Alternate which one starts first.
        const [next, confirmed] =
          i % 2 === 0
            ? await Promise.all([both[0](), both[1]()])
            : ((await Promise.all([both[1](), both[0]()])).reverse() as [
                TokenDigest | undefined,
                boolean,
              ]);
        expect(next !== undefined).toBe(!confirmed);
        expect(await confirm(previous)).toBe(false);
        if (next) expect(await confirm(next)).toBe(true);
        return confirmed;
      }),
    );
    expect(winners).toHaveLength(12);
  });

  it('keeps the token usable when activation fails', async () => {
    await newUser('rollback@example.com');
    const digest = await issue('rollback@example.com');
    await admin.query(`
      CREATE FUNCTION iam.reject_activation() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'injected activation failure'; END $$;
      CREATE TRIGGER reject_activation BEFORE UPDATE ON iam.users
        FOR EACH ROW WHEN (NEW.email = 'rollback@example.com')
        EXECUTE FUNCTION iam.reject_activation()`);
    await expect(confirm(digest)).rejects.toThrow('confirm email verification failed');
    expect(await row('rollback@example.com')).toMatchObject({ consumed_at: null });
    await admin.query(
      'DROP TRIGGER reject_activation ON iam.users; DROP FUNCTION iam.reject_activation()',
    );
    expect(await confirm(digest)).toBe(true);
  });

  it('holds no lock while sending', async () => {
    await newUser('unlocked@example.com');
    const send = vi.fn(async (email: string) => {
      const lock = 'SELECT id FROM iam.users WHERE email = $1 FOR UPDATE NOWAIT';
      expect((await admin.query(lock, [email])).rowCount).toBe(1);
      expect(await row(email)).toMatchObject({ delivery_state: 'sending' });
    });
    await new RequestVerification(verifications, { send }).execute('unlocked@example.com', soon());
    expect(send).toHaveBeenCalledOnce();
    expect(await row('unlocked@example.com')).toMatchObject({ delivery_state: 'sent' });
  });

  it('abandons blocked work at the time limit without a later effect', async () => {
    await newUser('blocked@example.com');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query("SELECT 1 FROM iam.users WHERE email = 'blocked@example.com' FOR UPDATE");

    // More than the pool holds, so some are still waiting for a connection.
    const start = performance.now();
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        verifications.reserve(
          'blocked@example.com',
          newVerificationToken().digest,
          AbortSignal.timeout(300),
        ),
      ),
    );
    expect(performance.now() - start).toBeLessThan(1_500);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        status: 'rejected',
        reason: { code: 'database_unavailable' },
      });
    }
    await blocker.query('ROLLBACK');
    await blocker.end();
    // Wait until PostgreSQL has dropped every abandoned session's transaction.
    await vi.waitFor(async () => {
      const open = await admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid() AND backend_type = 'client backend'",
      );
      expect(open.rowCount).toBe(0);
    }, 5_000);
    expect(await row('blocked@example.com')).toMatchObject({ token_hash: null });
    // The pool still works and no connection was lost for good.
    await Promise.all(Array.from({ length: 10 }, () => reserve('unknown@example.com')));
    expect(await reserve('blocked@example.com')).toBeDefined();
  });

  it('survives losing a connection in the middle of a transaction', async () => {
    const database = app.get(Database, { strict: false });
    const work = database.transaction(soon(), async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await admin.query('SELECT pg_terminate_backend($1)', [rows[0]!.pid]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await tx.execute('SELECT 1');
    });
    await expect(work).rejects.toThrow();
    expect(await reserve('unknown@example.com')).toBeUndefined();
  });
});
