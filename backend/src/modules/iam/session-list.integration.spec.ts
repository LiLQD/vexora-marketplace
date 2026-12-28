import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { newToken, type TokenDigest } from './domain/token.js';
import { PostgresEmailChangeRepository } from './infrastructure/postgres/postgres-email-change.repository.js';
import { PostgresPasswordChangeRepository } from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let sessions: PostgresSessionRepository;
let passwords: PostgresPasswordChangeRepository;
let emails: PostgresEmailChangeRepository;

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
  passwords = app.get(PostgresPasswordChangeRepository, { strict: false });
  emails = app.get(PostgresEmailChangeRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
type Account = { userId: string; email: string };

async function activeUser(name: string): Promise<Account> {
  const email = `${name}@example.com`;
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO iam.users (email, password_hash, status, email_verified_at)
     VALUES ($1, 'old', 'active', now()) RETURNING id`,
    [email],
  );
  return { userId: rows[0]!.id, email };
}
async function open({ userId, email }: Account, userAgent: string | null = null) {
  const { digest } = newToken();
  const session = { userId, digest, checkedEmail: email, checkedHash: 'old', userAgent };
  expect(await sessions.create(session, soon())).toBe(true);
  return digest;
}
const list = ({ userId }: Account, current: TokenDigest) => sessions.list(userId, current, soon());
const idOf = async (digest: TokenDigest) =>
  (await admin.query('SELECT id FROM iam.sessions WHERE secret_hash = $1', [digest])).rows[0]
    .id as string;
const removeOne = ({ userId }: Account, current: TokenDigest, id: string) =>
  sessions.removeOne(userId, current, id, soon());
const removeOthers = ({ userId }: Account, current: TokenDigest) =>
  sessions.removeOthers(userId, current, soon());
const isLive = async (digest: TokenDigest) =>
  (await sessions.findUser(digest, soon())) !== undefined;
const count = async ({ userId }: Account) =>
  (await admin.query('SELECT 1 FROM iam.sessions WHERE user_id = $1', [userId])).rowCount;
const age = (digest: TokenDigest, column: 'last_used_at' | 'expires_at', interval: string) =>
  admin.query(
    `UPDATE iam.sessions SET created_at = created_at - interval '40 days',
       ${column} = ${column} - $2::interval WHERE secret_hash = $1`,
    [digest, interval],
  );
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));
/** Runs both at once, alternating which one starts first. */
const race = (i: number, work: (() => Promise<unknown>)[]) =>
  Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));

describe('session list with PostgreSQL', () => {
  it("lists the user's live sessions, the current one first, then by last use", async () => {
    const account = await activeUser('list');
    await open(await activeUser('list-stranger'));
    const current = await open(account, 'Current');
    const [older, newer] = [await open(account, 'Older'), await open(account)];
    const [idle, expired] = [await open(account), await open(account)];
    await age(current, 'last_used_at', '3 hours');
    await age(older, 'last_used_at', '2 hours');
    await age(newer, 'last_used_at', '1 hour');
    await age(idle, 'last_used_at', '8 days');
    await age(expired, 'expires_at', '31 days');

    const found = await list(account, current);
    expect(found.map(({ id }) => id)).toEqual([
      await idOf(current),
      await idOf(newer),
      await idOf(older),
    ]);
    expect(found.map(({ userAgent }) => userAgent)).toEqual(['Current', null, 'Older']);
    expect(found.map(({ current: asks }) => asks)).toEqual([true, false, false]);
    expect(Object.keys(found[0]!).sort()).toEqual([
      'createdAt',
      'current',
      'expiresAt',
      'id',
      'lastUsedAt',
      'userAgent',
    ]);
  });

  it('returns at most 100, always with the current one', async () => {
    const account = await activeUser('many');
    const current = await open(account);
    await age(current, 'last_used_at', '1 day');
    await admin.query(
      `INSERT INTO iam.sessions (user_id, secret_hash, created_at, last_used_at, expires_at)
       SELECT $1, sha256(i::text::bytea), now(), now(), now() + interval '30 days'
       FROM generate_series(1, 120) AS i`,
      [account.userId],
    );
    const found = await list(account, current);
    expect(found).toHaveLength(100);
    expect(found[0]!.current).toBe(true);
    expect(await removeOthers(account, current)).toBe(true);
    expect(await count(account)).toBe(1);
  });

  it('records the client again when a password or email change replaces the session', async () => {
    const byPassword = await activeUser('agent-password');
    const byEmail = await activeUser('agent-email');
    const [first, second] = [await open(byPassword, 'Before'), await open(byEmail, 'Before')];
    const [newFirst, newSecond] = [newToken().digest, newToken().digest];
    expect(await changePassword(byPassword, first, newFirst)).toBe(true);
    const digest = await requestEmail(byEmail, second, 'agent-moved@example.com');
    await confirmEmail(byEmail, second, digest, newSecond);
    expect(await list(byPassword, newFirst)).toMatchObject([{ userAgent: 'After' }]);
    expect(await list(byEmail, newSecond)).toMatchObject([{ userAgent: 'After' }]);
  });
});

const changePassword = (
  { userId }: Account,
  currentSession: TokenDigest,
  newSession: TokenDigest,
) =>
  passwords.change(
    { userId, checkedHash: 'old', newHash: 'new', currentSession, newSession, userAgent: 'After' },
    soon(),
  );
async function requestEmail({ userId }: Account, currentSession: TokenDigest, newEmail: string) {
  const { digest } = newToken();
  const request = { userId, checkedHash: 'old', currentSession, newEmail, digest };
  expect(await emails.reserve(request, soon())).toBe('reserved');
  return digest;
}
const confirmEmail = async (
  { userId }: Account,
  currentSession: TokenDigest,
  digest: TokenDigest,
  newSession: TokenDigest,
) => {
  const confirmation = { userId, digest, currentSession, newSession, userAgent: 'After' };
  return typeof (await emails.confirm(confirmation, soon())) === 'object';
};

describe('ending sessions with PostgreSQL', () => {
  it('ends one session, once, and says when it was the current one', async () => {
    const account = await activeUser('one');
    const [current, target, kept] = [await open(account), await open(account), await open(account)];
    const id = await idOf(target);
    expect(await removeOne(account, current, id)).toBe('removed');
    expect(await isLive(target)).toBe(false);
    expect(await removeOne(account, current, id)).toBe('not_found');
    expect(await isLive(kept)).toBe(true);
    expect(await removeOne(account, current, await idOf(current))).toBe('removed_current');
    expect(await isLive(current)).toBe(false);
  });

  it("never touches another user's sessions, and hides expired ones", async () => {
    const [account, stranger] = [await activeUser('mine'), await activeUser('theirs')];
    const [current, foreign] = [await open(account), await open(stranger)];
    expect(await removeOne(account, current, await idOf(foreign))).toBe('not_found');
    expect(await removeOthers(account, current)).toBe(true);
    expect(await isLive(foreign)).toBe(true);
    const idle = await open(account);
    await age(idle, 'last_used_at', '8 days');
    expect(await removeOne(account, current, await idOf(idle))).toBe('not_found');
  });

  it('needs a live current session of the same user', async () => {
    const [account, stranger] = [await activeUser('asks'), await activeUser('asks-stranger')];
    const [ended, target] = [await open(account), await open(account)];
    await sessions.remove(ended, soon());
    const id = await idOf(target);
    for (const wrong of [ended, await open(stranger), newToken().digest]) {
      expect(await removeOne(account, wrong, id)).toBe('session_ended');
      expect(await removeOthers(account, wrong)).toBe(false);
    }
    expect(await isLive(target)).toBe(true);
  });

  it('ends all others or none when a step fails', async () => {
    const account = await activeUser('rollback');
    const [current, first, last] = [await open(account), await open(account), await open(account)];
    await admin.query(`
      CREATE FUNCTION iam.injected() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
      CREATE TRIGGER injected BEFORE DELETE ON iam.sessions
        FOR EACH ROW WHEN (OLD.id = '${await idOf(last)}') EXECUTE FUNCTION iam.injected()`);
    await expect(removeOthers(account, current)).rejects.toThrow('remove other sessions failed');
    await admin.query('DROP TRIGGER injected ON iam.sessions; DROP FUNCTION iam.injected()');
    expect(await isLive(first)).toBe(true);
    expect(await isLive(last)).toBe(true);
  });

  it('gives up on a blocked request without a later effect', async () => {
    const account = await activeUser('blocked');
    const [current, other] = [await open(account), await open(account)];
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [account.userId]);
    const attempt = sessions.removeOthers(account.userId, current, AbortSignal.timeout(200));
    await expect(attempt).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    await open(account); // Takes the same lock, so the abandoned request is over.
    expect(await isLive(other)).toBe(true);
  });
});

describe('simultaneous session operations', () => {
  it('lets one of many sessions end all the others', async () => {
    const account = await activeUser('duel');
    const opened = await rounds(() => open(account));
    const results = await rounds((i) => removeOthers(account, opened[i]!));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await count(account)).toBe(1);
    expect(await isLive(opened[results.indexOf(true)]!)).toBe(true);
  });

  it('lets one of two sessions that end each other survive', async () => {
    await rounds(async (i) => {
      const account = await activeUser(`mutual-${i}`);
      const [a, b] = [await open(account), await open(account)];
      const [idA, idB] = [await idOf(a), await idOf(b)];
      const outcomes = await Promise.all([removeOne(account, a, idB), removeOne(account, b, idA)]);
      expect(outcomes.toSorted()).toEqual(['removed', 'session_ended']);
      expect(await count(account)).toBe(1);
    });
  });

  it('keeps only the replacement when a password or email change runs at the same time', async () => {
    await rounds(async (i) => {
      const account = await activeUser(`change-${i}`);
      const [current, other] = [await open(account), await open(account)];
      const replacement = newToken().digest;
      const digest = await requestEmail(account, current, `change-moved-${i}@example.com`);
      let changed = false;
      const change =
        i % 4 < 2
          ? () => changePassword(account, current, replacement)
          : () => confirmEmail(account, current, digest, replacement);
      await race(i, [
        async () => void (changed = await change()),
        () => removeOthers(account, current),
      ]);
      expect(changed).toBe(true);
      expect(await isLive(replacement)).toBe(true);
      expect(await isLive(other)).toBe(false);
      expect(await count(account)).toBe(1);
    });
  });

  it('either ends a login at the same moment or leaves it working', async () => {
    await rounds(async (i) => {
      const account = await activeUser(`login-${i}`);
      const [current, other] = [await open(account), await open(account)];
      let opened: TokenDigest | undefined;
      await race(i, [
        async () => void (opened = await open(account)),
        () => removeOthers(account, current),
      ]);
      expect(await isLive(current)).toBe(true);
      expect(await isLive(other)).toBe(false);
      expect(await count(account)).toBe((await isLive(opened!)) ? 2 : 1);
    });
  });

  it('never revives a session that is ended while it is used', async () => {
    await rounds(async (i) => {
      const account = await activeUser(`use-${i}`);
      const [current, used] = [await open(account), await open(account)];
      await admin.query(
        "UPDATE iam.sessions SET last_used_at = now() - interval '1 hour' WHERE secret_hash = $1",
        [used],
      );
      const id = await idOf(used);
      await race(i, [() => isLive(used), () => removeOne(account, current, id)]);
      expect(await isLive(used)).toBe(false);
      expect(await count(account)).toBe(1);
    });
  });
});
