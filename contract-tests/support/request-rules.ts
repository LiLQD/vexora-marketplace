import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { newIp, type SendOptions } from './client.ts';
import { LOGIN, PASSWORD, activate, api, assertError, sessionCookie } from './suite.ts';

type Operation = {
  path: string;
  field: string;
  /** The field holds a whole number instead of a string. */
  integer?: boolean;
  limit: number;
  attempts: number;
  documentedAs?: string;
  method?: 'POST' | 'PATCH' | 'PUT';
  unsupported?: string[];
  /** Creates and logs in this account, for operations that need a session. */
  as?: string;
  /** Runs once that account exists. */
  prepare?: () => Promise<void>;
};

/** Rules shared by every JSON operation; only the field, size limit, and rate limit differ. */
export function describeRequestRules(operation: Operation): void {
  const { path, field, integer = false, limit, attempts, method = 'POST', unsupported = ['GET', 'PUT', 'DELETE'], as, prepare, documentedAs = path } = operation;
  describe(`${method} ${path} request rules`, () => {
    let session: Record<string, string> = {};
    const [valid, wrongType] = integer ? ['1', '"1"'] : ['"x"', '1'];
    const send = (body: string | Buffer, { headers, ...options }: SendOptions = {}) =>
      api.json(method, path, body, { ...options, documentedAs, headers: { ...session, ...headers } });
    before(async () => {
      if (!as) return;
      await activate(as);
      await prepare?.();
      session = { Cookie: sessionCookie(await api.post(LOGIN, { email: as, password: PASSWORD })) };
    });

    test('rejects unsupported methods', async () => {
      for (const other of unsupported) {
        assert.equal((await api.send(path, { method: other })).status, 405, other);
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
        'field of the wrong type': `{"${field}":${wrongType}}`,
        'object field': `{"${field}":{}}`,
        'unknown field': `{"${field}":${valid},"role":"admin"}`,
        'field name case': `{"${field.toUpperCase()}":${valid}}`,
        'duplicate field': `{"${field}":${valid},"${field}":${valid}}`,
        'escaped duplicate field': `{"${field}":${valid},"\\u00${field.charCodeAt(0).toString(16)}${field.slice(1)}":${valid}}`,
        'trailing object': '{} {}',
        'trailing comma': `{"${field}":${valid},}`,
        'invalid UTF-8': Buffer.concat([Buffer.from(`{"${field}":"`), Buffer.from([0xff]), Buffer.from('"}')]),
      };
      for (const [name, body] of Object.entries(malformed)) {
        const reply = await send(body);
        assert.equal(reply.status, 400, `${name}: ${reply.text}`);
        assertError(reply, 400, 'invalid_json');
      }
    });

    test(`requires JSON of at most ${limit} bytes`, async () => {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json2', '']) {
        assertError(await send('{}', { headers: { 'Content-Type': type } }), 415, 'unsupported_media_type');
      }
      // An empty object at the exact limit is parsed, then fails validation.
      const atLimit = await send('{}'.padEnd(limit), { headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } });
      assert.equal(atLimit.status, 422, atLimit.text);
      assertError(await send('{}'.padEnd(limit + 1)), 413, 'body_too_large');
    });

    test('limits attempts per peer address and ignores forwarded headers', async () => {
      const ip = newIp();
      const attempt = (i: number) => send('{', { ip, headers: { 'X-Forwarded-For': `203.0.113.${i}` } });
      for (let i = 0; i < attempts; i++) assertError(await attempt(i), 400, 'invalid_json');
      assertError(await attempt(attempts), 429, 'rate_limited');
      assertError(await send('{'), 400, 'invalid_json');
    });
  });
}
