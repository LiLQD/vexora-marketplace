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
import type { Role } from './domain/role.js';
import { newToken, type TokenDigest } from './domain/token.js';
import { PostgresRoleRepository } from './infrastructure/postgres/postgres-role.repository.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';
import { PostgresPasswordChangeRepository } from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let sessions: PostgresSessionRepository;
let passwords: PostgresPasswordChangeRepository;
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
  passwords = app.get(PostgresPasswordChangeRepository, { strict: false });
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
const change = (actor: Admin, targetId: string, wanted: Role[], input = {}, signal = soon()) =>
  roles.change(
    {
      actorId: actor.userId,
      checkedHash: 'old',
      currentSession: actor.session,
      targetId,
      roles: wanted,
      requestId: 'request',
      ...input,
    },
    signal,
  );
const rolesOf = async (userId: string) => (await users.findById(userId, soon()))!.user.roles;
const events = async (targetId: string) =>
  (
    await admin.query(
      `SELECT action, actor_id, details, request_id FROM iam.audit_events
       WHERE target_id = $1 ORDER BY occurred_at`,
      [targetId],
    )
  ).rows;
const adminCount = async () => (await admin.query('SELECT 1 FROM iam.user_roles')).rowCount;
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));

// The rules concern all admins together, so each test starts without any.
beforeEach(async () => {
  await admin.query('DELETE FROM iam.users');
});

describe('role changes with PostgreSQL', () => {
  it('gives and removes a role at once and records both', async () => {
    const actor = await activeAdmin('actor');
    const target = await activeUser('target');
    const session = await open(target);
    expect((await sessions.findUser(session, soon()))!.roles).toEqual([]);

    expect(await change(actor, target.userId, ['admin'])).toBe('done');
    expect((await sessions.findUser(session, soon()))!.roles).toEqual(['admin']);
    expect(await change(actor, target.userId, ['admin'], { requestId: 'repeated' })).toBe('done');
    expect(await change(actor, target.userId, [], { requestId: 'second' })).toBe('done');
    expect((await sessions.findUser(session, soon()))!.roles).toEqual([]);

    const common = { action: 'roles_changed', actor_id: actor.userId };
    expect(await events(target.userId)).toEqual([
      { ...common, request_id: 'request', details: { before: [], after: ['admin'] } },
      { ...common, request_id: 'second', details: { before: ['admin'], after: [] } },
    ]);
  });

  it('keeps the history of deleted accounts', async () => {
    const actor = await activeAdmin('historian');
    const target = await activeUser('deleted');
    await change(actor, target.userId, ['admin']);
    await admin.query('DELETE FROM iam.users WHERE id = $1', [target.userId]);
    expect(await events(target.userId)).toHaveLength(1);
    expect(await adminCount()).toBe(1);
  });

  it('never removes the last active admin', async () => {
    const actor = await activeAdmin('last');
    expect(await change(actor, actor.userId, [])).toBe('last_admin');
    expect(await change(actor, actor.userId, ['admin'])).toBe('done');
    const other = await activeAdmin('other');
    expect(await change(actor, actor.userId, [])).toBe('done');
    expect(await rolesOf(actor.userId)).toEqual([]);
    expect(await change(other, other.userId, [])).toBe('last_admin');
  });

  it('does not count an admin who cannot log in', async () => {
    const [actor, inactive] = [await activeAdmin('only-active'), await activeAdmin('inactive')];
    await admin.query(
      "UPDATE iam.users SET status = 'pending_verification', password_hash = NULL WHERE id = $1",
      [inactive.userId],
    );
    expect(await change(actor, actor.userId, [])).toBe('last_admin');
    await admin.query('DELETE FROM iam.user_roles WHERE user_id = $1', [actor.userId]);
    expect(await roles.grantFirstAdmin(actor.email, soon())).toBe('done');
  });

  it('checks the admin again: session, password, and role', async () => {
    const [actor, other] = [await activeAdmin('checked'), await activeAdmin('second')];
    const target = await activeUser('unchanged');
    const wrong = { currentSession: other.session };
    expect(await change(actor, target.userId, ['admin'], wrong)).toBe('session_ended');
    const outdated = { checkedHash: 'outdated' };
    expect(await change(actor, target.userId, ['admin'], outdated)).toBe('session_ended');
    await change(other, actor.userId, []);
    expect(await change(actor, target.userId, ['admin'])).toBe('not_admin');
    await sessions.remove(other.session, soon());
    expect(await change(other, target.userId, ['admin'])).toBe('session_ended');
    expect(await rolesOf(target.userId)).toEqual([]);
    expect(await events(target.userId)).toEqual([]);
  });

  it('refuses unknown and unverified users', async () => {
    const actor = await activeAdmin('strict');
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect(await change(actor, unknown, ['admin'])).toBe('user_not_found');
    const pending = await users.create('pending@example.com');
    expect(await change(actor, pending.id, ['admin'])).toBe('user_not_verified');
    expect(await change(actor, pending.id, [])).toBe('done');
  });

  it('changes nothing when the audit entry cannot be written', async () => {
    const actor = await activeAdmin('rollback');
    const target = await activeUser('rolled-back');
    const constraint =
      'ALTER TABLE iam.audit_events ADD CONSTRAINT injected CHECK (false) NOT VALID';
    await admin.query(constraint);
    await expect(change(actor, target.userId, ['admin'])).rejects.toThrow('change roles failed');
    await expect(change(actor, target.userId, ['admin'])).rejects.toThrow('change roles failed');
    await admin.query('ALTER TABLE iam.audit_events DROP CONSTRAINT injected');
    expect(await rolesOf(target.userId)).toEqual([]);
  });

  it('gives up on a blocked change without a later effect', async () => {
    const actor = await activeAdmin('blocked');
    const target = await activeUser('blocked-target');
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM iam.users WHERE id = $1 FOR UPDATE', [target.userId]);
    const attempt = change(actor, target.userId, ['admin'], {}, AbortSignal.timeout(200));
    await expect(attempt).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    // Waits for the same turn, so the abandoned change is over.
    expect(await change(actor, target.userId, [])).toBe('done');
    expect(await events(target.userId)).toEqual([]);
  });
});

describe('first admin with PostgreSQL', () => {
  it('needs a verified account and works once', async () => {
    const grant = (email: string) => roles.grantFirstAdmin(email, soon());
    expect(await grant('nobody@example.com')).toBe('user_not_found');
    await users.create('unverified@example.com');
    expect(await grant('unverified@example.com')).toBe('user_not_verified');
    const first = await activeUser('first');
    expect(await grant(first.email)).toBe('done');
    expect(await rolesOf(first.userId)).toEqual(['admin']);
    expect(await events(first.userId)).toEqual([
      {
        action: 'first_admin_granted',
        actor_id: null,
        request_id: null,
        details: { before: [], after: ['admin'] },
      },
    ]);
    expect(await grant(first.email)).toBe('admin_exists');
    const second = await activeUser('second');
    expect(await grant(second.email)).toBe('admin_exists');
  });

  it('lets one of many simultaneous commands win', async () => {
    const accounts = await rounds((i) => activeUser(`candidate-${i}`));
    const results = await rounds((i) => roles.grantFirstAdmin(accounts[i]!.email, soon()));
    expect(results.filter((result) => result === 'done')).toHaveLength(1);
    expect(results.filter((result) => result === 'admin_exists')).toHaveLength(11);
    expect(await adminCount()).toBe(1);
  });
});

describe('simultaneous role changes', () => {
  it('always leaves an admin when admins remove each other', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b] = [await activeAdmin(`a-${round}`), await activeAdmin(`b-${round}`)];
      const outcomes = await Promise.all([change(a, b.userId, []), change(b, a.userId, [])]);
      expect(outcomes.toSorted()).toEqual(['done', 'not_admin']);
      expect(await adminCount()).toBe(1);
      await admin.query('DELETE FROM iam.users');
    }
  });

  it('always leaves an admin when every admin steps down', async () => {
    const admins = await rounds((i) => activeAdmin(`steps-down-${i}`));
    const outcomes = await rounds((i) => change(admins[i]!, admins[i]!.userId, []));
    expect(outcomes.filter((outcome) => outcome === 'last_admin')).toHaveLength(1);
    expect(await adminCount()).toBe(1);
  });

  it('refuses an admin whose password changes first', async () => {
    const spare = await activeAdmin('spare');
    await rounds(async (i) => {
      const actor = await activeAdmin(`password-${i}`);
      const target = await activeUser(`password-target-${i}`);
      const passwordChange = {
        userId: actor.userId,
        checkedHash: 'old',
        newHash: 'new',
        currentSession: actor.session,
        newSession: newToken().digest,
        userAgent: null,
      };
      const [outcome, changed] = await Promise.all([
        change(actor, target.userId, ['admin']),
        passwords.change(passwordChange, soon()),
      ]);
      expect(changed).toBe(true);
      expect(['done', 'session_ended']).toContain(outcome);
      expect(await rolesOf(target.userId)).toEqual(outcome === 'done' ? ['admin'] : []);
    });
    expect(await rolesOf(spare.userId)).toEqual(['admin']);
  });
});
