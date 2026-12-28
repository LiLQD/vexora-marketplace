import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Reply, SendOptions } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, ME, PASSWORD, REGISTER, RESET, activate, api, assertCleanLogs, assertError, mail, rememberSecret, sessionCookie,
  stack, useStack,
} from '../support/suite.ts';

useStack();

const DEACTIVATE = '/api/v1/iam/me/deactivation';
const STATUS = '/api/v1/iam/admin/users/{id}/status';
const ROLES = '/api/v1/iam/admin/users/{id}/roles';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const WRONG = 'a wrong but long passphrase';
const REASON = 'Reported for fraud';
rememberSecret(WRONG);
rememberSecret(REASON);
const ADMIN = 'admin@example.com';
let admin: { cookie: string; id: string };

const logIn = (email: string, password = PASSWORD) => api.post(LOGIN, { email, password });
const me = (Cookie: string) => api.call('GET', ME, { Cookie });
const deactivate = (Cookie: string, current_password = PASSWORD, headers = {}) =>
  api.post(DEACTIVATE, { current_password }, { headers: { Cookie, ...headers } });
const setStatus = (id: string, status: string, { cookie = admin.cookie, reason = REASON, password = PASSWORD, headers = {} } = {}): Promise<Reply> => {
  const options: SendOptions = { documentedAs: STATUS, headers: { Cookie: cookie, ...headers } };
  return api.put(STATUS.replace('{id}', id), { status, reason, current_password: password }, options);
};
const received = async (email: string, subject: string) =>
  (await mail.sentTo(email)).filter((sent) => sent.subject === subject).length;
async function activeSession(email: string): Promise<{ cookie: string; id: string }> {
  await activate(email);
  const cookie = sessionCookie(await logIn(email));
  return { cookie, id: (await me(cookie)).json.id };
}

// Runs first: the other tests need this admin.
test('starts with one admin', async () => {
  admin = await activeSession(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
});

describeRequestRules({ path: DEACTIVATE, field: 'current_password', limit: 8192, attempts: 10, as: 'rules@example.com' });
describeRequestRules({
  path: STATUS.replace('{id}', UNKNOWN), documentedAs: STATUS, method: 'PUT', field: 'status', limit: 8192, attempts: 20,
  unsupported: ['GET', 'POST', 'DELETE'], as: 'rules-admin@example.com',
  prepare: async () => {
    const { id } = (await me(sessionCookie(await logIn('rules-admin@example.com')))).json;
    const body = { roles: ['admin'], current_password: PASSWORD };
    const reply = await api.put(ROLES.replace('{id}', id), body, { documentedAs: ROLES, headers: { Cookie: admin.cookie } });
    assert.equal(reply.status, 200, reply.text);
  },
});

describe('deactivation', () => {
  test('logs out everywhere, tells the owner, and can be undone by an admin', async () => {
    const email = 'leaving@example.com';
    const { cookie, id } = await activeSession(email);
    const other = sessionCookie(await logIn(email));
    const reply = await deactivate(cookie);
    assert.equal(reply.status, 204, reply.text);
    assert.match(reply.headers['set-cookie']![0]!, /^__Host-session=; Path=\/; Expires=Thu, 01 Jan 1970 .*Secure/);
    for (const ended of [cookie, other]) assertError(await me(ended), 401, 'unauthenticated');
    assert.equal(await received(email, 'Your Vexora account was deactivated'), 1);

    assertError(await logIn(email), 403, 'account_deactivated');
    assertError(await logIn(email, WRONG), 401, 'invalid_credentials');
    assertError(await api.post(REGISTER, { email }), 409, 'email_exists');
    assert.equal((await api.post(RESET, { email })).status, 202);
    assert.equal(await received(email, 'Reset your Vexora password'), 0);

    assert.deepEqual((await setStatus(id, 'active')).json, { id, status: 'active' });
    assert.equal(await received(email, 'Your Vexora account was restored'), 1);
    sessionCookie(await logIn(email));
  });

  test('refuses missing sessions, other sites, wrong passwords, and the last admin', async () => {
    const { cookie } = await activeSession('staying@example.com');
    assertError(await deactivate(''), 401, 'unauthenticated');
    assertError(await deactivate(cookie, PASSWORD, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    assertError(await deactivate(cookie, ''), 422, 'validation_failed', ['current_password']);
    assertError(await deactivate(cookie, WRONG), 422, 'incorrect_password', ['current_password']);
    assert.equal((await me(cookie)).status, 200);
  });

  test('limits wrong guesses', async () => {
    const { cookie } = await activeSession('guesses@example.com');
    for (let i = 0; i < 5; i++) assertError(await deactivate(cookie, WRONG), 422, 'incorrect_password', ['current_password']);
    assertError(await deactivate(cookie), 429, 'rate_limited');
  });
});

describe('suspension', () => {
  test('blocks the account at once and explains it only to its owner', async () => {
    const email = 'suspended@example.com';
    const { cookie, id } = await activeSession(email);
    const reply = await setStatus(id.toUpperCase(), 'suspended');
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json, { id, status: 'suspended' });
    assertError(await me(cookie), 401, 'unauthenticated');
    assertError(await logIn(email), 403, 'account_suspended');
    assertError(await logIn(email, WRONG), 401, 'invalid_credentials');

    // Repeating it changes nothing, so it sends no second notice.
    assert.equal((await setStatus(id, 'suspended')).status, 200);
    const subject = 'Your Vexora account was suspended';
    const notices = (await mail.sentTo(email)).filter((sent) => sent.subject === subject);
    assert.equal(notices.length, 1);
    assert.ok(!notices[0]!.text.includes(REASON));

    const body = { roles: ['admin'], current_password: PASSWORD };
    const options = { documentedAs: ROLES, headers: { Cookie: admin.cookie } };
    assertError(await api.put(ROLES.replace('{id}', id), body, options), 409, 'user_not_active');
  });

  test('accepts the longest escaped password and reason', async () => {
    const [password, reason] = ['\\ud83d\\udd11'.repeat(128), '\\ud83d\\udd11'.repeat(200)];
    const body = `{"status":"suspended","reason":"${reason}","current_password":"${password}"}`;
    const options = { documentedAs: STATUS, headers: { Cookie: admin.cookie } };
    assertError(await api.put(STATUS.replace('{id}', UNKNOWN), body, options), 422, 'incorrect_password', ['current_password']);
  });

  test('refuses ordinary users, invalid input, and accounts it cannot change', async () => {
    const user = await activeSession('ordinary@example.com');
    assertError(await setStatus(user.id, 'suspended', { cookie: '' }), 401, 'unauthenticated');
    assertError(await setStatus(admin.id, 'suspended', { cookie: user.cookie }), 403, 'admin_required');
    assertError(await setStatus(user.id, 'suspended', { headers: { 'Sec-Fetch-Site': 'same-site' } }), 403, 'cross_origin_request');
    for (const status of ['', 'deactivated', 'pending_verification', 'Active']) {
      assertError(await setStatus(user.id, status), 422, 'validation_failed', ['status']);
    }
    for (const reason of [' ', 'x'.repeat(201), 'a\0b', 'a\ud83d']) {
      assertError(await setStatus(user.id, 'suspended', { reason }), 422, 'validation_failed', ['reason']);
    }
    for (const id of [UNKNOWN, 'x']) assertError(await setStatus(id, 'suspended'), 404, 'user_not_found');
    assertError(await setStatus(admin.id, 'suspended'), 409, 'own_account');
    const pending = await api.post(REGISTER, { email: 'pending@example.com' });
    assertError(await setStatus(pending.json.id, 'suspended'), 409, 'user_not_verified');
    assert.equal((await me(user.cookie)).status, 200);
  });
});

// These tests remove the other admin and then stop shared services, so they run last and in this order.
describe('last admin and outages', () => {
  test('keeps the last admin', async () => {
    const other = (await me(sessionCookie(await logIn('rules-admin@example.com')))).json.id;
    assert.equal((await setStatus(other, 'suspended')).status, 200);
    assertError(await deactivate(admin.cookie), 409, 'last_admin');
    assert.equal((await me(admin.cookie)).status, 200);
  });

  test('suspends even when the notice fails, and reports database outages', async () => {
    const { cookie, id } = await activeSession('outage@example.com');
    await stack.stopMail();
    assert.equal((await setStatus(id, 'suspended')).status, 200);
    assertError(await me(cookie), 401, 'unauthenticated');
    assert.ok(stack.logs.includes('Account status notification could not be sent'));
    await stack.stopDatabase();
    assertError(await setStatus(id, 'active'), 503, 'database_unavailable');
    assertError(await deactivate(admin.cookie), 503, 'database_unavailable');
  });
});

test('never logs passwords, tokens, or reasons', assertCleanLogs);
