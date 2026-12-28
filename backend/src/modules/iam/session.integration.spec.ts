import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, type INestApplication, Module, Post, UseGuards } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { CurrentUser, SessionGuard } from './delivery/http/session.guard.js';
import { newToken, type TokenDigest } from './domain/token.js';
import type { User } from './domain/user.js';
import { IamModule } from './iam.module.js';
import { Argon2PasswordHasher } from './infrastructure/password/argon2-password-hasher.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';

const PASSWORD = 'a unique long passphrase';
let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let sessions: PostgresSessionRepository;
let url: string;
let hash: string;
let output = '';

/** Stands in for a later module that protects its routes with IAM's guard. */
@Controller('other')
class OtherController {
  @Post()
  @UseGuards(SessionGuard)
  act(@CurrentUser() user: User) {
    return { email: user.email };
  }
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const database = container.getConnectionUri();
  admin = new Pool({ connectionString: database });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(database);
  hash = await new Argon2PasswordHasher().hash(PASSWORD);
  const logger = createLogger('info', { write: (line: string) => void (output += line) });
  const root = AppModule.forRoot(loadConfig({ DATABASE_URL: database }), logger);
  // The same instance of the IAM module, imported as another module would.
  const iam = root.imports!.find((entry) => 'module' in entry && entry.module === IamModule)!;
  class OtherModule {}
  Module({ imports: [iam], controllers: [OtherController] })(OtherModule);
  app = await createApp({ ...root, imports: [...root.imports!, OtherModule] }, logger);
  await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  sessions = app.get(PostgresSessionRepository, { strict: false });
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
     VALUES ($1, $2, 'active', now()) RETURNING id`,
    [email, hash],
  );
  return rows[0]!.id;
}
const emailOf = async (userId: string) =>
  (await admin.query('SELECT email FROM iam.users WHERE id = $1', [userId])).rows[0]
    .email as string;
async function open(userId: string): Promise<TokenDigest> {
  const { digest } = newToken();
  const checkedEmail = await emailOf(userId);
  const session = { userId, digest, checkedEmail, checkedHash: hash, userAgent: null };
  expect(await sessions.create(session, soon())).toBe(true);
  return digest;
}
const find = (digest: TokenDigest) => sessions.findUser(digest, soon());
const age = (digest: TokenDigest, column: 'last_used_at' | 'expires_at', interval: string) =>
  admin.query(
    `UPDATE iam.sessions SET created_at = created_at - interval '40 days',
       ${column} = ${column} - $2::interval WHERE secret_hash = $1`,
    [digest, interval],
  );
const count = async (userId: string) =>
  (await admin.query('SELECT 1 FROM iam.sessions WHERE user_id = $1', [userId])).rowCount;

describe('sessions with PostgreSQL', () => {
  it('logs in, stores only a digest, and logs out without leaking secrets', async () => {
    const userId = await activeUser('flow@example.com');
    const logIn = (password: string) =>
      fetch(`${url}/api/v1/iam/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ' Flow@Example.com ', password }),
      });
    expect((await logIn('a wrong but long passphrase')).status).toBe(401);
    const response = await logIn(PASSWORD);
    expect(response.status).toBe(201);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const secret = cookie.split('=')[1]!;

    const { rows } = await admin.query('SELECT * FROM iam.sessions WHERE user_id = $1', [userId]);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(rows[0].expires_at - rows[0].created_at).toBe(30 * 24 * 60 * 60_000);

    const other = (headers: Record<string, string>) =>
      fetch(`${url}/other`, { method: 'POST', headers });
    expect(await (await other({ cookie })).json()).toEqual({ email: 'flow@example.com' });
    expect((await other({})).status).toBe(401);
    expect((await other({ cookie, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);

    const logOut = () =>
      fetch(`${url}/api/v1/iam/sessions/current`, { method: 'DELETE', headers: { cookie } });
    expect((await logOut()).status).toBe(204);
    expect((await logOut()).status).toBe(204);
    expect((await other({ cookie })).status).toBe(401);
    expect(await count(userId)).toBe(0);

    // An unexpected failure is logged without the secret's digest or the password hash.
    await admin.query('ALTER TABLE iam.sessions ADD CONSTRAINT injected CHECK (false)');
    // Failures that are not wrong guesses leave the five attempts untouched.
    for (let i = 0; i < 5; i++) expect((await logIn(PASSWORD)).status).toBe(500);
    await admin.query('ALTER TABLE iam.sessions DROP CONSTRAINT injected');
    expect((await logIn(PASSWORD)).status).toBe(201);
    expect(output).toContain('violates check constraint');
    for (const value of [secret, PASSWORD, '$argon2id$']) expect(output).not.toContain(value);
  });

  it('expires after 7 idle days or 30 days in total', async () => {
    const userId = await activeUser('expiry@example.com');
    const [idle, used, old, recent] = await Promise.all([1, 2, 3, 4].map(() => open(userId)));
    await age(idle!, 'last_used_at', '7 days');
    await age(used!, 'last_used_at', '6 days 23 hours');
    await age(old!, 'expires_at', '30 days');
    await age(recent!, 'expires_at', '29 days 23 hours');
    expect(await find(idle!)).toBeUndefined();
    expect(await find(old!)).toBeUndefined();
    expect(await find(used!)).toMatchObject({ id: userId });
    expect(await find(recent!)).toMatchObject({ id: userId });
    // The next login deletes the two expired sessions and keeps the live ones.
    await open(userId);
    expect(await count(userId)).toBe(3);
  });

  it('replaces the session a browser already had, also of another user', async () => {
    const [first, second] = [
      await activeUser('first@example.com'),
      await activeUser('second@example.com'),
    ];
    const [replaced, kept] = [await open(first), await open(first)];
    expect(
      await sessions.create(
        {
          userId: second,
          digest: newToken().digest,
          checkedEmail: 'second@example.com',
          checkedHash: hash,
          userAgent: null,
          replaced,
        },
        soon(),
      ),
    ).toBe(true);
    expect(await find(replaced)).toBeUndefined();
    expect(await find(kept)).toMatchObject({ id: first });
    expect(await count(second)).toBe(1);
  });

  it('records use at most every five minutes', async () => {
    const digest = await open(await activeUser('use@example.com'));
    const lastUse = async () => {
      const select = 'SELECT last_used_at FROM iam.sessions WHERE secret_hash = $1';
      return ((await admin.query(select, [digest])).rows[0].last_used_at as Date).getTime();
    };
    await age(digest, 'last_used_at', '4 minutes');
    const before = await lastUse();
    await find(digest);
    expect(await lastUse()).toBe(before);
    await age(digest, 'last_used_at', '1 minute');
    await find(digest);
    expect(await lastUse()).toBeGreaterThan(before);
  });

  it('opens none for an inactive account or an outdated login, and ends those it had', async () => {
    const { rows } = await admin.query<{ id: string }>(
      "INSERT INTO iam.users (email) VALUES ('pending@example.com') RETURNING id",
    );
    const checkedEmail = 'demoted@example.com';
    const attempt = { digest: newToken().digest, checkedEmail, checkedHash: hash, userAgent: null };
    expect(
      await sessions.create(
        { ...attempt, userId: rows[0]!.id, checkedEmail: 'pending@example.com' },
        soon(),
      ),
    ).toBe(false);
    const userId = await activeUser('demoted@example.com');
    // The password or email was changed after this login checked the old one.
    expect(await sessions.create({ ...attempt, userId, checkedHash: 'old' }, soon())).toBe(false);
    expect(
      await sessions.create({ ...attempt, userId, checkedEmail: 'old@example.com' }, soon()),
    ).toBe(false);
    const digest = await open(userId);
    await admin.query(
      "UPDATE iam.users SET status = 'pending_verification', password_hash = NULL WHERE id = $1",
      [userId],
    );
    expect(await find(digest)).toBeUndefined();
  });

  it('handles simultaneous logins that clean up the same sessions', async () => {
    const userId = await activeUser('parallel@example.com');
    const expired = await Promise.all(Array.from({ length: 8 }, () => open(userId)));
    await Promise.all(expired.map((digest) => age(digest, 'last_used_at', '8 days')));
    await Promise.all(Array.from({ length: 16 }, () => open(userId)));
    expect(await count(userId)).toBe(16);
  });

  it('never revives a session that is removed while it is used', async () => {
    const userId = await activeUser('race@example.com');
    const digests = await Promise.all(Array.from({ length: 8 }, () => open(userId)));
    await Promise.all(digests.map((digest) => age(digest, 'last_used_at', '1 hour')));
    await Promise.all(
      digests.flatMap((digest) => [find(digest), sessions.remove(digest, soon()), find(digest)]),
    );
    expect(await count(userId)).toBe(0);
    for (const digest of digests) expect(await find(digest)).toBeUndefined();
  });

  it('gives up on a blocked login without opening a session later', async () => {
    const userId = await activeUser('blocked@example.com');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [userId]);
    const attempt = sessions.create(
      {
        userId,
        digest: newToken().digest,
        checkedEmail: 'blocked@example.com',
        checkedHash: hash,
        userAgent: null,
      },
      AbortSignal.timeout(200),
    );
    await expect(attempt).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    await open(userId); // Takes the same lock, so the abandoned attempt is over.
    expect(await count(userId)).toBe(1);
  });
});
