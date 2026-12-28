import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { newIp, type Reply, type SendOptions } from '../support/client.ts';
import { assertDocumented } from '../support/openapi.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  CONFIRM, LOGIN, LOGOUT, ME, PASSWORD, UUID_V4, api, assertCleanLogs, assertError, countBy, register, rememberSecret,
  requestToken, stack, useStack,
} from '../support/suite.ts';

useStack();

describeRequestRules({ path: LOGIN, field: 'email', limit: 4096, attempts: 10 });

const email = 'buyer@example.com';
const logIn = (options?: SendOptions) => api.post(LOGIN, { email, password: PASSWORD }, options);

/** Sends a request without a body and checks the reply against the OpenAPI document. */
async function call(method: string, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  const reply = await api.send(path, { method, headers });
  assertDocumented(method, path, reply);
  return reply;
}

/** Returns the Cookie header a browser would send back. */
function sessionCookie(reply: Reply): string {
  assert.equal(reply.status, 201, reply.text);
  const [cookie, ...attributes] = reply.headers['set-cookie']![0]!.split('; ');
  assert.match(cookie!, /^__Host-session=[A-Za-z0-9_-]{43}$/);
  rememberSecret(cookie!.split('=')[1]!);
  const kept = attributes.filter((attribute) => !attribute.startsWith('Expires='));
  assert.deepEqual(kept.sort(), ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure']);
  return cookie!;
}

describe('sessions', () => {
  before(async () => {
    await register(email);
    const reply = await api.post(CONFIRM, { token: await requestToken(email), password: PASSWORD });
    assert.equal(reply.status, 200, reply.text);
  });

  test('logs in, identifies the user, and logs out', async () => {
    const login = await api.post(LOGIN, { email: ' Buyer@EXAMPLE.com ', password: PASSWORD });
    const cookie = sessionCookie(login);
    assert.match(login.json.id, UUID_V4);
    assert.equal(login.json.email, email);
    assert.equal(login.json.status, 'active');

    const me = await call('GET', ME, { Cookie: `theme=dark; ${cookie}` });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json, login.json);
    assert.equal(me.headers['cache-control'], 'no-store');

    const logout = await call('DELETE', LOGOUT, { Cookie: cookie });
    assert.equal(logout.status, 204);
    // HTTP forbids Content-Length on a 204; the body itself is always dropped.
    assert.equal(logout.headers['content-length'], undefined);
    assert.equal(logout.headers['content-type'], undefined);
    assert.equal(logout.headers['cache-control'], 'no-store');
    assert.match(logout.headers['set-cookie']![0]!, /^__Host-session=; Path=\/; Expires=Thu, 01 Jan 1970 .*Secure/);
    assertError(await call('GET', ME, { Cookie: cookie }), 401, 'unauthenticated');
    assert.equal((await call('DELETE', LOGOUT, { Cookie: cookie })).status, 204);
    assert.equal((await call('DELETE', LOGOUT)).status, 204);
  });

  test('ends only the current session', async () => {
    const [first, second] = [sessionCookie(await logIn()), sessionCookie(await logIn())];
    assert.notEqual(first, second);
    await call('DELETE', LOGOUT, { Cookie: first });
    assert.equal((await call('GET', ME, { Cookie: first })).status, 401);
    assert.equal((await call('GET', ME, { Cookie: second })).status, 200);
  });

  test('replaces the session of a browser that logs in again', async () => {
    const first = sessionCookie(await logIn());
    const headers = { Cookie: first };
    const refused = await api.post(LOGIN, { email, password: 'a wrong but long passphrase' }, { headers });
    assertError(refused, 401, 'invalid_credentials');
    assert.equal((await call('GET', ME, headers)).status, 200);
    const second = sessionCookie(await logIn({ headers }));
    assert.equal((await call('GET', ME, headers)).status, 401);
    assert.equal((await call('GET', ME, { Cookie: second })).status, 200);
  });

  test('refuses missing, malformed, and unknown sessions alike', async () => {
    const cookies = ['', 'session=x', '__Host-session=', '__Host-session=invalid', `__Host-session=${'A'.repeat(43)}`];
    for (const Cookie of cookies) assertError(await call('GET', ME, { Cookie }), 401, 'unauthenticated');
  });

  test('answers every refused login identically', async () => {
    await register('unverified@example.com');
    const attempts = [
      { email, password: 'a wrong but long passphrase' },
      { email, password: ` ${PASSWORD}` },
      { email: 'missing@example.com', password: PASSWORD },
      { email: 'unverified@example.com', password: PASSWORD },
      { email: 'not an email', password: PASSWORD },
      { email: 'nul\0@example.com', password: PASSWORD },
    ];
    const messages = new Set<string>();
    for (const attempt of attempts) {
      const reply = await api.post(LOGIN, attempt);
      assertError(reply, 401, 'invalid_credentials');
      assert.equal(reply.headers['set-cookie'], undefined);
      messages.add(reply.json.error.message);
    }
    assert.equal(messages.size, 1);
    assertError(await api.post(LOGIN, {}), 422, 'validation_failed', ['email', 'password']);
  });

  test('refuses requests that a browser sent for another site', async () => {
    const cookie = sessionCookie(await logIn());
    const foreign: Record<string, string>[] = [
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'https://evil.example' },
    ];
    for (const headers of foreign) {
      assertError(await logIn({ headers }), 403, 'cross_origin_request');
      assertError(await call('DELETE', LOGOUT, { ...headers, Cookie: cookie }), 403, 'cross_origin_request');
    }
    assert.equal((await call('GET', ME, { Cookie: cookie })).status, 200);
    sessionCookie(await logIn({ headers: { 'Sec-Fetch-Site': 'same-origin', Origin: stack.baseUrl } }));
  });

  test('limits guesses per address and email without locking out the owner', async () => {
    const ip = newIp();
    const guess = (address: string) => api.post(LOGIN, { email: address, password: 'a wrong but long passphrase' }, { ip });
    for (let i = 0; i < 5; i++) assertError(await guess(i % 2 ? email : email.toUpperCase()), 401, 'invalid_credentials');
    assertError(await guess(email), 429, 'rate_limited');
    assertError(await guess('other@example.com'), 401, 'invalid_credentials');
    sessionCookie(await logIn());
  });

  test('forgets failed attempts after a successful login', async () => {
    const ip = newIp();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 3; i++) {
        assertError(await api.post(LOGIN, { email, password: 'a wrong but long passphrase' }, { ip }), 401, 'invalid_credentials');
      }
      sessionCookie(await logIn({ ip }));
    }
  });

  test('bounds simultaneous password checks', async () => {
    const replies = await Promise.all(Array.from({ length: 16 }, () => logIn()));
    assert.ok(countBy(replies, 201) >= 1);
    for (const reply of replies) {
      if (reply.status === 201) sessionCookie(reply);
      else assertError(reply, 503, 'password_busy');
    }
  });

  test('distinguishes unsupported methods', async () => {
    assert.equal((await api.send(ME, { method: 'POST' })).status, 405);
    assert.equal((await api.send(LOGOUT)).status, 405);
  });

  // Stops the database, so it runs last.
  test('reports database outages as temporary', async () => {
    const Cookie = sessionCookie(await logIn());
    await stack.stopDatabase();
    assertError(await logIn(), 503, 'database_unavailable');
    assertError(await call('GET', ME, { Cookie }), 503, 'database_unavailable');
    const logout = await call('DELETE', LOGOUT, { Cookie });
    assertError(logout, 503, 'database_unavailable');
    // The session may still exist, so the browser keeps its cookie and can retry.
    assert.equal(logout.headers['set-cookie'], undefined);
  });
});

test('never logs passwords or tokens', assertCleanLogs);
