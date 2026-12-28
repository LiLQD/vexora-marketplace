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
import { PostgresEmailChangeRepository } from './infrastructure/postgres/postgres-email-change.repository.js';
import {
  PostgresPasswordChangeRepository,
  PostgresPasswordResetRepository,
} from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let changes: PostgresEmailChangeRepository;
let passwords: PostgresPasswordChangeRepository;
let resets: PostgresPasswordResetRepository;
let sessions: PostgresSessionRepository;
let users: PostgresUserRepository;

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
  changes = app.get(PostgresEmailChangeRepository, { strict: false });
  passwords = app.get(PostgresPasswordChangeRepository, { strict: false });
  resets = app.get(PostgresPasswordResetRepository, { strict: false });
  sessions = app.get(PostgresSessionRepository, { strict: false });
  users = app.get(PostgresUserRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
type Login = { userId: string; email: string; session: TokenDigest };

async function openSession(userId: string, checkedEmail: string) {
  const { digest } = newToken();
  const session = { userId, digest, checkedEmail, checkedHash: 'old', userAgent: null };
  return (await sessions.create(session, soon())) ? digest : undefined;
}
/** Creates an active account that is logged in. */
async function activeUser(name: string): Promise<Login> {
  const email = `${name}@example.com`;
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO iam.users (email, password_hash, status, email_verified_at)
     VALUES ($1, 'old', 'active', now()) RETURNING id`,
    [email],
  );
  const userId = rows[0]!.id;
  return { userId, email, session: (await openSession(userId, email))! };
}
async function reserve(login: Login, newEmail: string, checkedHash = 'old') {
  const { digest } = newToken();
  const { userId, session: currentSession } = login;
  const request = { userId, checkedHash, currentSession, newEmail, digest };
  return { digest, outcome: await changes.reserve(request, soon()) };
}
async function pending(login: Login, newEmail: string): Promise<TokenDigest> {
  const { digest, outcome } = await reserve(login, newEmail);
  expect(outcome).toBe('reserved');
  return digest;
}
async function confirm({ userId, session: currentSession }: Login, digest: TokenDigest) {
  const newSession = newToken().digest;
  const outcome = await changes.confirm(
    { userId, digest, currentSession, newSession, userAgent: 'Browser' },
    soon(),
  );
  return { outcome, newSession, changed: typeof outcome === 'object' };
}
async function reserveReset(email: string): Promise<TokenDigest | undefined> {
  const { digest } = newToken();
  return (await resets.reserve(email, digest, soon())) ? digest : undefined;
}
const changePassword = ({ userId, session: currentSession }: Login) =>
  passwords.change(
    {
      userId,
      checkedHash: 'old',
      newHash: 'changed',
      currentSession,
      newSession: newToken().digest,
      userAgent: null,
    },
    soon(),
  );
const isLive = async (digest: TokenDigest) =>
  (await sessions.findUser(digest, soon())) !== undefined;
const count = async (userId: string) =>
  (await admin.query('SELECT 1 FROM iam.sessions WHERE user_id = $1', [userId])).rowCount;
const emailOf = async (userId: string) =>
  (await admin.query('SELECT email FROM iam.users WHERE id = $1', [userId])).rows[0]
    .email as string;
const age = (digest: TokenDigest, interval: string) =>
  admin.query(
    `UPDATE iam.email_changes
     SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval
     WHERE token_hash = $1`,
    [digest, interval],
  );
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));
/** Runs both at once, alternating which one starts first. */
const race = (i: number, work: (() => Promise<unknown>)[]) =>
  Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));

describe('email change with PostgreSQL', () => {
  it('moves the account once, keeps one new session, and cancels a pending reset', async () => {
    const login = await activeUser('move');
    const other = (await openSession(login.userId, login.email))!;
    const reset = (await reserveReset(login.email))!;
    const digest = await pending(login, 'moved@example.com');
    expect(await emailOf(login.userId)).toBe(login.email);

    const { outcome, newSession } = await confirm(login, digest);
    expect(outcome).toMatchObject({
      previousEmail: login.email,
      user: { id: login.userId, email: 'moved@example.com', status: 'active' },
    });
    expect(await emailOf(login.userId)).toBe('moved@example.com');
    for (const ended of [login.session, other]) expect(await isLive(ended)).toBe(false);
    expect(await isLive(newSession)).toBe(true);
    expect(await count(login.userId)).toBe(1);
    expect(await resets.confirm(reset, 'reset', soon())).toBeUndefined();
    expect(await reserveReset(login.email)).toBeUndefined();

    const again = await confirm({ ...login, session: newSession }, digest);
    expect(again.outcome).toBe('invalid_token');
    // The previous address is free again.
    await users.create(login.email);
  });

  it('needs a live session of the same user and the password that was checked', async () => {
    const [login, stranger] = [await activeUser('owner'), await activeUser('stranger')];
    const ended = { ...login, session: newToken().digest };
    const foreign = { ...login, session: stranger.session };
    for (const wrong of [ended, foreign]) {
      expect((await reserve(wrong, 'x@example.com')).outcome).toBe('session_ended');
    }
    expect((await reserve(login, 'x@example.com', 'outdated')).outcome).toBe('session_ended');

    const digest = await pending(login, 'x@example.com');
    for (const wrong of [ended, foreign]) {
      expect((await confirm(wrong, digest)).outcome).toBe('session_ended');
    }
    // Someone else who receives the token cannot use it for their own account.
    expect((await confirm(stranger, digest)).outcome).toBe('invalid_token');
    expect(await emailOf(stranger.userId)).toBe(stranger.email);
    expect((await confirm(login, digest)).changed).toBe(true);
  });

  it('refuses expired, failed, and replaced tokens, and allows one request a minute', async () => {
    const login = await activeUser('tokens');
    const first = await pending(login, 'typo@example.com');
    expect((await reserve(login, 'right@example.com')).outcome).toBe('cooldown');
    await age(first, '30 minutes');
    expect((await confirm(login, first)).outcome).toBe('invalid_token');

    const failed = await pending(login, 'typo@example.com');
    await changes.finishDelivery(failed, false, soon());
    expect((await confirm(login, failed)).outcome).toBe('invalid_token');
    const current = await pending(login, 'right@example.com');
    expect((await confirm(login, failed)).outcome).toBe('invalid_token');
    await changes.finishDelivery(current, true, soon());
    expect((await confirm(login, current)).changed).toBe(true);
    expect(await emailOf(login.userId)).toBe('right@example.com');
  });

  it('refuses a taken address when requesting and when confirming', async () => {
    const login = await activeUser('wants');
    await users.create('taken@example.com');
    expect((await reserve(login, 'taken@example.com')).outcome).toBe('email_taken');
    const digest = await pending(login, 'soon-taken@example.com');
    await users.create('soon-taken@example.com');
    expect((await confirm(login, digest)).outcome).toBe('email_taken');
    // Nothing changed, so the token works once the address is free.
    expect(await isLive(login.session)).toBe(true);
    await admin.query("DELETE FROM iam.users WHERE email = 'soon-taken@example.com'");
    expect((await confirm(login, digest)).changed).toBe(true);
  });

  it('changes nothing when a step fails', async () => {
    const login = await activeUser('rollback');
    const digest = await pending(login, 'rolled@example.com');
    await admin.query(`
      CREATE FUNCTION iam.injected() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
      CREATE TRIGGER injected BEFORE INSERT ON iam.sessions
        FOR EACH ROW WHEN (NEW.user_id = '${login.userId}') EXECUTE FUNCTION iam.injected()`);
    await expect(confirm(login, digest)).rejects.toThrow('confirm email change failed');
    await admin.query('DROP TRIGGER injected ON iam.sessions; DROP FUNCTION iam.injected()');
    expect(await emailOf(login.userId)).toBe(login.email);
    expect(await isLive(login.session)).toBe(true);
    expect((await confirm(login, digest)).changed).toBe(true);
  });

  it('gives up on a blocked confirmation without a later effect', async () => {
    const login = await activeUser('blocked');
    const { userId, session: currentSession } = login;
    const digest = await pending(login, 'late@example.com');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [userId]);
    const attempt = changes.confirm(
      { userId, digest, currentSession, newSession: newToken().digest, userAgent: null },
      AbortSignal.timeout(200),
    );
    await expect(attempt).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    await openSession(userId, login.email); // Takes the same lock, so the attempt is over.
    expect(await emailOf(userId)).toBe(login.email);
  });

  it('is cancelled by a password change and by a password reset', async () => {
    const changer = await activeUser('cancel-change');
    const cancelled = await pending(changer, 'thief-1@example.com');
    expect(await changePassword(changer)).toBe(true);
    const login = {
      userId: changer.userId,
      checkedEmail: changer.email,
      checkedHash: 'changed',
      userAgent: null,
    };
    const { digest: session } = newToken();
    expect(await sessions.create({ ...login, digest: session }, soon())).toBe(true);
    expect((await confirm({ ...changer, session }, cancelled)).outcome).toBe('invalid_token');

    const resetter = await activeUser('cancel-reset');
    await pending(resetter, 'thief-2@example.com');
    await resets.confirm((await reserveReset(resetter.email))!, 'reset', soon());
    const left = 'SELECT 1 FROM iam.email_changes WHERE user_id = $1';
    expect((await admin.query(left, [resetter.userId])).rowCount).toBe(0);
  });
});

describe('simultaneous email changes', () => {
  it('lets one of many confirmations win', async () => {
    const login = await activeUser('once');
    const digest = await pending(login, 'once-moved@example.com');
    const results = await rounds(() => confirm(login, digest));
    const winners = results.filter(({ changed }) => changed);
    expect(winners).toHaveLength(1);
    expect(await count(login.userId)).toBe(1);
    expect(await isLive(winners[0]!.newSession)).toBe(true);
  });

  it('gives one address to one of many accounts', async () => {
    const logins = await rounds((i) => activeUser(`claim-${i}`));
    const tokens = await Promise.all(logins.map((login) => pending(login, 'prize@example.com')));
    const results = await rounds((i) => confirm(logins[i]!, tokens[i]!));
    expect(results.filter(({ changed }) => changed)).toHaveLength(1);
    expect(results.filter(({ outcome }) => outcome === 'email_taken')).toHaveLength(11);
    // The losers keep their address and their session.
    for (const [i, { changed }] of results.entries()) {
      expect(await isLive(logins[i]!.session)).toBe(!changed);
    }
  });

  it('gives an address to either a registration or a change', async () => {
    await rounds(async (i) => {
      const login = await activeUser(`register-race-${i}`);
      const email = `contested-${i}@example.com`;
      const digest = await pending(login, email);
      let registered = false;
      let changed = false;
      await race(i, [
        async () => void (registered = await users.create(email).then(Boolean, () => false)),
        async () => void ({ changed } = await confirm(login, digest)),
      ]);
      expect(changed).toBe(!registered);
      expect(await emailOf(login.userId)).toBe(changed ? email : login.email);
    });
  });

  it('lets either an email change or a password change win, never both', async () => {
    await rounds(async (i) => {
      const login = await activeUser(`password-race-${i}`);
      const digest = await pending(login, `password-raced-${i}@example.com`);
      let moved = false;
      let changed = false;
      await race(i, [
        async () => void ({ changed: moved } = await confirm(login, digest)),
        async () => void (changed = await changePassword(login)),
      ]);
      expect(moved).toBe(!changed);
      expect(await count(login.userId)).toBe(1);
    });
  });

  it('lets either an email change or a password reset win, never both', async () => {
    await rounds(async (i) => {
      const login = await activeUser(`reset-race-${i}`);
      const digest = await pending(login, `reset-raced-${i}@example.com`);
      const reset = (await reserveReset(login.email))!;
      let moved = false;
      let done = false;
      await race(i, [
        async () => void ({ changed: moved } = await confirm(login, digest)),
        async () => void (done = (await resets.confirm(reset, 'reset', soon())) !== undefined),
      ]);
      expect(moved).toBe(!done);
      expect(await count(login.userId)).toBe(moved ? 1 : 0);
    });
  });

  it('refuses work for the old address that waited for the change', async () => {
    const login = await activeUser('waiting');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query("UPDATE iam.users SET email = 'gone@example.com' WHERE id = $1", [
      login.userId,
    ]);
    const waiting = Promise.all([
      openSession(login.userId, login.email),
      reserveReset(login.email),
    ]);
    await vi.waitFor(async () => {
      const blocked = "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'";
      expect((await admin.query(blocked)).rowCount).toBe(2);
    }, 5_000);
    await blocker.query('COMMIT');
    await blocker.end();
    expect(await waiting).toEqual([undefined, undefined]);
  });
});
