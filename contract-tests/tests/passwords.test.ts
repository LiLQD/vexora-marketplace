import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newIp, type SendOptions } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  CHANGE, LOGIN, ME, PASSWORD, RESET, RESET_CONFIRM, activate, api, assertCleanLogs, assertError, assertStage, countBy,
  mail, register, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

describeRequestRules({ path: RESET, field: 'email', limit: 1024, attempts: 10 });
describeRequestRules({ path: RESET_CONFIRM, field: 'token', limit: 4096, attempts: 20 });

const NEXT = 'another unique passphrase';
const WRONG = 'a wrong but long passphrase';
rememberSecret(NEXT);
const GENERIC = { message: 'If this account is verified, a password reset email will be sent' };
const NOTICE = 'Your Vexora password was changed';

const logIn = (email: string, password = PASSWORD, options?: SendOptions) => api.post(LOGIN, { email, password }, options);
const change = (Cookie: string, current_password = PASSWORD, new_password = NEXT, options: SendOptions = {}) =>
  api.put(CHANGE, { current_password, new_password }, { ...options, headers: { Cookie, ...options.headers } });
const me = async (Cookie: string) => (await api.send(ME, { headers: { Cookie } })).status;
const notices = async (email: string) => (await mail.sentTo(email)).filter(({ subject }) => subject === NOTICE).length;

async function resetToken(email: string): Promise<string> {
  const reply = await api.post(RESET, { email });
  assert.equal(reply.status, 202, reply.text);
  const token = await mail.token(email, 'Reset your Vexora password');
  rememberSecret(token);
  return token;
}

describe('password change', () => {
  test('replaces every session, keeps the browser logged in, and notifies', async () => {
    const email = 'change@example.com';
    await activate(email);
    const [current, other] = [sessionCookie(await logIn(email)), sessionCookie(await logIn(email))];
    const reply = await change(current);
    const replacement = sessionCookie(reply, 204);
    assert.equal(reply.headers['content-length'], undefined);
    assert.equal(await me(current), 401);
    assert.equal(await me(other), 401);
    assert.equal(await me(replacement), 200);
    assertError(await logIn(email), 401, 'invalid_credentials');
    sessionCookie(await logIn(email, NEXT));
    assert.equal(await notices(email), 1);
  });

  test('refuses missing sessions, other sites, and invalid input', async () => {
    const email = 'refused@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    assertError(await change(''), 401, 'unauthenticated');
    assertError(await change(cookie, PASSWORD, NEXT, { headers: { 'Sec-Fetch-Site': 'same-site' } }), 403, 'cross_origin_request');
    assertError(await api.put(CHANGE, {}, { headers: { Cookie: cookie } }), 422, 'validation_failed', ['current_password', 'new_password']);
    assertError(await api.put(CHANGE, '{', { headers: { Cookie: cookie } }), 400, 'invalid_json');
    assertError(await api.put(CHANGE, '{}', { headers: { Cookie: cookie, 'Content-Type': 'text/plain' } }), 415, 'unsupported_media_type');
    assertError(await api.put(CHANGE, '{}'.padEnd(4097), { headers: { Cookie: cookie } }), 413, 'body_too_large');
    assertError(await change(cookie, PASSWORD, PASSWORD), 422, 'validation_failed', ['new_password']);
    assertError(await change(cookie, PASSWORD, 'passwordpassword'), 422, 'validation_failed', ['new_password']);
    assertError(await change(cookie, WRONG), 422, 'incorrect_password', ['current_password']);
    assert.equal(await me(cookie), 200);
    assert.equal(await notices(email), 0);
    assert.equal((await api.send(CHANGE)).status, 405);
  });

  test('accepts the longest passwords with every character escaped', async () => {
    const email = 'escaped@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    const [longest, other] = ['\\ud83d\\udd11', '\\ud83d\\udd12'].map((character) => character.repeat(128));
    const body = `{"current_password":"${longest}","new_password":"${other}"}`;
    assertError(await api.put(CHANGE, body, { headers: { Cookie: cookie } }), 422, 'incorrect_password', ['current_password']);
  });

  test('limits wrong guesses per user, whatever the address', async () => {
    const email = 'guesses@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    for (let i = 0; i < 5; i++) {
      // Invalid input is not a guess.
      assertError(await change(cookie, WRONG, 'short'), 422, 'validation_failed', ['new_password']);
      assertError(await change(cookie, WRONG), 422, 'incorrect_password', ['current_password']);
    }
    assertError(await change(cookie), 429, 'rate_limited');
  });

  test('limits attempts per peer address', async () => {
    const email = 'address@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    const ip = newIp();
    for (let i = 0; i < 10; i++) assertError(await change(cookie, WRONG, 'short', { ip }), 422, 'validation_failed', ['new_password']);
    assertError(await change(cookie, WRONG, 'short', { ip }), 429, 'rate_limited');
  });
});

describe('password reset', () => {
  test('gives the same delayed answer for every account state', async () => {
    const [active, pending, missing] = ['known@example.com', 'pending@example.com', 'missing@example.com'];
    await activate(active);
    await register(pending);
    await resetToken(active);
    const replies = await Promise.all([active, pending, missing].map((email) => api.post(RESET, { email })));
    for (const reply of replies) {
      assert.equal(reply.status, 202, reply.text);
      assert.deepEqual(reply.json, GENERIC);
      assert.equal(reply.text, replies[0]!.text);
      assert.ok(reply.elapsedMs >= 2990, `answered after ${reply.elapsedMs}ms`);
    }
    // One verification and one reset email; the repeated request fell inside the cooldown.
    assert.equal((await mail.sentTo(active)).length, 2);
    for (const email of [pending, missing]) assert.deepEqual(await mail.sentTo(email), []);
  });

  test('sets the password once, ends every session, and notifies', async () => {
    const email = 'reset@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    const token = await resetToken(email);
    assertError(await api.post(RESET_CONFIRM, { token, password: 'short' }), 422, 'validation_failed', ['password']);

    const replies = await Promise.all(Array.from({ length: 8 }, () => api.post(RESET_CONFIRM, { token, password: NEXT })));
    assert.equal(countBy(replies, 200), 1);
    const reset = replies.find(({ status }) => status === 200)!;
    assert.deepEqual(reset.json, { message: 'Password reset' });
    assert.equal(reset.headers['set-cookie'], undefined);
    for (const reply of replies.filter(({ status }) => status !== 200)) {
      // Hashing capacity is bounded, so losers may be turned away before the token is used.
      if (reply.status === 503) assertError(reply, 503, 'password_busy');
      else assertError(reply, 422, 'invalid_reset_token');
    }
    assertError(await api.post(RESET_CONFIRM, { token, password: NEXT }), 422, 'invalid_reset_token');
    assert.equal(await me(cookie), 401);
    assertError(await logIn(email), 401, 'invalid_credentials');
    sessionCookie(await logIn(email, NEXT));
    assert.equal(await notices(email), 1);
  });

  test('lets a user who guessed too often log in after a reset', async () => {
    const email = 'forgetful@example.com';
    await activate(email);
    const ip = newIp();
    for (let i = 0; i < 5; i++) assertError(await logIn(email, WRONG, { ip }), 401, 'invalid_credentials');
    assertError(await logIn(email, PASSWORD, { ip }), 429, 'rate_limited');
    const token = await resetToken(email);
    assert.equal((await api.post(RESET_CONFIRM, { token, password: NEXT }, { ip })).status, 200);
    sessionCookie(await logIn(email, NEXT, { ip }));
  });

  test('rejects malformed, unknown, and verification tokens identically', async () => {
    const email = 'tokens@example.com';
    await activate(email);
    for (const token of ['', 'invalid', 'A'.repeat(43), `${'A'.repeat(42)}B`, await mail.token(email)]) {
      assertError(await api.post(RESET_CONFIRM, { token, password: NEXT }), 422, 'invalid_reset_token');
    }
    assertError(await api.post(RESET_CONFIRM, { password: NEXT }), 422, 'invalid_reset_token');
  });

  test('admits sixteen requests at a time', async () => {
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => api.post(RESET, { email: `busy-${i}@example.com` })));
    assert.equal(countBy(replies, 202), 16);
    for (const reply of replies.filter(({ status }) => status !== 202)) assertError(reply, 503, 'password_reset_busy');
  });

  test('limits reset requests per canonical address', async () => {
    const spellings = ['quota@example.com', 'QUOTA@example.com', ' quota@example.com', 'Quota@Example.com', 'quota@example.COM', 'quotA@example.com'];
    const replies = await Promise.all(spellings.map((email) => api.post(RESET, { email })));
    assert.equal(countBy(replies, 202), 5);
    assertError(replies.find(({ status }) => status !== 202)!, 429, 'rate_limited');
  });
});

// These tests stop shared services, so they run last and in this order.
describe('password outages', () => {
  test('changes the password even when the notification fails', async () => {
    const email = 'outage@example.com';
    await activate(email);
    const cookie = sessionCookie(await logIn(email));
    await stack.stopMail();
    const replacement = sessionCookie(await change(cookie), 204);
    assert.equal(await me(replacement), 200);
    assert.ok(stack.logs.includes('Password change notification could not be sent'));

    await stack.stopDatabase();
    assertError(await change(replacement, NEXT, PASSWORD), 503, 'database_unavailable');
    assertError(await api.post(RESET_CONFIRM, { token: 'A'.repeat(43), password: NEXT }), 503, 'database_unavailable');
    const reply = await api.post(RESET, { email }, { headers: { 'X-Request-ID': 'reset-outage' } });
    assert.deepEqual([reply.status, reply.json], [202, GENERIC]);
    assertStage('reset-outage', 'reserve');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
