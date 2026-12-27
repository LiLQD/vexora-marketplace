import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  CONFIRM,
  GENERIC,
  PASSWORD,
  REQUEST,
  api,
  assertCleanLogs,
  assertError,
  countBy,
  mail,
  register,
  rememberToken,
  requestToken,
  useStack,
} from '../support/suite.ts';

useStack();

describeRequestRules({ path: REQUEST, field: 'email', limit: 1024, attempts: 10 });
describeRequestRules({ path: CONFIRM, field: 'token', limit: 4096, attempts: 20 });

describe('email verification', () => {
  test('gives the same delayed answer for every account state', async () => {
    const [pending, active] = ['pending@example.com', 'active@example.com'];
    await register(pending);
    await register(active);
    const token = await requestToken(active);
    assert.equal((await api.post(CONFIRM, { token, password: PASSWORD })).status, 200);

    const first = await api.post(REQUEST, { email: ' Pending@EXAMPLE.com ' });
    const others = await Promise.all([pending, active, 'missing@example.com'].map((email) => api.post(REQUEST, { email })));
    for (const reply of [first, ...others]) {
      assert.equal(reply.status, 202, reply.text);
      assert.deepEqual(reply.json, GENERIC);
      assert.equal(reply.text, first.text);
      assert.equal(reply.headers['content-length'], first.headers['content-length']);
      assert.ok(reply.elapsedMs >= 2990, `answered after ${reply.elapsedMs}ms`);
    }
    // The repeated request fell inside the cooldown; the other two were not eligible.
    assert.equal((await mail.sentTo(pending)).length, 1);
    assert.equal((await mail.sentTo(active)).length, 1);
    assert.deepEqual(await mail.sentTo('missing@example.com'), []);
    await rememberToken(pending);
  });

  test('sends a plain message that confirms exactly once', async () => {
    const email = 'confirm@example.com';
    await register(email);
    const token = await requestToken(email);
    const [message] = await mail.sentTo(email);
    assert.equal(message!.from, 'no-reply@vexora.local');
    assert.deepEqual(message!.to, [email]);
    assert.equal(message!.subject, 'Verify your Vexora email');

    const replies = await Promise.all(Array.from({ length: 16 }, () => api.post(CONFIRM, { token, password: PASSWORD })));
    assert.equal(countBy(replies, 200), 1);
    assert.deepEqual(replies.find(({ status }) => status === 200)!.json, { message: 'Email verified' });
    for (const reply of replies.filter(({ status }) => status !== 200)) {
      // Hashing capacity is bounded, so losers may be turned away before the token is used.
      if (reply.status === 503) assertError(reply, 503, 'verification_busy');
      else assertError(reply, 422, 'invalid_verification_token');
    }
    assertError(await api.post(CONFIRM, { token, password: PASSWORD }), 422, 'invalid_verification_token');
  });

  test('rejects malformed and unknown tokens identically', async () => {
    const unknown = 'A'.repeat(43);
    // The last character carries four spare bits, so "B" is not canonical base64url.
    const invalid = ['', 'invalid', unknown, `${unknown.slice(1)}B`, `${unknown}=`, '+'.repeat(43)];
    for (const token of invalid) {
      assertError(await api.post(CONFIRM, { token, password: PASSWORD }), 422, 'invalid_verification_token');
    }
    assertError(await api.post(CONFIRM, { password: PASSWORD }), 422, 'invalid_verification_token');
  });

  test('refuses weak passwords without using up the token', async () => {
    // One emoji is one code point, two UTF-16 units, and four UTF-8 bytes.
    const accepted = ['🔑'.repeat(15), '🔑'.repeat(128)];
    const weak = ['', 'x'.repeat(14), '🔑'.repeat(14), '🔑'.repeat(129), 'passwordpassword', 'PasswordPassword'];
    const emails = accepted.map((_, i) => `weak-${i}@example.com`);
    await Promise.all(emails.map(register));
    const tokens = await Promise.all(emails.map(requestToken));
    assertError(await api.post(CONFIRM, { token: tokens[0] }), 422, 'validation_failed', ['password']);
    for (const password of weak) {
      assertError(await api.post(CONFIRM, { token: tokens[0], password }), 422, 'validation_failed', ['password']);
    }
    for (const [i, password] of accepted.entries()) {
      const reply = await api.post(CONFIRM, { token: tokens[i], password });
      assert.equal(reply.status, 200, reply.text);
    }
  });

  test('accepts the longest password with every character escaped', async () => {
    const email = 'escaped@example.com';
    await register(email);
    const token = await requestToken(email);
    const body = `{"token":"${token}","password":"${'\\ud83d\\udd11'.repeat(128)}"}`;
    const reply = await api.post(CONFIRM, body);
    assert.equal(reply.status, 200, reply.text);
  });

  test('validates the requested address', async () => {
    for (const body of [{}, { email: 'bad' }]) {
      assertError(await api.post(REQUEST, body), 422, 'validation_failed', ['email']);
    }
  });

  test('admits sixteen requests at a time', async () => {
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => api.post(REQUEST, { email: `busy-${i}@example.com` })));
    assert.equal(countBy(replies, 202), 16);
    for (const reply of replies.filter(({ status }) => status !== 202)) assertError(reply, 503, 'verification_busy');
  });

  test('limits verification requests per canonical address', async () => {
    const spellings = ['quota@example.com', 'QUOTA@example.com', ' quota@example.com', 'Quota@Example.com', 'quota@example.COM', 'quotA@example.com'];
    const replies = await Promise.all(spellings.map((email) => api.post(REQUEST, { email })));
    assert.equal(countBy(replies, 202), 5);
    assertError(replies.find(({ status }) => status !== 202)!, 429, 'rate_limited');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
