import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { newToken, type TokenDigest } from './domain/token.js';
import {
  PostgresPasswordChangeRepository,
  PostgresPasswordResetRepository,
} from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let sessions: PostgresSessionRepository;
let resets: PostgresPasswordResetRepository;
let changes: PostgresPasswordChangeRepository;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(url);
  const logger = createLogger('info', { write: () => undefined });
  app = await createApp(AppModule.forRoot(loadConfig({ DATABASE_URL: url }), logger), logger);
  await app.init();
  sessions = app.get(PostgresSessionRepository, { strict: false });
  resets = app.get(PostgresPasswordResetRepository, { strict: false });
  changes = app.get(PostgresPasswordChangeRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
async function activeUser(email: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO iam.users (email, password_hash, status, email_verified_at)
     VALUES ($1, 'old', 'active', now()) RETURNING id`,
    [email],
  );
  return rows[0]!.id;
}
async function logIn(userId: string, checkedHash = 'old'): Promise<TokenDigest | undefined> {
  const { digest } = newToken();
  const checkedEmail = (await admin.query('SELECT email FROM iam.users WHERE id = $1', [userId]))
    .rows[0].email as string;
  return (await sessions.create(
    { userId, digest, checkedEmail, checkedHash, userAgent: null },
    soon(),
  ))
    ? digest
    : undefined;
}
async function reserve(email: string): Promise<TokenDigest | undefined> {
  const { digest } = newToken();
  return (await resets.reserve(email, digest, soon())) ? digest : undefined;
}
const confirm = (digest: TokenDigest, hash = 'reset') => resets.confirm(digest, hash, soon());
const change = (userId: string, currentSession: TokenDigest, newHash = 'changed') => {
  const newSession = newToken().digest;
  const input = {
    userId,
    checkedHash: 'old',
    newHash,
    currentSession,
    newSession,
    userAgent: 'Browser',
  };
  return changes.change(input, soon()).then((changed) => (changed ? newSession : undefined));
};
const isLive = async (digest: TokenDigest) =>
  (await sessions.findUser(digest, soon())) !== undefined;
const count = async (userId: string) =>
  (await admin.query('SELECT 1 FROM iam.sessions WHERE user_id = $1', [userId])).rowCount;
const savedHash = async (userId: string) =>
  (await admin.query('SELECT password_hash FROM iam.users WHERE id = $1', [userId])).rows[0]
    .password_hash as string;
const age = (digest: TokenDigest, interval: string) =>
  admin.query(
    `UPDATE iam.password_resets
     SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval
     WHERE token_hash = $1`,
    [digest, interval],
  );
/** Makes writing one user's sessions fail, and returns how to undo that. */
async function rejectSession(operation: 'DELETE' | 'INSERT', userId: string) {
  const row = operation === 'DELETE' ? 'OLD' : 'NEW';
  await admin.query(`
    CREATE FUNCTION iam.injected() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
    CREATE TRIGGER injected BEFORE ${operation} ON iam.sessions
      FOR EACH ROW WHEN (${row}.user_id = '${userId}') EXECUTE FUNCTION iam.injected()`);
  return () => admin.query(`DROP TRIGGER injected ON iam.sessions; DROP FUNCTION iam.injected()`);
}

describe('password reset with PostgreSQL', () => {
  it('works once, for active accounts only, and ends every session', async () => {
    const userId = await activeUser('reset@example.com');
    const other = (await logIn(await activeUser('bystander@example.com')))!;
    const open = [(await logIn(userId))!, (await logIn(userId))!];
    const digest = (await reserve('reset@example.com'))!;
    expect(await resets.isUsable(digest, soon())).toBe(true);
    expect(await reserve('reset@example.com')).toBeUndefined(); // Cooldown.

    expect(await confirm(digest)).toBe('reset@example.com');
    expect(await savedHash(userId)).toBe('reset');
    for (const session of open) expect(await isLive(session)).toBe(false);
    expect(await isLive(other)).toBe(true);
    expect(await confirm(digest, 'again')).toBeUndefined();
    expect(await savedHash(userId)).toBe('reset');

    await admin.query("INSERT INTO iam.users (email) VALUES ('pending@example.com')");
    expect(await reserve('pending@example.com')).toBeUndefined();
    expect(await reserve('unknown@example.com')).toBeUndefined();
  });

  it('refuses expired and replaced tokens', async () => {
    await activeUser('tokens@example.com');
    const expired = (await reserve('tokens@example.com'))!;
    await age(expired, '30 minutes');
    expect(await confirm(expired)).toBeUndefined();
    const current = (await reserve('tokens@example.com'))!;
    expect(await confirm(expired)).toBeUndefined();
    expect(await confirm(current)).toBe('tokens@example.com');
  });

  it('lets one of many simultaneous confirmations win', async () => {
    const userId = await activeUser('once@example.com');
    const digest = (await reserve('once@example.com'))!;
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => confirm(digest, `hash-${i}`)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await savedHash(userId)).toBe(`hash-${results.findIndex(Boolean)}`);
  });

  it('keeps the token, password, and sessions when a step fails', async () => {
    const userId = await activeUser('reset-rollback@example.com');
    const session = (await logIn(userId))!;
    const digest = (await reserve('reset-rollback@example.com'))!;
    const restore = await rejectSession('DELETE', userId);
    await expect(confirm(digest)).rejects.toThrow('confirm password reset failed');
    await restore();
    expect(await savedHash(userId)).toBe('old');
    expect(await isLive(session)).toBe(true);
    expect(await confirm(digest)).toBe('reset-rollback@example.com');
  });
});

describe('password change with PostgreSQL', () => {
  it('replaces every session with one new one and cancels a pending reset', async () => {
    const userId = await activeUser('change@example.com');
    const [current, other] = [(await logIn(userId))!, (await logIn(userId))!];
    const reset = (await reserve('change@example.com'))!;
    const replacement = (await change(userId, current))!;
    expect(await savedHash(userId)).toBe('changed');
    expect(await isLive(current)).toBe(false);
    expect(await isLive(other)).toBe(false);
    expect(await isLive(replacement)).toBe(true);
    expect(await confirm(reset)).toBeUndefined();
  });

  it('needs a live session of the same user and the password that was checked', async () => {
    const userId = await activeUser('strict@example.com');
    const foreign = (await logIn(await activeUser('foreign@example.com')))!;
    const ended = (await logIn(userId))!;
    await sessions.remove(ended, soon());
    const current = (await logIn(userId))!;
    expect(await change(userId, foreign)).toBeUndefined();
    expect(await change(userId, ended)).toBeUndefined();
    await admin.query("UPDATE iam.users SET password_hash = 'other' WHERE id = $1", [userId]);
    expect(await change(userId, current)).toBeUndefined();
    expect(await savedHash(userId)).toBe('other');
    expect(await isLive(current)).toBe(true);
  });

  it('changes nothing when a step fails', async () => {
    const userId = await activeUser('change-rollback@example.com');
    const current = (await logIn(userId))!;
    const restore = await rejectSession('INSERT', userId);
    await expect(change(userId, current)).rejects.toThrow('change password failed');
    await restore();
    expect(await savedHash(userId)).toBe('old');
    expect(await isLive(current)).toBe(true);
  });

  it('gives up on a blocked change without a later effect', async () => {
    const userId = await activeUser('blocked@example.com');
    const currentSession = (await logIn(userId))!;
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [userId]);
    const input = { userId, checkedHash: 'old', newHash: 'late', currentSession };
    const attempt = changes.change(
      { ...input, newSession: newToken().digest, userAgent: null },
      AbortSignal.timeout(200),
    );
    await expect(attempt).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    await logIn(userId); // Takes the same lock, so the abandoned change is over.
    expect(await savedHash(userId)).toBe('old');
  });
});

describe('simultaneous password operations', () => {
  const rounds = <T>(work: (i: number) => Promise<T>) =>
    Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));

  it('leaves no session that was opened with the old password', async () => {
    await rounds(async (i) => {
      const userId = await activeUser(`login-race-${i}@example.com`);
      const digest = (await reserve(`login-race-${i}@example.com`))!;
      // Alternate which one starts first.
      const work = [() => logIn(userId), () => confirm(digest), () => logIn(userId)];
      await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      expect(await savedHash(userId)).toBe('reset');
      expect(await count(userId)).toBe(0);
    });
  });

  it('refuses a login that checked the old password and then waited for the change', async () => {
    const userId = await activeUser('waiting@example.com');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query("UPDATE iam.users SET password_hash = 'changed' WHERE id = $1", [userId]);
    const waiting = logIn(userId);
    await vi.waitFor(async () => {
      const blocked = "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'";
      expect((await admin.query(blocked)).rowCount).toBe(1);
    }, 5_000);
    await blocker.query('COMMIT');
    await blocker.end();
    expect(await waiting).toBeUndefined();
    expect(await count(userId)).toBe(0);
  });

  it('lets one change win and keeps only its session', async () => {
    const userId = await activeUser('change-race@example.com');
    const current = (await logIn(userId))!;
    const results = await rounds((i) => change(userId, current, `hash-${i}`));
    const winners = results.filter((session) => session !== undefined);
    expect(winners).toHaveLength(1);
    expect(await savedHash(userId)).toBe(`hash-${results.findIndex(Boolean)}`);
    expect(await count(userId)).toBe(1);
    expect(await isLive(winners[0]!)).toBe(true);
  });

  it('lets either a change or a reset win, never both', async () => {
    await rounds(async (i) => {
      const email = `mixed-${i}@example.com`;
      const userId = await activeUser(email);
      const current = (await logIn(userId))!;
      const digest = (await reserve(email))!;
      let changed: TokenDigest | undefined;
      let reset: string | undefined;
      const work = [
        async () => void (changed = await change(userId, current)),
        async () => void (reset = await confirm(digest)),
      ];
      await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      expect(changed === undefined).toBe(reset !== undefined);
      expect(await savedHash(userId)).toBe(changed ? 'changed' : 'reset');
      expect(await count(userId)).toBe(changed ? 1 : 0);
    });
  });

  it('never revives a session that logs out during a change', async () => {
    await rounds(async (i) => {
      const userId = await activeUser(`logout-race-${i}@example.com`);
      const current = (await logIn(userId))!;
      const [changed] = await Promise.all([
        change(userId, current),
        sessions.remove(current, soon()),
      ]);
      expect(await isLive(current)).toBe(false);
      expect(await count(userId)).toBe(changed ? 1 : 0);
      expect(await savedHash(userId)).toBe(changed ? 'changed' : 'old');
    });
  });
});
