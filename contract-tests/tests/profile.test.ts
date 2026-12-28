import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SendOptions } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  CHANGE, EMAIL_CHANGE, EMAIL_CHANGE_CONFIRM, LOGIN, ME, PASSWORD, RESET, activate, api, assertCleanLogs,
  assertError, countBy, mail, register, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

describeRequestRules({
  path: ME, method: 'PATCH', field: 'display_name', limit: 1024, attempts: 20, unsupported: ['POST', 'PUT', 'DELETE'],
  as: 'rules-profile@example.com',
});
describeRequestRules({ path: EMAIL_CHANGE, field: 'new_email', limit: 4096, attempts: 10, as: 'rules-request@example.com' });
describeRequestRules({ path: EMAIL_CHANGE_CONFIRM, field: 'token', limit: 1024, attempts: 20, as: 'rules-confirm@example.com' });

const NEXT = 'another unique passphrase';
const WRONG = 'a wrong but long passphrase';
rememberSecret(NEXT);
rememberSecret(WRONG);
const TOKEN_SUBJECT = 'Confirm your new Vexora email';
const REQUESTED = 'Vexora email change requested';
const CHANGED = 'Your Vexora email was changed';
const CROSS_SITE = { 'Sec-Fetch-Site': 'same-site' };

const logIn = (email: string, password = PASSWORD) => api.post(LOGIN, { email, password });
const me = (Cookie: string) => api.send(ME, { headers: { Cookie } });
const rename = (Cookie: string, display_name: string, headers = {}) =>
  api.patch(ME, { display_name }, { headers: { Cookie, ...headers } });
const request = (Cookie: string, new_email: string, current_password = PASSWORD, options: SendOptions = {}) =>
  api.post(EMAIL_CHANGE, { new_email, current_password }, { ...options, headers: { Cookie, ...options.headers } });
const confirm = (Cookie: string, token: string, headers = {}) =>
  api.post(EMAIL_CHANGE_CONFIRM, { token }, { headers: { Cookie, ...headers } });
const subjects = async (email: string) => (await mail.sentTo(email)).map(({ subject }) => subject);
const received = async (email: string, subject: string) => (await subjects(email)).filter((sent) => sent === subject).length;

async function activeSession(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await logIn(email));
}
async function changeToken(cookie: string, newEmail: string): Promise<string> {
  const reply = await request(cookie, newEmail);
  assert.equal(reply.status, 202, reply.text);
  const token = await mail.token(newEmail, TOKEN_SUBJECT);
  rememberSecret(token);
  return token;
}

describe('display name', () => {
  test('starts empty, and can be set and cleared', async () => {
    const cookie = await activeSession('name@example.com');
    assert.equal((await me(cookie)).json.display_name, null);
    const reply = await rename(cookie, '  Nguyễn Văn Đức 🔑 ');
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.display_name, 'Nguyễn Văn Đức 🔑');
    assert.deepEqual((await me(cookie)).json, reply.json);
    assert.deepEqual((await logIn('name@example.com')).json, reply.json);
    assert.equal((await rename(cookie, ' ')).json.display_name, null);
    assert.equal((await me(cookie)).json.display_name, null);
  });

  test('accepts the longest name with every character escaped', async () => {
    const cookie = await activeSession('longest@example.com');
    const reply = await api.patch(ME, `{"display_name":"${'\\ud83d\\udd11'.repeat(50)}"}`, { headers: { Cookie: cookie } });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.display_name, '🔑'.repeat(50));
  });

  test('refuses invalid names, missing sessions, and other sites', async () => {
    const cookie = await activeSession('strict@example.com');
    for (const name of ['x'.repeat(51), 'a\0b', 'a\nb', 'a\u202eb']) {
      assertError(await rename(cookie, name), 422, 'validation_failed', ['display_name']);
    }
    assertError(await rename('', 'Name'), 401, 'unauthenticated');
    assertError(await rename(cookie, 'Name', CROSS_SITE), 403, 'cross_origin_request');
    assert.equal((await me(cookie)).json.display_name, null);
  });
});

describe('email change', () => {
  test('moves the account, replaces every session, and tells the old address', async () => {
    const [email, newEmail] = ['old@example.com', 'new@example.com'];
    const cookie = await activeSession(email);
    const other = sessionCookie(await logIn(email));
    const token = await changeToken(cookie, newEmail);
    assert.equal((await me(cookie)).json.email, email);
    assert.equal(await received(email, REQUESTED), 1);

    const reply = await confirm(cookie, token);
    const replacement = sessionCookie(reply, 200);
    assert.equal(reply.json.email, newEmail);
    assert.equal(reply.json.status, 'active');
    for (const ended of [cookie, other]) assert.equal((await me(ended)).status, 401);
    assert.deepEqual((await me(replacement)).json, reply.json);
    assert.equal(await received(email, CHANGED), 1);
    assert.equal(await received(newEmail, CHANGED), 0);

    assertError(await confirm(replacement, token), 422, 'invalid_email_change_token');
    assertError(await logIn(email), 401, 'invalid_credentials');
    sessionCookie(await logIn(newEmail));
    // The old address can be registered again, and no longer recovers this account.
    assert.equal((await api.post(RESET, { email })).status, 202);
    assert.equal(await received(email, 'Reset your Vexora password'), 0);
    await register(email);
  });

  test('normalizes the new address', async () => {
    const cookie = await activeSession('spelling@example.com');
    const reply = await request(cookie, ' Spelled@EXAMPLE.com ');
    assert.deepEqual([reply.status, reply.json], [202, { message: 'A confirmation email was sent to the new address' }]);
    rememberSecret(await mail.token('spelled@example.com', TOKEN_SUBJECT));
    assertError(await request(cookie, 'SPELLING@example.com'), 422, 'validation_failed', ['new_email']);
  });

  test('refuses missing sessions, other sites, and invalid input without sending anything', async () => {
    const email = 'refused@example.com';
    const cookie = await activeSession(email);
    assertError(await request('', 'x@example.com'), 401, 'unauthenticated');
    assertError(await request(cookie, 'x@example.com', PASSWORD, { headers: CROSS_SITE }), 403, 'cross_origin_request');
    assertError(await confirm('', 'A'.repeat(43)), 401, 'unauthenticated');
    assertError(await confirm(cookie, 'A'.repeat(43), CROSS_SITE), 403, 'cross_origin_request');
    assertError(await api.post(EMAIL_CHANGE, {}, { headers: { Cookie: cookie } }), 422, 'validation_failed', ['current_password', 'new_email']);
    assertError(await request(cookie, 'bad'), 422, 'validation_failed', ['new_email']);
    assertError(await request(cookie, 'x@example.com', WRONG), 422, 'incorrect_password', ['current_password']);
    await register('taken@example.com');
    assertError(await request(cookie, 'taken@example.com'), 409, 'email_exists');
    assert.deepEqual(await mail.sentTo('x@example.com'), []);
    assert.deepEqual(await mail.sentTo('taken@example.com'), []);
    assert.equal(await received(email, REQUESTED), 0);
  });

  test('works only for the user who asked', async () => {
    const [cookie, stranger] = [await activeSession('asker@example.com'), await activeSession('stranger@example.com')];
    const token = await changeToken(cookie, 'asked@example.com');
    for (const invalid of ['', 'invalid', 'A'.repeat(43), await mail.token('asker@example.com')]) {
      assertError(await confirm(cookie, invalid), 422, 'invalid_email_change_token');
    }
    assertError(await confirm(stranger, token), 422, 'invalid_email_change_token');
    const replies = await Promise.all(Array.from({ length: 8 }, () => confirm(cookie, token)));
    assert.equal(countBy(replies, 200), 1);
    for (const reply of replies.filter(({ status }) => status !== 200)) assertError(reply, 401, 'unauthenticated');
  });

  test('gives way to a registration that came first', async () => {
    const cookie = await activeSession('late@example.com');
    const token = await changeToken(cookie, 'wanted@example.com');
    await register('wanted@example.com');
    assertError(await confirm(cookie, token), 409, 'email_exists');
    assert.equal((await me(cookie)).json.email, 'late@example.com');
  });

  test('is cancelled by a password change', async () => {
    const cookie = await activeSession('cancel@example.com');
    const token = await changeToken(cookie, 'cancelled@example.com');
    const body = { current_password: PASSWORD, new_password: NEXT };
    const replacement = sessionCookie(await api.put(CHANGE, body, { headers: { Cookie: cookie } }), 204);
    assertError(await confirm(replacement, token), 422, 'invalid_email_change_token');
  });

  test('allows one request a minute', async () => {
    const cookie = await activeSession('cooldown@example.com');
    await changeToken(cookie, 'cooldown-new@example.com');
    assertError(await request(cookie, 'cooldown-other@example.com'), 429, 'rate_limited');
    assert.deepEqual(await mail.sentTo('cooldown-other@example.com'), []);
  });

  test('shares the limit on wrong passwords with password changes', async () => {
    const cookie = await activeSession('guesses@example.com');
    const change = (current_password: string) =>
      api.put(CHANGE, { current_password, new_password: NEXT }, { headers: { Cookie: cookie } });
    for (let i = 0; i < 3; i++) assertError(await request(cookie, 'g@example.com', WRONG), 422, 'incorrect_password', ['current_password']);
    for (let i = 0; i < 2; i++) assertError(await change(WRONG), 422, 'incorrect_password', ['current_password']);
    assertError(await request(cookie, 'g@example.com'), 429, 'rate_limited');
    assertError(await change(PASSWORD), 429, 'rate_limited');
  });

  test('sends at most five emails an hour to one address', async () => {
    const cookies: string[] = [];
    // Two at a time, which is how many passwords the API hashes at once.
    for (const pair of [[0, 1], [2, 3], [4, 5]]) {
      cookies.push(...(await Promise.all(pair.map((i) => activeSession(`flood-${i}@example.com`)))));
    }
    const target = 'flooded@example.com';
    for (const cookie of cookies.slice(0, 5)) assert.equal((await request(cookie, target)).status, 202);
    assertError(await request(cookies[5]!, target), 429, 'rate_limited');
    assert.equal(await received(target, TOKEN_SUBJECT), 5);
    for (const { text } of await mail.sentTo(target)) for (const word of text.match(/^[A-Za-z0-9_-]{43}$/gm) ?? []) rememberSecret(word);
  });
});

// These tests stop shared services, so they run last and in this order.
describe('email change outages', () => {
  test('reports a failed delivery, limits retries, and completes without a notice', async () => {
    const cookie = await activeSession('outage@example.com');
    const ready = await activeSession('ready@example.com');
    const token = await changeToken(ready, 'ready-new@example.com');
    await stack.stopMail();

    // A failed delivery does not start the cooldown, but may have sent an email.
    for (let i = 0; i < 5; i++) assertError(await request(cookie, 'unsent@example.com'), 503, 'email_unavailable');
    assertError(await request(cookie, 'unsent-other@example.com'), 429, 'rate_limited');
    const replacement = sessionCookie(await confirm(ready, token), 200);
    assert.ok(stack.logs.includes('Email change notification could not be sent'));

    await stack.stopDatabase();
    assertError(await rename(replacement, 'Name'), 503, 'database_unavailable');
    assertError(await request(replacement, 'x@example.com'), 503, 'database_unavailable');
    assertError(await confirm(replacement, token), 503, 'database_unavailable');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
