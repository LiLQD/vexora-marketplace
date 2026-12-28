import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import {
  CHANGE, LOGIN, ME, PASSWORD, SESSIONS, UUID_V4, activate, api, assertCleanLogs, assertError, rememberSecret,
  sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const NEXT = 'another unique passphrase';
rememberSecret(NEXT);
const CROSS_SITE = { 'Sec-Fetch-Site': 'same-site' };
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

/** Logs in as a browser that sends this name. */
async function logIn(email: string, browser?: string): Promise<string> {
  const headers: Record<string, string> = browser === undefined ? {} : { 'User-Agent': browser };
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }, { headers }));
}
const list = (Cookie: string) => api.call('GET', SESSIONS, { Cookie });
const end = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('DELETE', `${SESSIONS}/${id}`, { Cookie, ...headers }, `${SESSIONS}/{id}`, ip);
const endOthers = (Cookie: string, headers = {}, ip?: string) => api.call('DELETE', SESSIONS, { Cookie, ...headers }, SESSIONS, ip);
const status = async (Cookie: string) => (await api.send(ME, { headers: { Cookie } })).status;
const currentId = async (cookie: string): Promise<string> =>
  (await list(cookie)).json.sessions.find((session: any) => session.current).id;

describe('session list', () => {
  test('shows every live session without its secret', async () => {
    const email = 'list@example.com';
    await activate(email);
    const started = Date.now();
    const [plain, phone, laptop] = [await logIn(email), await logIn(email, 'Phone'), await logIn(email, `Laptop ${'x'.repeat(300)}`)];
    const reply = await list(phone);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.headers['cache-control'], 'no-store');
    const { sessions } = reply.json;
    assert.deepEqual(sessions.map((session: any) => session.user_agent), ['Phone', `Laptop ${'x'.repeat(248)}`, null]);
    assert.deepEqual(sessions.map((session: any) => session.current), [true, false, false]);
    for (const session of sessions) {
      assert.match(session.id, UUID_V4);
      assert.ok(Math.abs(Date.parse(session.created_at) - started) < 60_000);
      assert.equal(Date.parse(session.expires_at) - Date.parse(session.created_at), 30 * 24 * 60 * 60_000);
    }
    for (const cookie of [plain, phone, laptop]) assert.ok(!reply.text.includes(cookie.split('=')[1]!));
    assert.equal((await list(laptop)).json.sessions.find((session: any) => session.current).id, sessions[1].id);
  });

  test('records the browser again when a password change replaces the session', async () => {
    const email = 'replaced@example.com';
    await activate(email);
    const headers = { Cookie: await logIn(email, 'Before'), 'User-Agent': 'After' };
    const body = { current_password: PASSWORD, new_password: NEXT };
    const cookie = sessionCookie(await api.put(CHANGE, body, { headers }), 204);
    assert.deepEqual((await list(cookie)).json.sessions.map((session: any) => session.user_agent), ['After']);
  });
});

describe('ending sessions', () => {
  const email = 'end@example.com';
  before(() => activate(email));

  test('ends one session and keeps the rest', async () => {
    const [current, target, other] = [await logIn(email), await logIn(email), await logIn(email)];
    const id = await currentId(target);
    const reply = await end(current, id);
    assert.equal(reply.status, 204, reply.text);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.deepEqual([await status(current), await status(target), await status(other)], [200, 401, 200]);
    assertError(await end(current, id), 404, 'session_not_found');
  });

  test('ending the current session logs out and clears the cookie', async () => {
    const cookie = await logIn(email);
    const reply = await end(cookie, await currentId(cookie));
    assert.equal(reply.status, 204, reply.text);
    assert.match(reply.headers['set-cookie']![0]!, /^__Host-session=; Path=\/; Expires=Thu, 01 Jan 1970 .*Secure/);
    assert.equal(await status(cookie), 401);
  });

  test('ends every other session', async () => {
    const [current, other] = [await logIn(email), await logIn(email)];
    const reply = await endOthers(current);
    assert.equal(reply.status, 204, reply.text);
    assert.equal(reply.headers['content-length'], undefined);
    assert.equal(await status(other), 401);
    assert.equal((await list(current)).json.sessions.length, 1);
    assert.equal((await endOthers(current)).status, 204);
  });

  test('answers alike for unknown, malformed, and foreign sessions', async () => {
    await activate('stranger@example.com');
    const [cookie, stranger] = [await logIn(email), await logIn('stranger@example.com')];
    const messages = new Set<string>();
    for (const id of [UNKNOWN, 'x', '%00', `${UNKNOWN}'--`, await currentId(stranger)]) {
      const reply = await end(cookie, id);
      assertError(reply, 404, 'session_not_found');
      messages.add(reply.json.error.message);
    }
    assert.equal(messages.size, 1);
    assert.equal(await status(stranger), 200);
  });

  test('refuses missing sessions, other sites, and other methods', async () => {
    const cookie = await logIn(email);
    const id = await currentId(cookie);
    assertError(await list(''), 401, 'unauthenticated');
    assertError(await end('', id), 401, 'unauthenticated');
    assertError(await endOthers(''), 401, 'unauthenticated');
    assertError(await end(cookie, id, CROSS_SITE), 403, 'cross_origin_request');
    assertError(await endOthers(cookie, CROSS_SITE), 403, 'cross_origin_request');
    assert.equal((await api.send(SESSIONS, { method: 'POST' })).status, 405);
    assert.equal((await api.send(`${SESSIONS}/${id}`)).status, 405);
    assert.equal(await status(cookie), 200);
  });

  test('limits deletions per peer address', async () => {
    const cookie = await logIn(email);
    const ip = newIp();
    for (let i = 0; i < 29; i++) assertError(await end(cookie, UNKNOWN, {}, ip), 404, 'session_not_found');
    assert.equal((await endOthers(cookie, {}, ip)).status, 204);
    assertError(await end(cookie, UNKNOWN, {}, ip), 429, 'rate_limited');
    assertError(await endOthers(cookie, {}, ip), 429, 'rate_limited');
    assertError(await end(cookie, UNKNOWN), 404, 'session_not_found');
  });

  // Stops the database, so it runs last.
  test('reports database outages as temporary', async () => {
    const cookie = await logIn(email);
    await stack.stopDatabase();
    assertError(await list(cookie), 503, 'database_unavailable');
    assertError(await end(cookie, UNKNOWN), 503, 'database_unavailable');
    const reply = await endOthers(cookie);
    assertError(reply, 503, 'database_unavailable');
    assert.equal(reply.headers['set-cookie'], undefined);
  });
});

test('never logs passwords or tokens', assertCleanLogs);
