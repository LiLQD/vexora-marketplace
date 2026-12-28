import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Reply, SendOptions } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  CHANGE, LOGIN, ME, PASSWORD, activate, api, assertCleanLogs, assertError, register, rememberSecret, sessionCookie, stack,
  useStack,
} from '../support/suite.ts';

useStack();

const DOCUMENTED = '/api/v1/iam/admin/users/{id}/roles';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const WRONG = 'a wrong but long passphrase';
rememberSecret(WRONG);
const ADMIN = 'admin@example.com';
const pathOf = (id: string) => DOCUMENTED.replace('{id}', id);

const logIn = async (email: string) => sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
const setRoles = (Cookie: string, id: string, roles: string[], options: SendOptions = {}, current_password = PASSWORD) =>
  api.put(pathOf(id), { roles, current_password }, { ...options, documentedAs: DOCUMENTED, headers: { Cookie, ...options.headers } });
const me = async (Cookie: string): Promise<Reply['json']> => (await api.call('GET', ME, { Cookie })).json;
async function activeSession(email: string): Promise<{ cookie: string; id: string }> {
  await activate(email);
  const cookie = await logIn(email);
  return { cookie, id: (await me(cookie)).id };
}

// Runs first: it creates the only admin that the other tests start from.
describe('first admin command', () => {
  test('needs one verified account, and works once', async () => {
    const refused = async (email: string, message: string) => {
      const { ok, output } = await stack.firstAdmin(email);
      assert.equal(ok, false);
      assert.ok(output.includes(message), output);
    };
    await refused('', 'EMAIL must be a valid email address');
    await refused(ADMIN, 'User not found');
    await register(ADMIN);
    await refused(ADMIN, 'has not verified their email');
    await activate('first@example.com');
    const { ok, output } = await stack.firstAdmin(' First@EXAMPLE.com ');
    assert.ok(ok, output);
    await refused('first@example.com', 'There is already an admin');
    assert.deepEqual((await me(await logIn('first@example.com'))).roles, ['admin']);
    assert.ok(!stack.logs.includes('first@example.com'));
  });
});

async function makeAdmin(email: string): Promise<{ cookie: string; id: string }> {
  const account = await activeSession(email);
  const reply = await setRoles(await logIn('first@example.com'), account.id, ['admin']);
  assert.equal(reply.status, 200, reply.text);
  return account;
}

describeRequestRules({
  path: pathOf(UNKNOWN), documentedAs: DOCUMENTED, method: 'PUT', field: 'current_password', limit: 4096, attempts: 20,
  unsupported: ['GET', 'POST', 'DELETE'], as: 'rules@example.com',
  prepare: async () => {
    const { id } = await me(await logIn('rules@example.com'));
    assert.equal((await setRoles(await logIn('first@example.com'), id, ['admin'])).status, 200);
  },
});

describe('changing roles', () => {
  test('gives and removes the role without a new login', async () => {
    const admin = await makeAdmin('giver@example.com');
    const target = await activeSession('receiver@example.com');
    assert.deepEqual((await me(target.cookie)).roles, []);
    assertError(await setRoles(target.cookie, target.id, ['admin']), 403, 'admin_required');

    const reply = await setRoles(admin.cookie, target.id.toUpperCase(), ['admin']);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json, { id: target.id, roles: ['admin'] });
    assert.deepEqual((await me(target.cookie)).roles, ['admin']);
    assert.deepEqual((await setRoles(admin.cookie, target.id, ['admin'])).json, reply.json);

    // The new admin can act at once, also against the one who appointed them.
    assert.deepEqual((await setRoles(target.cookie, admin.id, [])).json, { id: admin.id, roles: [] });
    assertError(await setRoles(admin.cookie, target.id, []), 403, 'admin_required');
  });

  test('refuses ordinary users, missing sessions, and other sites', async () => {
    const admin = await makeAdmin('guarded@example.com');
    const user = await activeSession('ordinary@example.com');
    assertError(await setRoles('', user.id, ['admin']), 401, 'unauthenticated');
    // Ordinary users learn nothing about which accounts or inputs are valid.
    for (const id of [user.id, UNKNOWN, 'x']) assertError(await setRoles(user.cookie, id, ['owner']), 403, 'admin_required');
    const headers = { 'Sec-Fetch-Site': 'same-site' };
    assertError(await setRoles(admin.cookie, user.id, ['admin'], { headers }), 403, 'cross_origin_request');
    assert.deepEqual((await me(user.cookie)).roles, []);
  });

  test('refuses invalid input, and unknown and unverified users', async () => {
    const admin = await makeAdmin('strict@example.com');
    const send = (body: unknown) => api.put(pathOf(UNKNOWN), body, { documentedAs: DOCUMENTED, headers: { Cookie: admin.cookie } });
    assertError(await send({}), 422, 'validation_failed', ['current_password', 'roles']);
    assertError(await send({ roles: 'admin', current_password: PASSWORD }), 400, 'invalid_json');
    assertError(await send({ roles: [null], current_password: PASSWORD }), 400, 'invalid_json');
    assertError(await setRoles(admin.cookie, UNKNOWN, ['owner']), 422, 'validation_failed', ['roles']);
    for (const id of [UNKNOWN, 'x']) assertError(await setRoles(admin.cookie, id, ['admin']), 404, 'user_not_found');
    const pending = await api.post('/api/v1/iam/registrations', { email: 'pending@example.com' });
    assert.deepEqual(pending.json.roles, []);
    assertError(await setRoles(admin.cookie, pending.json.id, ['admin']), 409, 'user_not_verified');
  });

  test('shares the limit on wrong passwords with password changes', async () => {
    const admin = await makeAdmin('guesses@example.com');
    for (let i = 0; i < 4; i++) {
      assertError(await setRoles(admin.cookie, UNKNOWN, [], {}, WRONG), 422, 'incorrect_password', ['current_password']);
    }
    const body = { current_password: WRONG, new_password: 'another unique passphrase' };
    assertError(await api.put(CHANGE, body, { headers: { Cookie: admin.cookie } }), 422, 'incorrect_password', ['current_password']);
    assertError(await setRoles(admin.cookie, UNKNOWN, []), 429, 'rate_limited');
  });

  // Removes every other admin, so it runs after the tests that need them.
  test('keeps the last admin', async () => {
    const first = await logIn('first@example.com');
    const { id } = await me(first);
    for (const email of ['receiver', 'guarded', 'strict', 'guesses', 'rules']) {
      const account = await me(await logIn(`${email}@example.com`));
      assert.equal((await setRoles(first, account.id, [])).status, 200);
    }
    assertError(await setRoles(first, id, []), 409, 'last_admin');
    assert.deepEqual((await me(first)).roles, ['admin']);
  });

  // Stops the database, so it runs last.
  test('reports database outages as temporary', async () => {
    const cookie = await logIn('first@example.com');
    await stack.stopDatabase();
    assertError(await setRoles(cookie, UNKNOWN, []), 503, 'database_unavailable');
    assert.equal((await stack.firstAdmin(ADMIN)).ok, false);
  });
});

test('never logs passwords or tokens', assertCleanLogs);
