import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  PASSWORD,
  REGISTER,
  UUID_V4,
  api,
  assertCleanLogs,
  assertError,
  countBy,
  mail,
  useStack,
} from '../support/suite.ts';

useStack();

describeRequestRules({ path: REGISTER, field: 'email', limit: 4096, attempts: 5 });

describe('registration', () => {
  test('creates a pending account with a canonical email', async () => {
    const started = Date.now();
    const reply = await api.post(REGISTER, { email: '  Buyer+Tag@EXAMPLE.com ' });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.match(reply.json.id, UUID_V4);
    assert.equal(reply.json.email, 'buyer+tag@example.com');
    assert.equal(reply.json.status, 'pending_verification');
    assert.match(reply.json.created_at, /Z$/);
    assert.ok(Math.abs(Date.parse(reply.json.created_at) - started) < 60_000);
    assertError(await api.post(REGISTER, { email: 'BUYER+TAG@example.com' }), 409, 'email_exists');
    assert.deepEqual(await mail.sentTo('buyer+tag@example.com'), []);
  });

  test('rejects unsupported email addresses', async () => {
    const invalid = [
      '', 'plain', '@example.com', 'a@', 'a@b', 'a@b@example.com', '.a@example.com', 'a.@example.com', 'a..b@example.com',
      'a b@example.com', '"a"@example.com', 'Name <a@example.com>', 'a@[127.0.0.1]', 'a@-example.com', 'a@example-.com',
      'a@example..com', 'a@example.com.', 'ä@example.com', 'a@exämple.com', `${'a'.repeat(65)}@example.com`,
      `a@${'b'.repeat(64)}.com`, `${'a'.repeat(64)}@${`${'b'.repeat(61)}.`.repeat(3)}abcd`,
    ];
    for (const email of invalid) {
      const reply = await api.post(REGISTER, { email });
      assert.equal(reply.status, 422, `${email}: ${reply.text}`);
      assertError(reply, 422, 'validation_failed', ['email']);
    }
  });

  test('does not accept a password before the email is verified', async () => {
    assertError(await api.post(REGISTER, { email: 'early@example.com', password: PASSWORD }), 400, 'invalid_json');
    assertError(await api.post(REGISTER, {}), 422, 'validation_failed', ['email']);
  });

  test('creates one account for simultaneous requests', async () => {
    const body = { email: 'race@example.com' };
    const replies = await Promise.all(Array.from({ length: 16 }, () => api.post(REGISTER, body)));
    assert.equal(countBy(replies, 201), 1);
    for (const reply of replies.filter(({ status }) => status !== 201)) assertError(reply, 409, 'email_exists');
    assertError(await api.post(REGISTER, body), 409, 'email_exists');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
