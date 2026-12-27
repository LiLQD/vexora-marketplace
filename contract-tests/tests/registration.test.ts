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
    const reply = await api.post(REGISTER, { email: '  Buyer+Tag@EXAMPLE.com ', password: PASSWORD });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.match(reply.json.id, UUID_V4);
    assert.equal(reply.json.email, 'buyer+tag@example.com');
    assert.equal(reply.json.status, 'pending_verification');
    assert.match(reply.json.created_at, /Z$/);
    assert.ok(Math.abs(Date.parse(reply.json.created_at) - started) < 60_000);
    assertError(await api.post(REGISTER, { email: 'BUYER+TAG@example.com', password: PASSWORD }), 409, 'email_exists');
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
      const reply = await api.post(REGISTER, { email, password: PASSWORD });
      assert.equal(reply.status, 422, `${email}: ${reply.text}`);
      assertError(reply, 422, 'validation_failed', ['email']);
    }
  });

  test('counts password length in Unicode code points', async () => {
    // One emoji is one code point, two UTF-16 units, and four UTF-8 bytes.
    for (const [index, length] of [15, 128].entries()) {
      const reply = await api.post(REGISTER, { email: `emoji-${index}@example.com`, password: '🔑'.repeat(length) });
      assert.equal(reply.status, 201, reply.text);
    }
    for (const password of ['', 'x'.repeat(14), '🔑'.repeat(14), '🔑'.repeat(129)]) {
      assertError(await api.post(REGISTER, { email: 'length@example.com', password }), 422, 'validation_failed', ['password']);
    }
  });

  test('rejects common passwords and reports every invalid field', async () => {
    for (const password of ['passwordpassword', 'PasswordPassword']) {
      assertError(await api.post(REGISTER, { email: 'common@example.com', password }), 422, 'validation_failed', ['password']);
    }
    assertError(await api.post(REGISTER, {}), 422, 'validation_failed', ['email', 'password']);
  });

  test('creates one account for simultaneous requests', async () => {
    const body = { email: 'race@example.com', password: PASSWORD };
    const replies = await Promise.all(Array.from({ length: 16 }, () => api.post(REGISTER, body)));
    assert.equal(countBy(replies, 201), 1);
    for (const reply of replies.filter(({ status }) => status !== 201)) {
      // Hashing capacity is bounded, so losers may be turned away before the uniqueness check.
      if (reply.status === 503) assertError(reply, 503, 'registration_busy');
      else assertError(reply, 409, 'email_exists');
    }
    assertError(await api.post(REGISTER, body), 409, 'email_exists');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
