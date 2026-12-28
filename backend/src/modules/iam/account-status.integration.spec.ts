import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import type { SettableStatus } from './domain/account-status.js';
import { newToken, type TokenDigest } from './domain/token.js';
import { PostgresRoleRepository } from './infrastructure/postgres/postgres-role.repository.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';
import { PostgresAccountStatusRepository } from './infrastructure/postgres/postgres-account-status.repository.js';
import { PostgresEmailChangeRepository } from './infrastructure/postgres/postgres-email-change.repository.js';
import { PostgresPasswordResetRepository } from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let sessions: PostgresSessionRepository;
let accounts: PostgresAccountStatusRepository;
let emails: PostgresEmailChangeRepository;
let resets: PostgresPasswordResetRepository;
let roles: PostgresRoleRepository;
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
  sessions = app.get(PostgresSessionRepository, { strict: false });
  accounts = app.get(PostgresAccountStatusRepository, { strict: false });
  emails = app.get(PostgresEmailChangeRepository, { strict: false });
  resets = app.get(PostgresPasswordResetRepository, { strict: false });
  roles = app.get(PostgresRoleRepository, { strict: false });
  users = app.get(PostgresUserRepository, { strict: false });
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
async function open({ userId, email }: Account): Promise<TokenDigest> {
  const { digest } = newToken();
  const session = { userId, digest, checkedEmail: email, checkedHash: 'old', userAgent: null };
  expect(await sessions.create(session, soon())).toBe(true);
  return digest;
}
type Admin = Account & { session: TokenDigest };
async function activeAdmin(name: string): Promise<Admin> {
  const account = await activeUser(name);
  await admin.query(
    "INSERT INTO iam.user_roles (user_id, role, granted_at) VALUES ($1, 'admin', now())",
    [account.userId],
  );
  return { ...account, session: await open(account) };
}
type Caller = Account & { session: TokenDigest };
const caller = ({ session: currentSession }: Caller) => ({
  checkedHash: 'old',
  currentSession,
  requestId: 'request',
});
const deactivate = (user: Caller, input = {}, signal = soon()) =>
  accounts.deactivate({ ...caller(user), userId: user.userId, ...input }, signal);
const setStatus = (actor: Admin, targetId: string, status: SettableStatus, input = {}) =>
  accounts.change(
    { ...caller(actor), actorId: actor.userId, targetId, status, reason: 'Fraud', ...input },
    soon(),
  );
const giveAdmin = (actor: Admin, targetId: string) =>
  roles.change({ ...caller(actor), actorId: actor.userId, targetId, roles: ['admin'] }, soon());
const isChanged = (outcome: Awaited<ReturnType<typeof setStatus>>) =>
  typeof outcome === 'object' && outcome.changed;

async function loggedInUser(name: string): Promise<Caller> {
  const account = await activeUser(name);
  return { ...account, session: await open(account) };
}
const tryLogIn = ({ userId, email }: Account) =>
  sessions.create(
    {
      userId,
      digest: newToken().digest,
      checkedEmail: email,
      checkedHash: 'old',
      userAgent: null,
    },
    soon(),
  );
async function reserveReset(email: string): Promise<TokenDigest | undefined> {
  const { digest } = newToken();
  return (await resets.reserve(email, digest, soon())) ? digest : undefined;
}
async function reserveEmail(user: Caller, newEmail: string): Promise<TokenDigest> {
  const { digest } = newToken();
  const { checkedHash, currentSession } = caller(user);
  const request = { userId: user.userId, checkedHash, currentSession, newEmail, digest };
  expect(await emails.reserve(request, soon())).toBe('reserved');
  return digest;
}
const statusOf = async ({ userId }: Account) => (await users.findById(userId, soon()))!.user.status;
/** Everything that could still give access to an account. */
const leftovers = async ({ userId }: Account) => {
  const tables = ['sessions', 'password_resets', 'email_changes', 'user_roles'];
  const counts = await Promise.all(
    tables.map((table) => admin.query(`SELECT 1 FROM iam.${table} WHERE user_id = $1`, [userId])),
  );
  return counts.reduce((sum, { rowCount }) => sum + rowCount!, 0);
};
const events = async ({ userId }: Account) =>
  (
    await admin.query(
      `SELECT action, actor_id, details, request_id FROM iam.audit_events
       WHERE target_id = $1 ORDER BY occurred_at`,
      [userId],
    )
  ).rows;
const activeAdmins = async () =>
  (
    await admin.query(
      `SELECT 1 FROM iam.user_roles r JOIN iam.users u ON u.id = r.user_id
       WHERE u.status = 'active'`,
    )
  ).rowCount;
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));
/** Runs both at once, alternating which one starts first. */
const race = (i: number, work: (() => Promise<unknown>)[]) =>
  Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));

// The rules concern all admins together, so each test starts without any.
beforeEach(async () => {
  await admin.query('DELETE FROM iam.users');
});

describe('active users with PostgreSQL', () => {
  it('are found among others', async () => {
    const [active, closed] = [await activeUser('open'), await activeUser('closed')];
    await admin.query(`UPDATE iam.users SET status = 'suspended' WHERE id = $1`, [closed.userId]);
    const ids = [closed.userId, active.userId, '00000000-0000-4000-8000-000000000000'];
    expect(await users.findActive(ids, soon())).toEqual([active.userId]);
  });
});

describe('deactivation with PostgreSQL', () => {
  it('ends everything that gives access and records it', async () => {
    await activeAdmin('remaining');
    const user = await activeAdmin('leaving');
    const bystander = await loggedInUser('bystander');
    await open(user);
    const reset = (await reserveReset(user.email))!;
    await reserveEmail(user, 'leaving-new@example.com');
    expect(await deactivate(user)).toBe('done');
    expect(await statusOf(user)).toBe('deactivated');
    expect(await leftovers(user)).toBe(0);
    expect(await sessions.findUser(user.session, soon())).toBeUndefined();
    expect(await sessions.findUser(bystander.session, soon())).toBeDefined();
    expect(await events(user)).toEqual([
      {
        action: 'account_deactivated',
        actor_id: user.userId,
        request_id: 'request',
        details: { before: 'active', after: 'deactivated', removedRoles: ['admin'] },
      },
    ]);

    expect(await tryLogIn(user)).toBe(false);
    expect(await reserveReset(user.email)).toBeUndefined();
    expect(await resets.confirm(reset, 'reset', soon())).toBeUndefined();
    await expect(users.create(user.email)).rejects.toMatchObject({ code: 'email_exists' });
  });

  it('needs a live session and the password that was checked', async () => {
    const user = await loggedInUser('careful');
    expect(await deactivate(user, { checkedHash: 'outdated' })).toBe('session_ended');
    const foreign = (await loggedInUser('foreign')).session;
    expect(await deactivate(user, { currentSession: foreign })).toBe('session_ended');
    expect(await statusOf(user)).toBe('active');
  });

  it('keeps the last active admin', async () => {
    const last = await activeAdmin('last');
    expect(await deactivate(last)).toBe('last_admin');
    expect(await sessions.findUser(last.session, soon())).toBeDefined();
    await activeAdmin('another');
    expect(await deactivate(last)).toBe('done');
  });

  it('changes nothing when the audit entry cannot be written', async () => {
    const user = await loggedInUser('rollback');
    const constraint =
      'ALTER TABLE iam.audit_events ADD CONSTRAINT injected CHECK (false) NOT VALID';
    await admin.query(constraint);
    await expect(deactivate(user)).rejects.toThrow('deactivate account failed');
    await admin.query('ALTER TABLE iam.audit_events DROP CONSTRAINT injected');
    expect(await statusOf(user)).toBe('active');
    expect(await sessions.findUser(user.session, soon())).toBeDefined();
  });

  it('gives up on a blocked request without a later effect', async () => {
    const user = await loggedInUser('blocked');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [user.userId]);
    await expect(deactivate(user, {}, AbortSignal.timeout(200))).rejects.toMatchObject({
      code: 'database_unavailable',
    });
    await blocker.query('ROLLBACK');
    await blocker.end();
    await open(user); // Takes the same lock, so the abandoned request is over.
    expect(await statusOf(user)).toBe('active');
  });
});

describe('status changes with PostgreSQL', () => {
  it('suspends at once and restores without the old role', async () => {
    const actor = await activeAdmin('actor');
    const target = await activeAdmin('target');
    await reserveReset(target.email);
    const done = { email: target.email, changed: true };
    expect(await setStatus(actor, target.userId, 'suspended')).toEqual(done);
    expect(await leftovers(target)).toBe(0);
    expect(await tryLogIn(target)).toBe(false);
    expect(await giveAdmin(actor, target.userId)).toBe('user_not_active');
    const again = await setStatus(actor, target.userId, 'suspended');
    expect(again).toEqual({ email: target.email, changed: false });

    expect(await setStatus(actor, target.userId, 'active', { reason: 'Appeal' })).toEqual(done);
    expect(await tryLogIn(target)).toBe(true);
    expect((await users.findById(target.userId, soon()))!.user.roles).toEqual([]);
    const common = { action: 'status_changed', actor_id: actor.userId, request_id: 'request' };
    expect(await events(target)).toEqual([
      {
        ...common,
        details: {
          before: 'active',
          after: 'suspended',
          reason: 'Fraud',
          removedRoles: ['admin'],
        },
      },
      {
        ...common,
        details: { before: 'suspended', after: 'active', reason: 'Appeal', removedRoles: [] },
      },
    ]);
  });

  it('can suspend or restore a deactivated account', async () => {
    const actor = await activeAdmin('restorer');
    const user = await loggedInUser('returning');
    await deactivate(user);
    expect(isChanged(await setStatus(actor, user.userId, 'suspended'))).toBe(true);
    expect(isChanged(await setStatus(actor, user.userId, 'active'))).toBe(true);
    expect(await tryLogIn(user)).toBe(true);
  });

  it('checks the admin and the target', async () => {
    const actor = await activeAdmin('checked');
    const user = await loggedInUser('ordinary');
    const outdated = { checkedHash: 'outdated' };
    expect(await setStatus(actor, user.userId, 'suspended', outdated)).toBe('session_ended');
    expect(await setStatus(user, actor.userId, 'suspended')).toBe('not_admin');
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect(await setStatus(actor, unknown, 'suspended')).toBe('user_not_found');
    const pending = await users.create('pending@example.com');
    for (const status of ['suspended', 'active'] as const) {
      expect(await setStatus(actor, pending.id, status)).toBe('user_not_verified');
    }
    expect(await statusOf(user)).toBe('active');
  });
});

describe('simultaneous status changes', () => {
  it('always leaves an admin when admins suspend each other or leave', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b] = [await activeAdmin(`a-${round}`), await activeAdmin(`b-${round}`)];
      const work =
        round % 2
          ? [setStatus(a, b.userId, 'suspended'), setStatus(b, a.userId, 'suspended')]
          : [deactivate(a), deactivate(b)];
      const outcomes = await Promise.all<unknown>(work);
      const refused = outcomes.filter(
        (outcome) => typeof outcome === 'string' && outcome !== 'done',
      );
      expect(refused).toEqual([round % 2 ? 'session_ended' : 'last_admin']);
      expect(await activeAdmins()).toBe(1);
      await admin.query('DELETE FROM iam.users');
    }
  });

  it('always leaves an admin when one steps down while the other leaves', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b] = [await activeAdmin(`c-${round}`), await activeAdmin(`d-${round}`)];
      const stepDown = { ...caller(a), actorId: a.userId, targetId: a.userId, roles: [] };
      await race(round, [() => roles.change(stepDown, soon()), () => deactivate(b)]);
      expect(await activeAdmins()).toBe(1);
      await admin.query('DELETE FROM iam.users');
    }
  });

  it('leaves no access after a login, reset, or email change at the same moment', async () => {
    const actor = await activeAdmin('racer');
    await rounds(async (i) => {
      const user = await loggedInUser(`access-${i}`);
      const reset = (await reserveReset(user.email))!;
      const digest = await reserveEmail(user, `access-new-${i}@example.com`);
      const confirmation = {
        userId: user.userId,
        digest,
        currentSession: user.session,
        newSession: newToken().digest,
        userAgent: null,
      };
      const others = [
        () => tryLogIn(user),
        () => resets.confirm(reset, 'reset', soon()),
        () => emails.confirm(confirmation, soon()),
      ];
      await race(i % 2, [
        others[i % 3]!,
        async () => expect(isChanged(await setStatus(actor, user.userId, 'suspended'))).toBe(true),
      ]);
      expect(await statusOf(user)).toBe('suspended');
      expect(await leftovers(user)).toBe(0);
    });
  });

  it('never leaves a suspended or deactivated account with a role', async () => {
    const [first, second] = [await activeAdmin('giver'), await activeAdmin('suspender')];
    await rounds(async (i) => {
      const user = await loggedInUser(`role-${i}`);
      await race(i, [
        () => giveAdmin(first, user.userId),
        () => (i % 4 < 2 ? deactivate(user) : setStatus(second, user.userId, 'suspended')),
      ]);
      expect(await statusOf(user)).not.toBe('active');
      expect(await leftovers(user)).toBe(0);
    });
  });
});
