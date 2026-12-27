import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newIp } from './client.ts';
import { api, assertError } from './suite.ts';

type Operation = { path: string; field: string; limit: number; attempts: number };

/** Rules shared by every JSON operation; only the field, size limit, and rate limit differ. */
export function describeRequestRules({ path, field, limit, attempts }: Operation): void {
  describe(`${path} request rules`, () => {
    test('rejects unsupported methods', async () => {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        assert.equal((await api.send(path, { method })).status, 405, method);
      }
    });

    test('accepts exactly one strict JSON object', async () => {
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

    test(`requires JSON of at most ${limit} bytes`, async () => {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json2', '']) {
        assertError(await api.post(path, '{}', { headers: { 'Content-Type': type } }), 415, 'unsupported_media_type');
      }
      // An empty object at the exact limit is parsed, then fails validation.
      const atLimit = await api.post(path, '{}'.padEnd(limit), { headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } });
      assert.equal(atLimit.status, 422, atLimit.text);
      assertError(await api.post(path, '{}'.padEnd(limit + 1)), 413, 'body_too_large');
    });

    test('limits attempts per peer address and ignores forwarded headers', async () => {
      const ip = newIp();
      const attempt = (i: number) => api.post(path, '{', { ip, headers: { 'X-Forwarded-For': `203.0.113.${i}` } });
      for (let i = 0; i < attempts; i++) assertError(await attempt(i), 400, 'invalid_json');
      assertError(await attempt(attempts), 429, 'rate_limited');
      assertError(await api.post(path, '{'), 400, 'invalid_json');
    });
  });
}
