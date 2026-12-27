import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { eventually, newIp } from '../support/client.ts';
import { assertDocumented } from '../support/openapi.ts';
import {
  CONFIRM,
  PASSWORD,
  REGISTER,
  REQUEST,
  UUID_V4,
  api,
  assertCleanLogs,
  assertError,
  countBy,
  mail,
  stack,
  useStack,
} from '../support/suite.ts';

useStack();

describe('HTTP foundation', () => {
  test('reports liveness', async () => {
    const reply = await api.send('/healthz');
    assertDocumented('GET', '/healthz', reply);
    assert.deepEqual(reply.json, { status: 'ok' });
    const head = await api.send('/healthz', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
  });

  test('distinguishes unknown routes from unsupported methods', async () => {
    assert.equal((await api.send('/unknown')).status, 404);
    for (const [method, path] of [['POST', '/healthz'], ['GET', REGISTER], ['PUT', REQUEST], ['DELETE', CONFIRM]] as const) {
      assert.equal((await api.send(path, { method })).status, 405, `${method} ${path}`);
    }
  });

  test('preserves valid request IDs and replaces others', async () => {
    for (const id of ['a', 'Local_check-1.2', 'x'.repeat(128)]) {
      const reply = await api.send('/healthz', { headers: { 'X-Request-ID': id } });
      assert.equal(reply.headers['x-request-id'], id);
    }
    for (const id of ['', 'has space', 'x'.repeat(129), 'semi;colon']) {
      const reply = await api.send('/healthz', { headers: { 'X-Request-ID': id } });
      assert.match(String(reply.headers['x-request-id']), UUID_V4);
    }
    assert.match(String((await api.send('/unknown')).headers['x-request-id']), UUID_V4);
  });

  test('writes JSON access logs with the request ID', async () => {
    await api.send('/healthz?not=logged', { headers: { 'X-Request-ID': 'access-log-check' } });
    const entries = () => stack.logs.split('\n').filter((line) => line.includes('access-log-check'));
    assert.ok(await eventually(() => entries().length > 0), 'no access log');
    const entry = JSON.parse(entries()[0]!);
    assert.equal(entry.request_id, 'access-log-check');
    assert.equal(entry.method, 'GET');
    assert.equal(entry.path, '/healthz');
    assert.equal(entry.status, 200);
    assert.equal(typeof entry.duration, 'number');
    assert.match(entry.time, /Z$/);
  });
});

describe('request body rules', () => {
  // Every JSON operation shares these rules; only the fields and size limit differ.
  for (const { path, field, limit } of [
    { path: REGISTER, field: 'email', limit: 4096 },
    { path: REQUEST, field: 'email', limit: 1024 },
    { path: CONFIRM, field: 'token', limit: 1024 },
  ]) {
    test(`${path} accepts exactly one strict JSON object`, async () => {
      const malformed: Record<string, string | Buffer> = {
        empty: '',
        syntax: '{',
        array: '[]',
        null: 'null',
        string: '"text"',
        'null field': `{"${field}":null}`,
        'number field': `{"${field}":1}`,
        'object field': `{"${field}":{}}`,
        'unknown field': `{"${field}":"x","role":"admin"}`,
        'field name case': `{"${field.toUpperCase()}":"x"}`,
        'duplicate field': `{"${field}":"x","${field}":"y"}`,
        'escaped duplicate field': `{"${field}":"x","\\u00${field.charCodeAt(0).toString(16)}${field.slice(1)}":"y"}`,
        'trailing object': '{} {}',
        'trailing comma': `{"${field}":"x",}`,
        'invalid UTF-8': Buffer.concat([Buffer.from(`{"${field}":"`), Buffer.from([0xff]), Buffer.from('"}')]),
      };
      for (const [name, body] of Object.entries(malformed)) {
        const reply = await api.post(path, body);
        assert.equal(reply.status, 400, `${name}: ${reply.text}`);
        assertError(reply, 400, 'invalid_json');
      }
    });

    test(`${path} requires JSON of at most ${limit} bytes`, async () => {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json2', '']) {
        assertError(await api.post(path, '{}', { headers: { 'Content-Type': type } }), 415, 'unsupported_media_type');
      }
      // An empty object at the exact limit is parsed, then fails validation.
      const atLimit = await api.post(path, '{}'.padEnd(limit), { headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } });
      assert.equal(atLimit.status, 422, atLimit.text);
      assertError(await api.post(path, '{}'.padEnd(limit + 1)), 413, 'body_too_large');
    });
  }
});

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

describe('rate limits', () => {
  test('limits each operation per peer address and ignores forwarded headers', async () => {
    for (const [path, limit] of [[REGISTER, 5], [REQUEST, 10], [CONFIRM, 20]] as const) {
      const ip = newIp();
      const attempt = (i: number) => api.post(path, '{', { ip, headers: { 'X-Forwarded-For': `203.0.113.${i}` } });
      for (let i = 0; i < limit; i++) assertError(await attempt(i), 400, 'invalid_json');
      assertError(await attempt(limit), 429, 'rate_limited');
      assertError(await api.post(path, '{'), 400, 'invalid_json');
    }
  });

  test('limits verification requests per canonical address', async () => {
    const spellings = ['quota@example.com', 'QUOTA@example.com', ' quota@example.com', 'Quota@Example.com', 'quota@example.COM', 'quotA@example.com'];
    const replies = await Promise.all(spellings.map((email) => api.post(REQUEST, { email })));
    assert.equal(countBy(replies, 202), 5);
    assertError(replies.find(({ status }) => status !== 202)!, 429, 'rate_limited');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
